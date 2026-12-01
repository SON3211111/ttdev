// 공통 부정 처리·극성 검사.
// 부정(제외) 절은 조건 종류와 무관하게 assistant-agent.mjs의 exclusionClauses 하나로 찾는다(빼고·말고·제외·필요 없어·아닌·외에·이외).
// 실행 계획의 긍정 조건(업체·검색어·담당자·팀·상태·기간·기한 초과)이 부정 절 안의 말과 같으면 극성이 뒤집힌 것이다.
// 고칠 수 있는 종류(업체·검색어·상태·기한)는 계획을 고치고, 지원하지 않는 부정(담당자·팀·기간 제외)은 확정 답을 막는다.
// 부정 절이 계획 어디에도 반영되지 않았으면(조용히 무시) 미반영으로 밝힌다.
import { exclusionClauses, stripJosa, withoutExclusions } from './assistant-agent.mjs'

const key = value => String(value ?? '').normalize('NFKC').replace(/\s/gu, '').toLowerCase()
const bare = name => String(name ?? '').replace(/\s+\([^)]*\)$/u, '')
const stateWords = {
  progress: /진행/u,
  waiting: /대기|(?:시작|착수)\s*전|(?:시작|착수)(?:도|을)?\s*(?:안|못)|(?:시작|착수)\s*(?:하|되)지\s*(?:않|못)|손(?:도|을)?\s*(?:안|못|대지\s*않)/u,
  done: /(?<!미\s*)(?:완료|끝난|끝낸|마친|마무리)/u,
}
const openWords = /미\s*완료|안\s*끝난|못\s*끝낸/u
const deadlineWords = /기한|마감|지연|연체|밀[린려]|늦[어은]/u
const periodWords = {
  today: /오늘/u, tomorrow: /내일/u, yesterday: /어제/u, thisWeek: /이번\s*주|금주/u, nextWeek: /다음\s*주|차주/u, lastWeek: /지난\s*주|저번\s*주/u,
  thisMonth: /이번\s*달|이달|금월/u, nextMonth: /다음\s*달/u, lastMonth: /지난\s*달|저번\s*달/u,
}
const anyPeriod = new RegExp(Object.values(periodWords).map(r => r.source).join('|'), 'u')
const statusSets = { open: ['progress', 'waiting'], done: ['done'], progress: ['progress'], waiting: ['waiting'], all: ['done', 'progress', 'waiting'],
  'done+progress': ['done', 'progress'], 'done+waiting': ['done', 'waiting'] }
const statesOf = status => typeof status === 'string' ? statusSets[status] ?? [] : status?.include ?? []
const statusKey = states => Object.entries(statusSets).find(([, v]) => v.length === states.length && v.every(s => states.includes(s)))?.[0] ?? { include: states }
const negatedStates = phrase => openWords.test(phrase) ? ['progress', 'waiting'] : Object.entries(stateWords).filter(([, r]) => r.test(phrase)).map(([s]) => s)

export const negatedPhrases = question => exclusionClauses(question).map(c => c.phrase).filter(Boolean)
const notDone = /(?:완료|처리|마무리)(?:가|는|도|를)?\s*(?:못|안)\s*(?:한|된|됐)|(?:완료|처리|마무리)\s*(?:되|하)지\s*(?:않|못)|(?:안|못)\s*끝[난낸]/u
// 부정 절 밖에서 긍정으로 말한 상태(“진행 업무”, “대기 중인”, “완료된”). 계획이 이 상태를 빼면 극성이 뒤집힌 것이다.
function positiveStates(rest) {
  if (notDone.test(rest) || /미\s*완료/u.test(rest)) return []
  const out = []
  if (/진행\s*(?:중|하는|되는|하고|업무|건|일)/u.test(rest)) out.push('progress')
  if (/대기\s*(?:중|인|업무|건|일)?(?=\s|$|[?!.,])/u.test(rest)) out.push('waiting')
  if (/(?:완료(?:된|한)|끝난|끝낸|마친)\s*(?:업무|건|일|거|것)/u.test(rest)) out.push('done')
  return out
}

