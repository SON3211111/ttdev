import { polarityCheck, repairPolarity } from './assistant-polarity.mjs'
import { dueWords, expressionSlots, statusSlot } from './assistant-slots.mjs'
import { extractConditions, workPeriod } from './assistant-work-query.mjs'
import { workStatusMembers } from './assistant-query-plan.mjs'
import { compareRequirements, requirementSpec } from './assistant-requirements.mjs'

// AI 업무 에이전트 계층: 도구 등록부 · 요청 요건 분석 · 실행 계획 교차 검증/자동 복구 · 확인 질문 상태 · 답변 첫 문장.
// 원칙
// - NLU가 고른 도구·조건을 바로 믿지 않고, 질문에서 결정적으로 확인할 수 있는 요건(제외 대상, 요청한 집계 축, 결재 상태, 기간)과 대조한다.
// - 복구는 등록된 도구와 서버 검증(validateQueryPlan·runParams·권한)을 통과한 계획만 실행한다. 권한을 넓히지 않는다.
// - 자동으로 정할 수 없으면 실제로 불확실한 한 가지만 묻는다(최대 확인 횟수 제한). 확인 상태는 클라이언트가 보관하지만 서버가 매번 다시 검증한다.
// 이 모듈은 DB에 접근하지 않는다(순수 함수). 실행·SQL·권한은 team-assistant.mjs의 기존 실행기가 맡는다.

export const AGENT_LIMITS = Object.freeze({ maxRepairs: 2, maxAsks: 2, maxOptions: 3 })

// 실행 상태: 기존 decision(execute/confirm/clarify/unsupported)을 확장한다.
export const AGENT_STATUS = Object.freeze(['EXECUTE', 'REPAIR', 'CLARIFY', 'PARTIAL', 'UNSUPPORTED', 'DENIED', 'ERROR'])

// ── 도구 등록부: 기존 직접 실행 기능(runFeatures)의 식별자를 그대로 쓴다. ──
// answers: 이 도구가 충족할 수 있는 요청 요건. conditions: 받는 조건. unsupported: 받지 못하는 조건(있으면 PARTIAL로 밝힌다).
export const agentTools = Object.freeze({
  work: { title: '업무 조회', purpose: '조건에 맞는 업무 목록과 건수', answers: ['list', 'count'],
    conditions: ['scope', 'team', 'person', 'period', 'dateField', 'status', 'overdue', 'companies', 'excludeCompanies', 'keyword', 'exclude', 'personal'],
    permission: '열람 범위(소속 팀·본인 개인 업무, 관리자는 전 팀)', returns: '업무 원문 목록·상태별 건수', verify: ['statusSum', 'independentCount', 'excludedCompanies'] },
  stats: { title: '업무 통계', purpose: '완료율·비율·그룹 집계', answers: ['rate', 'group'],
    conditions: ['scope', 'team', 'person', 'period', 'status', 'companies', 'excludeCompanies'], permission: '열람 범위', returns: '집계 수치', verify: ['ratio'] },
  compare: { title: '기간 비교', purpose: '두 기간의 업무 건수 비교', answers: ['compare'], conditions: ['scope', 'team', 'period', 'periodB', 'status'], permission: '열람 범위', returns: '기간별 건수·증감', verify: ['difference'] },
  report: { title: '자동 보고서', purpose: '일·주·월 업무 보고서', answers: ['report'], conditions: ['scope', 'team', 'unit', 'period'], permission: '열람 범위', returns: '집계와 원문 인용', verify: ['periodSources'] },
  briefing: { title: '업무 브리핑', purpose: '출근·퇴근 시점의 할 일·마감 정리', answers: ['briefing'], conditions: ['scope', 'team', 'kind'], permission: '열람 범위', returns: '기한 초과·오늘·내일 마감', verify: [] },
  priority: { title: '업무 우선순위', purpose: '본인 미완료 업무의 처리 순서 추천', answers: ['priority'], conditions: ['horizon', 'basis'], scopes: ['self'], permission: '본인 업무', returns: '추천 순서(사실 아님)', verify: [] },
  workload: { title: '업무량 분석', purpose: '담당자별 업무 부담과 불균형', answers: ['by-person'], conditions: ['scope', 'team'], unsupported: ['period', 'companies'], permission: '팀 단위', returns: '담당자별 건수', verify: ['activeMembers'] },
  risk: { title: '지연 위험', purpose: '마감 임박 미착수·기한 초과 업무', answers: ['risk'], conditions: ['scope', 'team'], permission: '열람 범위', returns: '위험 업무 목록', verify: [] },
  schedule: { title: '스마트 일정', purpose: '날짜별 시작·마감 분포와 일정 집중도', answers: ['by-date'], conditions: ['scope', 'team', 'week'], unsupported: ['companies', 'person'], permission: '열람 범위', returns: '날짜별 시작·마감 건수', verify: ['dayCounts'] },
  meetings: { title: '회의 요약', purpose: '승인된 회의록의 결정·후속 조치 인용', answers: ['meeting-summary'], approval: ['APPROVED'], conditions: ['scope', 'team', 'period'], permission: '소속 팀 회의', returns: '회의록 원문 인용', verify: [] },
  meetingSearch: { title: '회의 조회', purpose: '회의 목록·내용 검색(결재 상태 구분 없음)', answers: ['meeting-list'], conditions: ['team', 'period', 'keyword'], permission: '소속 팀 회의', returns: '회의 원문', verify: [] },
  approvals: { title: '결재 조회', purpose: '결재 대기·초안 회의록 목록', answers: ['approval-list'], approval: ['PENDING', 'DRAFT'], conditions: ['team', 'period'], permission: '소속 팀 회의', returns: '회의록 목록', verify: [] },
  assign: { title: '업무 배정 참고', purpose: '팀원별 현재 업무 현황(배정 참고)', answers: ['assign'], conditions: ['scope', 'team', 'company'], permission: '팀 단위', returns: '팀원별 건수', verify: [] },
  assignedDays: { title: '업무별 배정 기간' },
  meanAssignedDays: { title: '평균 배정 기간' },
  lateRecords: { title: '마감일을 넘긴 업무' },
  meetingIssues: { title: '회의록에서 언급된 문제' },
  reportIssues: { title: '업무보고에 기록된 이슈' },
})
export const toolTitle = tool => agentTools[tool]?.title ?? null

