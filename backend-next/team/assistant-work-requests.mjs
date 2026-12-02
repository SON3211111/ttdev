// 업무 하위 요청 분해(조정 계층). 원문에 드러난 요청 사이의 관계(‘그중’ 하위 목록, 두 달 비교, 업체 포함·상태 제외)를 하위 요청으로 나누고,
// team-assistant.mjs가 이 분해로 직접 실행하거나(answerWorkRequests) 실행 계획과 맞는지 확인한다(verifyWorkRequests).
// 계층: 해석 쪽 함수(extractConditions·statusSlot·workPeriod)를 쓰는 해석 작업이라 검증기(assistant-agent.mjs)에서 옮겼다(P0-SPEC-SPLIT-02).
// 남은 결합: 제외 절 판독 결과(excluded·remainder·includedCompanies)와 등록 업체 매칭은 검증 쪽(analyzeRequest)이 만든 데이터를 받는다.
// 이 결합은 로드맵 4단계(복합 요청의 하위 요청별 조건 소유)에서 교체한다. verifyWorkRequests는 원문 대조가 아니라 두 해석(분해와 계획) 사이의 일치 검사다.
import { dueWords, expressionSlots, statusSlot } from './assistant-slots.mjs'
import { extractConditions, workPeriod } from './assistant-work-query.mjs'
import { workStatusMembers } from './assistant-query-plan.mjs'
import { analyzeRequest, mentionedCompanies, statusOnlyReply, verifyCandidate } from './assistant-agent.mjs'
import { exclusionClauses, withoutExclusions } from './assistant-exclusions.mjs'

const key = value => String(value ?? '').normalize('NFKC').replace(/\s/gu, '').toLowerCase()