// 반환: { conflicts: [{ type, value, phrase, repairable }], unreflected: [phrase] }
export function polarityCheck(question, filters) {
  const conflicts = [], unreflected = []
  if (!filters) return { conflicts, unreflected }
  const f = filters
  const included = [f.company, ...(f.companies ?? [])].filter(Boolean)
  const states = statesOf(f.status)
  for (const phrase of negatedPhrases(question)) {
    const p = key(phrase)
    let reflected = false
    for (const name of included) if (p.includes(key(name))) conflicts.push({ type: 'company', value: name, phrase, repairable: true })
    for (const word of String(f.keyword ?? '').split(/\s+/u).filter(Boolean)) if (key(stripJosa(word)).length >= 2 && p.includes(key(stripJosa(word)))) conflicts.push({ type: 'keyword', value: word, phrase, repairable: true })
    if (f.person && p.includes(key(bare(f.person)))) conflicts.push({ type: 'person', value: bare(f.person), phrase, repairable: false })
    if (f.team && !/^우리\s*팀$/u.test(f.team) && p.includes(key(f.team))) conflicts.push({ type: 'team', value: f.team, phrase, repairable: false })
    const periodKey = f.period?.key
    const periodHit = periodKey && periodWords[periodKey]?.test(phrase)
    if (periodHit) conflicts.push({ type: 'period', value: periodKey, phrase, repairable: false })
    // 기간 표현이 없는 기한 부정(“지연된 거 빼고”)만 기한 초과의 반대로 본다(“오늘 마감인 건 빼고”는 기간 제외).
    const deadline = deadlineWords.test(phrase) && !anyPeriod.test(phrase)
    if (deadline && f.overdue) conflicts.push({ type: 'deadline', value: 'overdue', phrase, repairable: true })
    const negStates = negatedStates(phrase)
    const hitStates = negStates.filter(s => states.includes(s))
    if (hitStates.length) conflicts.push({ type: 'status', value: hitStates, phrase, repairable: true })
    // 반영 여부: 제외 조건·상태 집합·기한 미도래 중 하나로 이 부정이 계획에 들어가 있는가.
    if ((f.excludeCompanies ?? []).some(name => p.includes(key(name))) || (f.excludeKeywords ?? []).some(word => key(stripJosa(word)).length >= 2 && p.includes(key(stripJosa(word))))) reflected = true
    if (negStates.length && !hitStates.length && states.length) reflected = true
    if (deadline && f.notOverdue) reflected = true
    if (/회사|전사|전체\s*공개|개인/u.test(phrase)) reflected = true // 범위 제외는 조회 범위로 처리한다.
    // 반영되지 않은 기간 부정(“이번 주 마감 아닌 것”)은 기간 제외를 지원하지 않으므로 막는다.
    if (!reflected && !conflicts.some(c => c.phrase === phrase)) {
      if (anyPeriod.test(phrase)) conflicts.push({ type: 'period', value: phrase, phrase, repairable: false })
      else unreflected.push(phrase)
    }
  }
  const rest = withoutExclusions(question)
  const notDoneMatch = rest.match(notDone)?.[0]
  if (notDoneMatch && states.includes('done')) conflicts.push({ type: 'status', value: ['done'], phrase: notDoneMatch, repairable: true })
  // 반대 방향: 긍정으로 말한 상태·업체가 계획에서 빠졌다.
  const wanted = positiveStates(rest)
  if (states.length && wanted.length && wanted.some(s => !states.includes(s))) conflicts.push({ type: 'statusDropped', value: wanted, phrase: wanted.map(s => ({ progress: '진행 중', waiting: '대기', done: '완료' })[s]).join('·'), repairable: true })
  for (const name of f.excludeCompanies ?? []) if (key(rest).includes(key(name))) conflicts.push({ type: 'companyDropped', value: name, phrase: name, repairable: true })
  return { conflicts, unreflected }
}