const key = value => String(value ?? '').normalize('NFKC').replace(/\s/gu, '').toLowerCase()
const josa = /(?:을|를|은|는|이|가|와|과|랑|이랑|하고|도|만|의|에|로|으로|까지|부터|및)$/u
export const stripJosa = word => String(word ?? '').replace(josa, '')

// ── 1) 제외(부정) 절: "<대상>(을/는) 제외하고·빼고·말고·제외하면·아닌·외에" ──
// 모든 조건 종류(업체·검색어·담당자·상태·기간·기한)에 같은 연산자를 쓴다. 극성 검사는 assistant-polarity.mjs.
// 대상 구는 앞쪽의 가장 가까운 절 경계(“중”, “에서”, 쉼표, 문장 시작) 뒤부터 연산자 앞까지다.
const exclusionOperator = /\s*(?:은|는|을|를|이|가|도)?\s*(?:제외(?:하고|하면|한|해서|해|하여|시키고)?|빼고|빼면|빼서|빼줘|빼|말고|필요\s*없(?:어(?:요)?|습니다|는|고)|아닌|아니고|아니라|외(?:에|의)?(?!도)|이외(?:의|에)?)(?=$|[\s?!.,]|하고|하면|한)/gu
// 조회 동사 + 연결 어미(“만 보되”, “조회하면서”, “만 보고”)도 절 경계다: 그 앞은 포함 대상, 뒤가 제외 대상이다.
const clauseBoundary = /(?:\s중(?:에서|에)?\s|가운데\s|에서\s|,\s*|\.\s*|\s그리고\s|(?:싶은데|싶지만|싶고|하되)\s+|(?:보|찾|조회하|확인하)(?:되|면서|며)\s+|만\s*(?:보|찾|조회하|확인하)고\s+)/gu
export function exclusionClauses(question) {
  const text = String(question ?? '')
  const clauses = []
  for (const match of text.matchAll(exclusionOperator)) {
    const before = text.slice(0, match.index)
    let start = 0
    for (const boundary of before.matchAll(clauseBoundary)) start = boundary.index + boundary[0].length
    const phrase = before.slice(start).trim()
    if (phrase) clauses.push({ phrase, start, end: match.index + match[0].length })
  }
  return clauses
}
// 제외 절을 뺀 나머지(범위·포함 조건 판단용). "회사 공개 업무는 제외하고"의 '회사'가 회사 전체 요청으로 읽히지 않게 한다.
export function withoutExclusions(question) {
  let text = String(question ?? '')
  for (const clause of exclusionClauses(text).reverse()) text = text.slice(0, clause.start) + ' ' + text.slice(clause.end)
  return text.replace(/\s+/gu, ' ').trim()
}