// 특정 분류 확률 대신 원문에 드러난 요청 사이의 관계를 남긴다. 독립 조건을 판별하기 어려우면 기존 해석 후보를 사용한다.
export function explicitWorkRequests(text, { today, viewerName, companies, includedCompanies, excluded, remainder, previous }) {
  if (!today || /회의|보고서|결재/u.test(text)) return []
  const original = extractConditions(text, { today, viewerName })
  const scope = { team: original.team, person: original.person ?? original.self }
  const make = (evidence, output, status, period = null, extra = {}) =>
    ({ ...scope, evidence, output, status, period, companies: includedCompanies, excludeCompanies: [], ...extra })
  const otherScope = /(?:전사|회사\s*(?:전체|모든)|다른\s*(?:부서|팀)|개인\s*(?:업무|일정))/u.test(text)
  const unknownTarget = /제목|메모|설명|원인|우선순위|고객사|[“”"]/u.test(text)
  if (previous && statusOnlyReply(text) && (previous.team || previous.name)) {
    const inherited = workPeriod(previous.period, today)
    const period = inherited ? { start: inherited[0], end: inherited[1], field: previous.dateField,
      key: previous.period.includes('~') ? null : previous.period } : null
    if (!previous.keyword && !previous.exclude && !previous.personal && !previous.overdue && previous.team !== '회사 전체') {
      return [make(text, expressionSlots(text).count ? 'count' : 'list', statusSlot(text), period, {
        team: previous.team, person: previous.name, companies: previous.companies ?? [],
        excludeCompanies: previous.excludeCompanies ?? [],
      })]
    }
  }
  const bySubset = /[,.!?。]\s*그\s*중(?:에서|에)?\s*|\s+그\s*중(?:에서|에)?\s*/u.exec(text)
  if (bySubset) {
    const parent = text.slice(0, bySubset.index)
    const subset = text.slice(bySubset.index + bySubset[0].length)
    const parentScope = extractConditions(parent, { today, viewerName })
    const child = extractConditions(subset, { today, viewerName })
    const status = statusSlot(parent)
    if ((parentScope.team || parentScope.self) && (expressionSlots(parent).count || /얼마나\s*(?:되는|남았|남아)/u.test(parent))
      && typeof status === 'string' && /업무|작업|할\s*일|(?:일|것|거|건)(?:도|을|은|이|까지|만)/u.test(subset) && dueWords.test(subset)) {
      const base = { team: parentScope.team, person: parentScope.person ?? parentScope.self }
      const parentCompanies = mentionedCompanies(withoutExclusions(parent), companies)
      const childCompanies = mentionedCompanies(withoutExclusions(subset), companies)
      const requiresClarification = exclusionClauses(parent).length || exclusionClauses(subset).length || otherScope || unknownTarget
        || /왜/u.test(text)
      const parentExclusions = requiresClarification ? '전체 건수를 셀 때 어떤 조건을 함께 적용할까요?' : null
      const [start, end] = workPeriod(child.period, today) ?? []
      const until = /까지/u.test(subset)
      const parentPeriod = periodRequirement(parentScope.period, today, parent).period
      const childPeriod = end ? { start: until ? null : start, end, field: 'due', key: until ? null : child.period } : null
      const scopeConflict = (child.team && child.team !== base.team)
        || ((child.person ?? child.self) && (child.person ?? child.self) !== base.person)
        || (parentCompanies.length && childCompanies.some(company => !parentCompanies.includes(company)))
      const baseStates = workStatusMembers(status)
      const childStatus = statusSlot(subset)
      const subsetStates = childStatus ? workStatusMembers(childStatus).filter(state => baseStates.includes(state)) : baseStates
      const bothDateAxes = parentPeriod && parentPeriod.field !== 'due'
      if (childPeriod && parentPeriod?.field === 'due') {
        childPeriod.start = [childPeriod.start, parentPeriod.start].filter(Boolean).sort().at(-1) ?? null
        childPeriod.end = [childPeriod.end, parentPeriod.end].filter(Boolean).sort()[0] ?? null
        childPeriod.key = null
      }
      const incompatible = (childPeriod?.start && childPeriod.start > childPeriod.end) || !subsetStates.length
      const problem = parentExclusions ?? (scopeConflict ? '마감 업무도 앞에서 요청하신 범위로 볼까요?'
        : bothDateAxes ? '앞의 기간 조건도 유지하면서 마감일을 확인할까요? 두 조건을 함께 적용하는 조회 범위를 확인해야 합니다.'
        : incompatible ? '앞의 조건과 마감 업무 조건이 겹치지 않습니다. 어느 조건을 바꿀까요?'
        : end ? null : '어느 날짜까지 마감인 업무를 따로 볼까요?')
      return [
        make(parent, 'count', status, parentPeriod ?? null, { ...base, companies: parentCompanies, unresolved: parentExclusions }),
        make(subset, expressionSlots(subset).count ? 'count' : 'list',
          childStatus === 'overdue' && !problem ? 'overdue' : !childStatus || subsetStates.length === baseStates.length ? status : { include: subsetStates }, childPeriod,
          { ...base, companies: childCompanies.length ? childCompanies : parentCompanies,
            unresolved: problem, clarifyField: !end && !parentExclusions && !scopeConflict && !bothDateAxes && !incompatible ? 'period' : 'subject' }),
      ]
    }
  }
  const relativeMonths = [...text.matchAll(/(?<![\p{L}\p{N}])(한|두|세|네|\d{1,2})\s*(?:달|개월)\s*전/gu)]
  const compare = /보다|대비|에\s*비해/u.exec(text)
  if (compare && relativeMonths.length === 2 && relativeMonths[0].index < compare.index && relativeMonths[1].index > compare.index
    && statusSlot(text) === 'done' && /업무|작업|일(?:을|이|은|도)|건/u.test(text)) {
    return relativeMonths.map((month, index) => {
      const offset = ({ 한: 1, 두: 2, 세: 3, 네: 4 })[month[1]] ?? Number(month[1])
      const date = new Date(today + 'T00:00:00Z')
      date.setUTCDate(1)
      date.setUTCMonth(date.getUTCMonth() - offset)
      const key = date.toISOString().slice(0, 7)
      const [start, end] = workPeriod(key, today)
      return make(month[0], 'count', 'done', { start, end, field: 'completed', key }, { comparison: index === 0 ? 'base' : 'target',
        unresolved: excluded.length || otherScope || unknownTarget ? '비교할 두 달에 어떤 조회 범위와 조건을 적용할까요?' : null })
    })
  }
  const typedExclusions = excluded.filter(clause => !clause.companies.length && !clause.companyScope && !clause.personal)
  const lookupScope = { team: scope.team ?? previous?.team, person: scope.person ?? previous?.name }
  if (includedCompanies.length && typedExclusions.length && /(?:건|업무|일)\s*만/u.test(remainder) && (lookupScope.team || lookupScope.person)) {
    const includeStatus = statusSlot(remainder) ?? previous?.status ?? 'all'
    const excludedStates = typedExclusions.flatMap(clause => clause.phrase.split(/(?:이랑|랑|하고|과|와)\s+|\s*(?:그리고|및|[,·])\s*/u).map(statusSlot))
    if (includeStatus && includeStatus !== 'overdue'
      && excludedStates.every(state => ['waiting', 'progress', 'done'].includes(state))) {
      const remaining = workStatusMembers(includeStatus).filter(state => !excludedStates.includes(state))
      const inheritedPeriod = previous?.period && workPeriod(previous.period, today)
      const period = periodRequirement(original.period, today, text).period ?? (inheritedPeriod ? {
        start: inheritedPeriod[0], end: inheritedPeriod[1], field: previous.dateField, key: previous.period.includes('~') ? null : previous.period,
      } : null)
      const excludeCompanies = [...new Set([...(previous?.excludeCompanies ?? []), ...excluded.flatMap(clause => clause.companies)])]
      const conflict = previous?.keyword || previous?.exclude || previous?.personal || previous?.overdue || lookupScope.team === '회사 전체'
        || (previous?.companies?.length && includedCompanies.some(company => !previous.companies.includes(company)))
        || includedCompanies.some(company => excludeCompanies.includes(company))
      return [make(text, expressionSlots(text).count ? 'count' : 'list', remaining.length === 1 ? remaining[0] : { include: remaining }, null,
        { ...lookupScope, period, excludeCompanies, excludedStates,
          unresolved: !remaining.length ? '포함과 제외가 같은 업무 상태에 적용됩니다. 어떤 상태를 볼까요?'
            : otherScope || unknownTarget || conflict ? '앞에서 정한 조회 범위와 검색 조건 중 무엇을 유지할까요?' : null })]
    }
  }
  const conflictingBinding = excluded.some(clause => clause.companies.length && statusSlot(clause.phrase)
    && /(?:건|업무|일)\s*만\s*(?:보|찾|조회|확인)/u.test(clause.phrase))
  if (conflictingBinding) return [make(text, 'list', 'all', null, {
    unresolved: '업체는 포함하고 업무 상태만 제외할까요? 확인할 업체와 제외할 상태를 말씀해 주세요.',
  })]
  return []
}

function periodRequirement(key, today, text) {
  const range = workPeriod(key, today)
  return range ? { period: { start: range[0], end: range[1], key, field: dueWords.test(text) ? 'due' : statusSlot(text) === 'done' ? 'completed' : 'overlap' } } : {}
}

export function verifyWorkRequests(requests, plans) {
  return requests.flatMap((part, index) => {
    const plan = plans[index]
    if (part.unresolved || !plan || plan.domain !== 'work') return [index]
    const f = plan.filters
    const same = (a, b) => JSON.stringify(a.map(key).sort()) === JSON.stringify(b.map(key).sort())
    const period = f.period
    const dates = part.period
    return plan.intent === part.output && plan.scope === (part.team ? 'team' : 'authorized')
      && key(f.team) === key(part.team) && key(f.person) === key(part.person)
      && !f.keyword && !f.excludeKeywords?.length && !f.overdue && !f.personal
      && same([f.company, ...(f.companies ?? [])].filter(Boolean), part.companies)
      && same(f.excludeCompanies ?? [], part.excludeCompanies)
      && (f.status === 'overdue') === (part.status === 'overdue') && same(workStatusMembers(f.status), workStatusMembers(part.status))
      && (dates ? period?.start === dates.start && period?.end === dates.end && period?.field === dates.field : !period)
      ? [] : [index]
  })
}

// 검증 쪽 요청 분석(analyzeRequest) 위에 하위 요청 분해를 붙인다. team-assistant.mjs가 쓰는 요청 객체의 모양은 그대로다.
export function analyzeWorkRequests(question, options = {}) {
  const request = analyzeRequest(question, options)
  return { ...request, workRequests: explicitWorkRequests(request.question, { today: options.today, viewerName: options.viewerName, companies: options.companies ?? [],
    includedCompanies: request.includedCompanies, excluded: request.excluded, remainder: request.remainder, previous: options.previous }) }
}

// 실행 전 검사: 하위 요청 분해와 실행 계획이 어긋나면 확인을 받고(REQUEST_COVERAGE), 아니면 검증기(verifyCandidate)의 원문 대조를 따른다.
export function checkCandidate(request, candidate) {
  if (request.workRequests?.length && verifyWorkRequests(request.workRequests, candidate.tool === 'work' && candidate.plan ? [candidate.plan] : []).length) {
    return { status: 'CLARIFY', issues: [{ code: 'REQUEST_COVERAGE', detail: '실행 계획이 요청한 모든 결과와 조건을 충족하지 않습니다.' }], repair: null, ask: null }
  }
  return verifyCandidate(request, candidate)
}