// 고칠 수 있는 충돌만 고친다. 하나라도 지원하지 않는 부정이면 null(확정 답을 막는다).
export function repairPolarity(filters, conflicts) {
  if (!conflicts.length || conflicts.some(c => !c.repairable)) return null
  let f = { ...filters }
  for (const c of conflicts) {
    if (c.type === 'company') {
      f = { ...f, company: key(f.company) === key(c.value) ? null : f.company, companies: (f.companies ?? []).filter(name => key(name) !== key(c.value)),
        excludeCompanies: [...new Set([...(f.excludeCompanies ?? []), c.value])] }
    } else if (c.type === 'keyword') {
      const left = String(f.keyword ?? '').split(/\s+/u).filter(word => word && key(word) !== key(c.value)).join(' ') || null
      f = { ...f, keyword: left, excludeKeywords: [...new Set([...(f.excludeKeywords ?? []), stripJosa(c.value)])] }
    } else if (c.type === 'deadline') {
      f = { ...f, overdue: false, notOverdue: true }
    } else if (c.type === 'statusDropped') {
      f = { ...f, status: statusKey(c.value) }
    } else if (c.type === 'companyDropped') {
      f = { ...f, excludeCompanies: (f.excludeCompanies ?? []).filter(name => key(name) !== key(c.value)), companies: [...new Set([...(f.companies ?? []), c.value])] }
    } else if (c.type === 'status') {
      const current = statesOf(f.status)
      const kept = current.filter(s => !c.value.includes(s))
      const next = kept.length ? kept : statusSets.all.filter(s => !c.value.includes(s))
      f = { ...f, status: statusKey(next) }
    }
  }
  return f
}

const typeLabel = { company: '업체', keyword: '검색어', person: '담당자', team: '팀', period: '기간', deadline: '기한', status: '상태', statusDropped: '상태', companyDropped: '업체' }

// 최종 응답 안전장치(모든 경로): 남아 있는 극성 충돌은 확정 답으로 내보내지 않고, 미반영 부정은 밝힌다.
export function polarityGuard(question, payload) {
  const filters = payload?.plan?.filters
  if (!filters || typeof payload.answer !== 'string' || ['clarification', 'help'].includes(payload.kind) || payload.clarification) return payload
  const { conflicts, unreflected } = polarityCheck(question, filters)
  if (conflicts.length) {
    const c = conflicts[0]
    const unsupported = conflicts.filter(item => !item.repairable).map(item => typeLabel[item.type])
    return { kind: 'help', sources: [], unavailable: false, polarity: { status: 'blocked', conflicts: conflicts.map(({ type, value, phrase }) => ({ type, value: String(value), phrase })) },
      answer: (c.type.endsWith('Dropped') ? `요청하신 ‘${c.phrase}’ 조건이 조회 조건에서 빠져 있어 결과를 보여 드리지 않았습니다. `
        : `‘${c.phrase}’을(를) 빼 달라는 요청인데, 조회 조건에는 ${typeLabel[c.type]} 조건으로 포함되어 있어 결과를 보여 드리지 않았습니다. `)
        + (unsupported.length ? `${[...new Set(unsupported)].join('·')} 제외 조건은 아직 지원하지 않습니다. 포함할 대상을 직접 말씀해 주세요(예: “김지우 업무만”, “다음 주 마감 업무”).` : '조건을 다시 말씀해 주세요.') }
  }
  if (unreflected.length) {
    const notice = `※ ‘${unreflected.join('’, ‘')}’ 제외 요청은 조회 조건에 반영하지 못했습니다. 아래 결과에는 포함되어 있을 수 있습니다.`
    return { ...payload, answer: `${payload.answer}\n${notice}`, polarity: { status: 'unreflected', phrases: unreflected },
      coverage: { status: 'unmet', missing: [...(payload.coverage?.missing ?? []), ...unreflected.map(phrase => `‘${phrase}’ 제외`)] },
      ...(payload.verification && { verification: { ...payload.verification, status: payload.verification.status === 'verified' ? 'partial' : payload.verification.status, note: notice } }) }
  }
  return payload
}