// 등록 업체 이름 매칭(영숫자는 토큰 경계, 긴 이름 우선, 겹치는 짧은 이름은 제외).
export function mentionedCompanies(text, companies = []) {
  const source = String(text ?? '').normalize('NFKC')
  const lower = source.toLowerCase()
  const taken = []
  const found = []
  for (const name of [...new Set(companies)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const needle = name.normalize('NFKC').toLowerCase()
    let from = 0
    while (needle && (from = lower.indexOf(needle, from)) !== -1) {
      const end = from + needle.length
      const prev = lower[from - 1] ?? ' ', next = lower[end] ?? ' '
      const ascii = /[a-z0-9]/u
      const bounded = !(ascii.test(needle[0]) && ascii.test(prev)) && !(ascii.test(needle.at(-1)) && ascii.test(next))
      if (bounded && !taken.some(([s, e]) => from < e && end > s)) { taken.push([from, end]); if (!found.some(item => item.name === name)) found.push({ name, at: from }) }
      from = end
    }
  }
  return found.sort((a, b) => a.at - b.at).map(item => item.name)
}

// ── 2) 요청 요건 분석(결정론). 도구 선택을 대신하지 않고, 선택된 도구·계획과 대조할 근거만 만든다. ──
const cues = {
  byDate: /(?:날짜|일자|요일)\s*별|어느\s*(?:날|요일)|무슨\s*요일|며칠에|(?:일정|마감|시작)(?:이|들이)?\s*(?:몰리|몰려|몰린|몰리는|집중|겹치|겹쳐|쏠)|날(?:짜)?에\s*(?:몰|집중)|스마트\s*일정|일정\s*(?:분석|집중도|분포|배치)|(?:이번|다음)\s*주\s*일정/u,
  byPerson: /(?:담당자|팀원|사람|인원|직원|구성원)\s*별|업무량|업무\s*부담|부하|편중|불균형|누구(?:에게|한테)\s*(?:몰|많|쏠)|(?:한|특정)\s*(?:사람|담당자|팀원)(?:에게|한테)/u,
  concentration: /몰리|몰려|몰린|쏠려|쏠린|쏠리|집중(?:되|돼|된)|과부하|너무\s*많|일이\s*많/u,
  approved: /승인\s*(?:된|완료|난|받은|끝난)|결재\s*(?:가\s*)?(?:완료|끝난|된|난|받은)|승인(?:이)?\s*끝난/u,
  pending: /결재\s*(?:대기|중인|안\s*(?:된|끝난))|승인\s*(?:대기|전|안\s*(?:된|난))|미승인|결재\s*올라간/u,
  draft: /초안|작성\s*중|임시\s*저장/u,
  meeting: /회의록?|미팅/u,
  summary: /요약|정리|결정|논의|내용/u,
}
// 특정 분류 확률 대신 원문에 드러난 요청 사이의 관계를 남긴다. 독립 조건을 판별하기 어려우면 기존 해석 후보를 사용한다.
function explicitWorkRequests(text, { today, viewerName, companies, includedCompanies, excluded, remainder, previous }) {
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

export function unsupportedWorkInference(text) {
  if (/퇴사|이직|사직/u.test(text) && /예측|가능성|확률|것\s*같|할\s*사람|할\s*직원|누가[^.!?]*(?:할까|할지)/u.test(text)) {
    return '직원 개인의 퇴사나 이직 가능성'
  }
  if (/능력|역량|실력|유능|무능/u.test(text) && /직원|팀원|구성원|사람|누가|누구/u.test(text)
    && /판단|평가|순위|떨어지|뛰어나|부족|가장|제일/u.test(text)) {
    return '직원 개인의 업무 역량'
  }
  return null
}

export const recordReviewChoices = {
  duration: [
    { id: 'average', text: '평균 배정 기간', tools: ['meanAssignedDays'] },
    { id: 'items', text: '업무별 배정 기간', tools: ['assignedDays'] },
  ],
  issues: [
    { id: 'late', text: '마감일을 넘긴 업무', tools: ['lateRecords'] },
    { id: 'meetings', text: '회의록에서 언급된 문제', tools: ['meetingIssues'] },
    { id: 'reports', text: '업무보고에 기록된 이슈', tools: ['reportIssues'] },
    { id: 'both', text: '확인 가능한 문제 전체', tools: ['lateRecords', 'meetingIssues', 'reportIssues'] },
  ],
}

export function recordReviewIntent(text) {
  if (/업무|작업|할\s*일/u.test(text) && /실제(?:로)?[^.!?]{0,35}(?:시간|며칠)|(?:투입|소요|작업)\s*시간|몇\s*시간[^.!?]{0,15}(?:썼|들었|걸렸)/u.test(text)) return 'duration'
  if (/문제|이슈|장애/u.test(text) && /정리|요약|알려|보여|뭐|있었/u.test(text)
    && !/회의|보고|마감|기한|원인|왜|제목|등록|수정/u.test(text)) return 'issues'
  return null
}

export const onboardingQuestion = text => /처음|시작|신규/u.test(text)
  && /(?:뭐|무엇|어떻게)\s*(?:물어|질문|쓰|사용)|어떤\s*도움|사용법/u.test(text)
  && !/몇\s*건|마감|완료\s*업무|보고서\s*(?:써|작성해)/u.test(text)

export const statusOnlyReply = text => /^(?:(?:지금|현재|아직)\s*)?(?:진행\s*중(?:인)?|진행하고\s*있는|완료(?:된|한)?|미\s*완료|대기(?:\s*중(?:인)?)?)\s*(?:업무|일|건|것|거)?\s*만(?:\s*(?:보여|알려|조회해)(?:\s*줘|\s*주세요|요)?)?[.?!\s]*$/u.test(text)

export function analyzeRequest(question, { companies = [], today, viewerName, previous } = {}) {
  const text = String(question ?? '')
  const clauses = exclusionClauses(text).map(clause => {
    // ‘업체만 보고/조회하고 … 상태는 제외’의 업체는 앞선 조회 동사의 목적어다.
    // 문장 경계 형태가 달라도, 포함 목적어와 이후 제외 상태가 각각 확인될 때만 경계를 나눈다.
    const include = [...clause.phrase.matchAll(/(?:건|업무|일)\s*만\s*(?:보|찾|조회하|확인하)/gu)].at(-1)
    if (!include || !mentionedCompanies(clause.phrase.slice(0, include.index), companies).length) return clause
    const end = include.index + include[0].length
    const after = clause.phrase.slice(end)
    const state = statusSlot(after)
    if (!['waiting', 'progress', 'done'].includes(state) || mentionedCompanies(after, companies).length) return clause
    return { ...clause, start: clause.start + text.slice(clause.start, clause.end).indexOf(clause.phrase) + end, phrase: after }
  })
  const excluded = clauses.map(clause => ({
    phrase: clause.phrase,
    companies: mentionedCompanies(clause.phrase, companies),
    companyScope: /회사|전사|전체\s*공개/u.test(clause.phrase),
    personal: /개인/u.test(clause.phrase),
  }))
  let rest = text
  for (const clause of [...clauses].reverse()) rest = rest.slice(0, clause.start) + ' ' + rest.slice(clause.end)
  const includedCompanies = mentionedCompanies(rest, companies)
  const byDate = cues.byDate.test(rest), byPerson = cues.byPerson.test(rest)
  const meeting = cues.meeting.test(rest)
  const approval = meeting || /결재|승인/u.test(rest) ? cues.approved.test(rest) ? 'APPROVED' : cues.draft.test(rest) ? 'DRAFT' : cues.pending.test(rest) ? 'PENDING' : null : null
  return {
    question: text,
    // 원문 필수 조건(상태·기간): 해석 경로와 독립적으로 읽어 실행 직전 Plan과 대조한다.
    requirements: requirementSpec(text, today),
    excluded,
    excludedCompanies: [...new Set(excluded.flatMap(item => item.companies))],
    includedCompanies,
    workRequests: explicitWorkRequests(text, { today, viewerName, companies, includedCompanies, excluded, remainder: rest, previous }),
    needs: { byDate, byPerson, concentration: !byDate && !byPerson && cues.concentration.test(rest) && /업무|일|일정|마감/u.test(rest),
      meetingSummary: meeting && cues.summary.test(rest) },
    approval,
    // '제일'·'내일'처럼 붙어 쓴 다른 낱말은 본인 업무가 아니다(띄어 쓴 명사 또는 '업무·할 일'만 인정).
    self: /(?:^|\s)(?:내|제|나의|저의|본인의?)(?:\s+(?:업무|일(?:들)?|할\s*일|담당)|(?:업무|할\s*일))(?=$|[\s,.?!을를은는이가도만])/u.test(rest),
    // 목록 조회로는 답이 안 되는 질문 초점(언제·누가·어느·가장 …). 일반 업무 목록 계획의 빈틈 신호로만 쓴다.
    askFocus: /언제|누가|누구|어느|어떤\s*날|가장|제일|얼마나|혼자|쏠/u.test(rest),
    companyScopeOnlyInExclusion: excluded.some(item => item.companyScope) && !/회사|전사/u.test(rest),
  }
}

// ── 3) 실행 계획 교차 검증 ──
// candidate: { tool, plan?(검증된 업무 Query Plan), access?: 'deny', accessReason? }
// 반환: { status, issues:[{code, detail}], repair: { tool?, plan?, tools? } | null, ask: { kind, question, options } | null }
export function verifyCandidate(request, candidate) {
  const issues = []
  const tool = candidate.tool
  const spec = agentTools[tool]
  if (request.workRequests?.length && verifyWorkRequests(request.workRequests, tool === 'work' && candidate.plan ? [candidate.plan] : []).length) {
    return { status: 'CLARIFY', issues: [{ code: 'REQUEST_COVERAGE', detail: '실행 계획이 요청한 모든 결과와 조건을 충족하지 않습니다.' }], repair: null, ask: null }
  }
  // A. 의도: 요청 요건을 선택한 도구가 충족하는가
  if (request.needs.byDate && request.needs.byPerson && !['workload', 'schedule'].includes(tool)) {
    issues.push({ code: 'TOOL_PURPOSE', detail: '담당자별 부담과 날짜별 일정을 함께 요청했습니다.' })
    return { status: 'REPAIR', issues, repair: { tools: ['workload', 'schedule'] }, ask: null }
  }
  if (request.needs.byDate && !request.needs.byPerson && tool !== 'schedule' && ['work', 'workload', 'stats', 'priority', 'risk'].includes(tool)) {
    issues.push({ code: 'TOOL_PURPOSE', detail: `날짜별 일정 분석 요청을 ${spec?.title ?? tool}(으)로 실행하려 했습니다.` })
    return { status: 'REPAIR', issues, repair: { tool: 'schedule' }, ask: null }
  }
  if (request.needs.byPerson && !request.needs.byDate && tool === 'schedule') {
    issues.push({ code: 'TOOL_PURPOSE', detail: '담당자별 업무량 요청을 날짜별 일정으로 실행하려 했습니다.' })
    return { status: 'REPAIR', issues, repair: { tool: 'workload' }, ask: null }
  }
  if (request.needs.concentration && ['work', 'workload', 'schedule', 'stats'].includes(tool)) {
    issues.push({ code: 'TOOL_AMBIGUOUS', detail: '업무가 몰리는 기준(담당자·날짜)이 질문에 없습니다.' })
    return { status: 'CLARIFY', issues, repair: null, ask: {
      kind: 'tool', question: '특정 담당자에게 업무가 몰려 있는지, 아니면 특정 날짜에 일정이 몰려 있는지 확인해 드릴까요?',
      options: [{ id: 'person', text: '담당자별 업무 부담', tools: ['workload'] }, { id: 'date', text: '날짜별 일정 집중도', tools: ['schedule'] }, { id: 'both', text: '둘 다 확인', tools: ['workload', 'schedule'] }] } }
  }
  if (request.approval && spec?.approval && !spec.approval.includes(request.approval)) {
    const target = Object.entries(agentTools).find(([, value]) => value.approval?.includes(request.approval))?.[0]
    issues.push({ code: 'APPROVAL_STATE', detail: `${{ APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' }[request.approval]} 회의록 요청을 ${spec.title}(으)로 실행하려 했습니다.` })
    if (target) return { status: 'REPAIR', issues, repair: { tool: target }, ask: null }
    return { status: 'UNSUPPORTED', issues, repair: null, ask: null }
  }
  if (request.approval === 'APPROVED' && request.needs.meetingSummary && ['work', 'meetingSearch'].includes(tool)) {
    issues.push({ code: 'TOOL_PURPOSE', detail: '승인된 회의록 요약 요청을 업무 조회로 실행하려 했습니다.' })
    return { status: 'REPAIR', issues, repair: { tool: 'meetings' }, ask: null }
  }
  // B. 실행: 제외 조건의 방향·누락, 범위 표현의 오용, 상태 모순(업무 계획). 고칠 수 있는 항목을 한 번에 모아 고친다.
  if (tool === 'work' && candidate.plan?.filters) {
    let f = { ...candidate.plan.filters }
    // 원문 필수 조건 대조: 첫 해석이 상태를 넓히거나(이미 시작함 → 미완료) 기간을 바꾼(7일 이내 → 오늘) 계획을 실행 전에 찾는다.
    if (request.requirements) {
      const required = compareRequirements(request.requirements, f)
      if (required.repaired) {
        issues.push(...required.mismatches.map(({ code, detail }) => ({ code, detail })))
        f = required.repaired
      }
    }
    const excluded = request.excludedCompanies
    if (excluded.length) {
      const includedNow = [f.company, ...(f.companies ?? [])].filter(Boolean)
      const flipped = excluded.filter(name => includedNow.some(value => key(value) === key(name)) || (f.keyword && key(f.keyword).includes(key(name))))
      const missing = excluded.filter(name => !(f.excludeCompanies ?? []).some(value => key(value) === key(name)))
      const looseKeywords = (f.excludeKeywords ?? []).filter(word => excluded.some(name => key(stripJosa(word)) === key(name)))
      if (flipped.length) issues.push({ code: 'POLARITY', detail: `제외할 업체 ${flipped.join('·')}가 포함 조건으로 들어갔습니다.` })
      if (missing.length) issues.push({ code: 'MISSING_EXCLUSION', detail: `제외할 업체 ${missing.join('·')}가 계획에 없습니다.` })
      if (looseKeywords.length) issues.push({ code: 'EXCLUSION_AS_KEYWORD', detail: '업체 제외가 일반 검색어 제외로 바뀌었습니다.' })
      if (flipped.length || missing.length || looseKeywords.length) {
        const keywordLeft = f.keyword ? f.keyword.split(/\s+/u).filter(word => !excluded.some(name => key(stripJosa(word)) === key(name))).join(' ') || null : null
        f = { ...f, company: f.company && excluded.some(name => key(name) === key(f.company)) ? null : f.company,
          companies: (f.companies ?? []).filter(value => !excluded.some(name => key(name) === key(value))),
          keyword: keywordLeft, excludeKeywords: (f.excludeKeywords ?? []).filter(word => !looseKeywords.includes(word)),
          excludeCompanies: [...new Set([...(f.excludeCompanies ?? []), ...excluded])] }
      }
    }
    // 범위 제외("회사 공개 업무는 제외", "개인 업무 빼고")는 조회 범위로 처리한다. 그 구의 낱말을 제목 검색어로 쓰지 않는다.
    const scopePhrases = request.excluded.filter(item => item.companyScope || item.personal).map(item => key(item.phrase))
    const scopeWords = (f.excludeKeywords ?? []).filter(word => scopePhrases.some(phrase => phrase.includes(key(stripJosa(word)))))
    if (scopeWords.length) {
      issues.push({ code: 'SCOPE_AS_KEYWORD', detail: `범위 제외 표현의 ‘${scopeWords.join('’, ‘')}’가 제목 검색어 제외로 들어갔습니다.` })
      f = { ...f, excludeKeywords: f.excludeKeywords.filter(word => !scopeWords.includes(word)) }
    }
    // 공통 극성 검사: 부정 절 안의 말이 검색어·상태·기한 초과의 긍정 조건으로 들어갔으면 반대로 고친다.
    // 담당자·팀·기간 제외처럼 지원하지 않는 부정은 고치지 않는다(최종 응답에서 확정 답을 막는다).
    const polarity = polarityCheck(request.question ?? '', f)
    const fixable = polarity.conflicts.filter(c => c.repairable && c.type !== 'company')
    if (fixable.length && !polarity.conflicts.some(c => !c.repairable)) {
      issues.push({ code: 'POLARITY', detail: fixable.map(c => `빼 달라고 한 ‘${c.phrase}’가 포함 조건으로 들어갔습니다.`).join(' ') })
      f = repairPolarity(f, fixable)
    }
    // 기한 초과는 미완료를 뜻한다. 완료 상태가 함께 들어간 계획은 모순이다.
    const states = typeof f.status === 'string' ? [f.status] : f.status?.include ?? []
    if (f.overdue && states.some(state => ['done', 'all'].includes(state))) {
      issues.push({ code: 'STATUS_CONTRADICTION', detail: '기한이 지난(미완료) 업무 요청에 완료 상태가 섞였습니다.' })
      f = { ...f, status: 'open' }
    }
    // "내 업무"가 제외 절 밖에 있는데 담당자 조건이 빠졌다.
    if (request.self && !f.person && candidate.plan.scope !== 'company' && candidate.viewerName && f.personal !== 'only') {
      issues.push({ code: 'MISSING_SELF', detail: '‘내 업무’ 조건이 계획에서 빠졌습니다.' })
      f = { ...f, person: candidate.viewerName }
    }
    if (issues.length) return { status: 'REPAIR', issues, repair: { plan: { ...candidate.plan, filters: f } }, ask: null }
  }
  if (candidate.access === 'deny' && candidate.accessReason === 'company-scope' && request.companyScopeOnlyInExclusion) {
    issues.push({ code: 'SCOPE_FROM_EXCLUSION', detail: '회사 업무를 제외하라는 말이 회사 전체 조회로 해석됐습니다.' })
    return { status: 'REPAIR', issues, repair: { scope: 'not-company' }, ask: null }
  }
  return { status: 'EXECUTE', issues, repair: null, ask: null }
}

// ── 4) 확인 질문 상태와 짧은 답 처리 ──
// state: { v:1, kind:'tool'|'confirm', question, options:[{id,text,tools?}], scope?, team?, period?, week?, plan?, asked }
const affirm = /^(?:응|어|네|넹|예|ㅇㅇ|ㅇㅋ|오케이|ok|맞아|맞아요|맞습니다|그래|그래요|좋아|좋아요|그렇게\s*해\s*줘?|그걸로|부탁해)(?=$|[\s,.!~]|\s*둘|\s*모두)/iu
const deny = /^(?:아니|아뇨|아니요|아니야|노|no|틀렸|다시)(?=$|[\s,.!~])/iu
const both = /둘\s*다|모두|전부|다\s*(?:보여|확인|알려)|둘이\s*다/u
const ordinals = [/첫\s*(?:번째|째)|1\s*번|일\s*번/u, /두\s*(?:번째|째)|2\s*번|이\s*번(?!\s*(?:주|달|월))/u, /세\s*(?:번째|째)|3\s*번|삼\s*번/u]
export function resolvePendingReply(state, reply, choose = null) {
  if (!state || !Array.isArray(state.options)) return { kind: 'new' }
  const text = String(reply ?? '').trim()
  const options = state.options
  if (choose) { const option = options.find(item => item.id === choose); return option ? { kind: 'option', option } : { kind: 'new' } }
  if (text.length > 40) return { kind: 'new' }
  if (deny.test(text) && text.replace(deny, '').replace(/^[s,.!~요]+/u, '').trim().length >= 2) return { kind: 'revise', text: text.replace(deny, '').replace(/^[s,.!~요]+/u, '').trim() }
  const bothOption = options.find(item => item.id === 'both')
  if (both.test(text) && bothOption) return { kind: 'option', option: bothOption }
  const reviewWords = { average: /평균/u, items: /업무\s*별|건\s*별|각각/u, late: /마감|기한|지연|밀린/u,
    meetings: /회의/u, reports: /보고/u }
  const reviewMatches = options.filter(option => reviewWords[option.id]?.test(text))
  if (reviewMatches.length === 1) return { kind: 'option', option: reviewMatches[0] }
  for (let i = 0; i < ordinals.length; i++) if (ordinals[i].test(text) && options[i]) return { kind: 'option', option: options[i] }
  // 선택지 문구의 핵심어가 답에 있으면 그 선택지("담당자별로", "날짜 기준으로")
  const words = option => option.text.split(/\s+/u).map(word => stripJosa(word).replace(/별$/u, '')).filter(word => word.length >= 2 && !/확인|업무$/u.test(word))
  const hits = options.filter(option => option.id !== 'both' && words(option).some(word => text.includes(word)))
  if (hits.length === 1) return { kind: 'option', option: hits[0] }
  if (hits.length > 1 && bothOption) return { kind: 'option', option: bothOption }
  // '응'만으로는 여러 선택지 중 하나를 고를 수 없다(예/아니요 확인일 때만 '예'로 본다).
  if (affirm.test(text)) { const yes = options.find(item => item.id === 'yes'); return yes ? { kind: 'option', option: yes } : { kind: 'unclear' } }
  if (deny.test(text)) {
    // "아니, KT만 빼줘"처럼 거절 뒤에 바꿀 내용이 있으면 대기 중인 계획을 고치는 후속 요청이다.
    const rest = text.replace(deny, '').replace(/^[s,.!~요]+/u, '').trim()
    return rest.length >= 2 ? { kind: 'revise', text: rest } : { kind: 'decline' }
  }
  return { kind: 'new' }
}

const runScopeValues = ['self', 'my_team', 'team', 'company']
// 클라이언트가 돌려보낸 확인 상태를 검증한다(등록된 도구·허용 값만). 권한·업체·계획은 실행 직전에 서버가 다시 검증한다.
export function validateAgentState(raw) {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1 || !['tool', 'confirm', 'plans'].includes(raw.kind)) return null
  if (typeof raw.question !== 'string' || raw.question.length > 500 || !Array.isArray(raw.options) || raw.options.length > AGENT_LIMITS.maxOptions + 1) return null
  const options = raw.options.filter(o => o && typeof o.id === 'string' && /^[a-z]{1,12}$/u.test(o.id) && typeof o.text === 'string' && o.text.length <= 60)
    .map(o => ({ id: o.id, text: o.text, ...(Array.isArray(o.tools) && { tools: o.tools.filter(t => Object.hasOwn(agentTools, t)).slice(0, 3) }) }))
  if (options.length !== raw.options.length) return null
  const scope = runScopeValues.includes(raw.scope) ? raw.scope : null
  const team = scope === 'team' && typeof raw.team === 'string' && raw.team.length <= 60 ? raw.team : null
  return { v: 1, kind: raw.kind, question: raw.question, options, scope, team,
    period: typeof raw.period === 'string' && raw.period.length <= 21 ? raw.period : null,
    week: raw.week === 'next' ? 'next' : 'this', asked: Number.isInteger(raw.asked) ? Math.min(Math.max(raw.asked, 0), 9) : 0,
    ...(raw.plan && typeof raw.plan === 'object' && !Array.isArray(raw.plan) && { plan: raw.plan }),
    // kind 'plans': 선택지별 계획(서버가 실행 직전 validateQueryPlan으로 다시 검증한다)
    ...(raw.kind === 'plans' && raw.plans && typeof raw.plans === 'object' && !Array.isArray(raw.plans) && { plans: Object.fromEntries(options.filter(o => raw.plans[o.id] && typeof raw.plans[o.id] === 'object').map(o => [o.id, raw.plans[o.id]])) }) }
}

// ── 5) 자연스러운 답변 첫 문장(검증된 결과의 수치만 사용) ──
export const subjectJosa = (word, pair = ['은', '는']) => {
  const last = String(word ?? '').trim().at(-1) ?? ''
  const code = last.charCodeAt(0) - 0xAC00
  if (code >= 0 && code <= 11171) return code % 28 ? pair[0] : pair[1]
  return /[013678lmnLMN]$/u.test(last) ? pair[0] : pair[1]
}
const statusPhrase = { all: '전체', open: '미완료', done: '완료', progress: '진행 중인', waiting: '대기 중인', overdue: '기한이 지난' }
// plan: 검증된 Query Plan, summary: workSummary(total·byStatus), scopeName: 실제 팀 이름
const periodNames = { today: '오늘', tomorrow: '내일', yesterday: '어제', thisWeek: '이번 주', nextWeek: '다음 주', lastWeek: '지난주', thisMonth: '이번 달', nextMonth: '다음 달', lastMonth: '지난달' }
function periodText(period) {
  if (!period) return ''
  const name = periodNames[period.key] ?? (period.start === period.end ? period.start : `${period.start ?? ''}~${period.end ?? ''}`)
  return `${name} ${{ due: '마감', start: '시작', completed: '' }[period.field] ?? ''}`.trim()
}
function planSubject(plan, scopeName) {
  const f = plan.filters
  const status = typeof f.status === 'string' ? f.status : null
  const when = periodText(f.period)
  const base = f.overdue && status !== 'done' ? `기한이 지난${['progress', 'waiting'].includes(status) ? ' ' + statusPhrase[status] : ''}`
    : f.notOverdue && status !== 'done' ? `마감이 지나지 않은 ${statusPhrase[status] ?? '미완료'}` : status === 'all' && when ? '' : statusPhrase[status] ?? ''
  const statusText = [when, base].filter(Boolean).join(' ')
  const owner = f.person ? `${String(f.person).replace(/\s+\([^)]*\)$/u, '')}님의 ` : ''
  const scope = scopeName ? `${scopeName}${owner ? ' ' : '의 '}` : ''
  const include = [f.company, ...(f.companies ?? [])].filter(Boolean)
  const about = include.length ? `${include.join('·')} ` : f.keyword ? `‘${f.keyword}’ 관련 ` : ''
  return `${scope}${owner}${about}${statusText ? statusText + ' ' : ''}업무`.replace(/\s+/gu, ' ').trim()
}
// 실행 전 확인 문장: "솔루션개발 2팀의 진행 중인 업무 중 ‘보안’이 들어간 업무를 제외하고 건수를 셀까요?"
export function planQuestion(plan, scopeName = null) {
  if (!plan?.filters) return null
  const f = plan.filters
  const out = [...(f.excludeCompanies ?? []), ...(f.excludeKeywords ?? []).map(word => `‘${word}’`)]
  const action = plan.intent === 'count' ? '건수를 셀까요?' : '목록을 보여 드릴까요?'
  return `${planSubject(plan, scopeName)}${out.length ? ` 중 ${joinNames(out)}${subjectJosa(out.at(-1).replace(/’$/u, ''), ['을', '를'])} 제외하고` : plan.intent === 'count' ? '의' : ''} ${action}`
}
export function workLead(plan, summary, scopeName = null) {
  if (!plan?.filters || !summary) return null
  return workLeadOf(plan, summary, planSubject(plan, scopeName))
}
function workLeadOf(plan, summary, subject) {
  const f = plan.filters
  // 제외 업체와 제외 검색어를 모두 밝힌다(실행 조건을 숨기지 않는다).
  const excluded = [...(f.excludeCompanies ?? []), ...(f.excludeKeywords ?? []).map(word => `‘${word}’`)]
  const n = summary.total
  const lead = excluded.length
    ? `${subject} 중 ${joinNames(excluded)}${subjectJosa(excluded.at(-1).replace(/’$/u, ''), ['을', '를'])} 제외하면 ${n ? `${n}건이 남습니다.` : '남는 업무가 없습니다.'}`
    : n ? `${subject}${subjectJosa(subject)} ${n}건입니다.` : `${subject}${subjectJosa(subject)} 0건으로, 조건에 맞는 업무가 없습니다.`
  const parts = [['진행 중', summary.byStatus?.progress], ['대기', summary.byStatus?.waiting], ['완료', summary.byStatus?.done]].filter(([, v]) => v > 0)
  const detail = n > 0 && parts.length > 1 ? ` ${parts.map(([label, v]) => `${label} ${v}건`).join(', ')}입니다.` : ''
  return lead + detail
}

// 업체 이름 나열: "KT와 포스코DX"
export const joinNames = names => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')}${subjectJosa(names.at(-2), ['과', '와'])} ${names.at(-1)}`

// ── 6) 의미 기반 재판단(LLM 보조)의 근거 결합 ──
// NLU 후보(도메인·의도 상위 후보) → 등록 도구 후보. LLM 판단과 독립된 두 번째 근거로 쓴다.
export function nluToolCandidates(heads, minP = 0.05) {
  const pick = head => [head, ...(head?.alternatives ?? [])].filter(c => c && c.p >= minP).map(c => c.label)
  const domains = pick(heads?.domain), intents = pick(heads?.intent)
  const tools = new Set()
  for (const d of domains) {
    if (d === 'briefing') tools.add('briefing')
    if (d === 'report') tools.add('report')
    if (d === 'approval') tools.add('approvals')
    if (d === 'meeting') { tools.add('meetingSearch'); if (intents.includes('summary')) tools.add('meetings') }
    if (d === 'work') for (const i of intents) {
      if (['list', 'count', 'assignee'].includes(i)) tools.add('work')
      if (i === 'priority') tools.add('priority')
      if (i === 'aggregate') { tools.add('stats'); tools.add('workload') }
      if (i === 'compare') tools.add('compare')
    }
  }
  return [...tools]
}
// 질문의 결정론 요건이 가리키는 도구(근거가 있을 때만).
export function cueTools(request) {
  const out = []
  if (request.needs.byDate) out.push('schedule')
  if (request.needs.byPerson) out.push('workload')
  if (request.approval === 'APPROVED' && request.needs.meetingSummary) out.push('meetings')
  if (['PENDING', 'DRAFT'].includes(request.approval)) out.push('approvals')
  return out
}
// current: 지금 계획의 도구, llm: LLM이 고른 도구(null/unsure 가능), support: NLU 후보·결정론 요건 도구, planGap: 계획이 설명하지 못한 말이 있음
// 결과: keep(그대로) · repair(자동 재해석) · ask(두 해석 중 하나를 묻는다)
export function decideToolJudgment({ current, llm, nluSupport = [], cueSupport = [], planGap = false }) {
  if (!llm || llm === 'unsure' || llm === current) return { action: 'keep' }
  if (!Object.hasOwn(agentTools, llm)) return { action: 'keep' }
  const supported = nluSupport.includes(llm) || cueSupport.includes(llm)
  // 일반 업무 조회가 질문의 일부를 설명하지 못하고 LLM이 전용 분석 도구를 고르면, 읽기 전용 도구이므로 재해석해 실행하고 원래 해석은 선택지로 남긴다.
  const genericGap = current === 'work' && planGap && llm !== 'work'
  if (supported || genericGap) return { action: 'repair', tool: llm, evidence: supported ? 'llm+nlu' : 'llm+gap' }
  return { action: 'ask', options: [current, llm] }
}

// ── 7) 답변 요약 문장: 실행기 facts에서 서버가 만든 사실 문장(수치·이름·날짜는 결과 그대로) ──
export function summaryFacts(tool, facts) {
  if (!facts) return []
  const out = []
  if (tool === 'briefing') {
    out.push(facts.overdue ? `기한이 지난 업무가 ${facts.overdue}건 있습니다.` : '기한이 지난 업무는 없습니다.')
    out.push(facts.dueToday ? `오늘 마감은 ${facts.dueToday}건입니다${facts.dueTodayTitles?.length ? `(${facts.dueTodayTitles.slice(0, 2).join(', ')})` : ''}.` : '오늘 마감인 업무는 없습니다.')
    if (facts.startToday) out.push(`오늘 시작하는 업무가 ${facts.startToday}건 있습니다.`)
    out.push(facts.dueTomorrow ? `내일 마감은 ${facts.dueTomorrow}건입니다.` : '내일 마감인 업무는 없습니다.')
    if (facts.pendingApprovals) out.push(`결재 대기 회의록이 ${facts.pendingApprovals}건 있습니다.`)
    out.push(`이번 주에 완료한 업무는 ${facts.weekDone}건입니다.`)
  } else if (tool === 'report') {
    out.push(`${facts.label} 동안 ${facts.completed}건을 완료했고 ${facts.started}건이 새로 시작됐습니다.`)
    if (facts.dueOpen) out.push(`기간 안에 마감인데 아직 끝나지 않은 업무가 ${facts.dueOpen}건 있습니다.`)
    out.push(`현재 기한이 지난 미완료 업무는 누적 ${facts.overdueNow}건입니다.`)
    out.push(facts.quotes ? `기간 안에 기록된 이슈·회의 결정 ${facts.quotes}건을 원문 그대로 인용했습니다.` : '기간 안에 기록된 이슈·회의 결정은 없습니다.')
  } else if (tool === 'meetings') {
    out.push(facts.count ? `${facts.from} ~ ${facts.to}에 승인된 회의록은 ${facts.count}건입니다.` : `${facts.from} ~ ${facts.to}에 승인된 회의록이 없습니다.`)
    if (facts.latest) out.push(`가장 최근 회의는 ${facts.latest}입니다.`)
  } else if (tool === 'risk') {
    out.push(facts.atRisk ? `3일 안에 마감인데 아직 시작하지 않은 업무가 ${facts.atRisk}건 있습니다.` : '3일 안에 마감인데 시작하지 않은 업무는 없습니다.')
    out.push(facts.overdue ? `이미 기한이 지난 미완료 업무는 ${facts.overdue}건이고, 가장 오래된 것은 ${facts.oldestDays}일 지났습니다.` : '기한이 지난 미완료 업무는 없습니다.')
  } else if (tool === 'workload') {
    out.push(`미완료 업무가 가장 많은 사람은 ${facts.top}(${facts.topOpen}건)이고, 중앙값은 ${facts.median}건입니다.`)
    out.push(facts.heavy?.length ? `중앙값보다 업무가 크게 몰린 사람은 ${facts.heavy.join(', ')}입니다.` : '중앙값보다 업무가 크게 몰린 사람은 없습니다.')
    if (facts.idle) out.push(`미완료 업무가 없는 구성원은 ${facts.idle}명입니다.`)
  } else if (tool === 'schedule') {
    out.push(facts.busy?.length ? `일정이 몰린 날은 ${facts.busy.join(', ')}입니다.` : `특별히 일정이 몰린 날은 없습니다${facts.peak ? `(진행 대상이 가장 많은 날 ${facts.peak})` : ''}.`)
    if (facts.carried) out.push(`그 전에 기한이 지난 미완료 ${facts.carried}건은 따로 남아 있습니다.`)
  }
  return out
}
