// 확정 사실(Fact Object, v3 A5, 2026-12-07). 설계: docs/AI_ASSISTANT_ARCHITECTURE_V3.md
// 확정 실행 계획(plan) + 실행 결과(result) → 답 문장·LLM 답 생성·답 검증이 함께 쓰는 사실 하나.
// 조건 표시는 이 파일의 conditionText 하나로 만든다(템플릿마다 조건을 따로 적다가 제외 업체·날짜가 빠지던 문제, R5).
const STATUS_TEXT = { all: '모든 상태', open: '미완료(진행 중·대기)', progress: '진행 중', waiting: '대기', done: '완료' }
const FIELD_TEXT = { due: '마감', completed: '완료', start: '시작' }
const md = day => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`
const ymd = (day, base) => day.slice(0, 4) === base ? md(day) : `${day.slice(0, 4)}년 ${md(day)}`

export function rangeText(range, today) {
  if (!range || (!range.start && !range.end)) return ''
  const base = (today ?? range.start ?? range.end).slice(0, 4)
  if (range.start && range.end) return range.start === range.end ? ymd(range.start, base) : `${ymd(range.start, base)}~${ymd(range.end, base)}`
  return range.start ? `${ymd(range.start, base)} 이후` : `${ymd(range.end, base)}까지`
}

const STATUS_KEY = { 완료: 'done', '진행 중': 'progress', 대기: 'waiting' }
// 업무 원문 요약 형식(team-assistant.mjs workExcerpt와 같은 계약): [업체 · ]담당자 X · 기간 시작 ~ 마감 · 상태[ · 메모]
const excerptOf = /^(?:(?<company>[^·\n]+?) · )?담당자 (?<owner>[^·\n]+?) · 기간 (?<start>\d{4}-\d{2}-\d{2}) ~ (?<due>\d{4}-\d{2}-\d{2}) · (?<status>완료|진행 중|대기)/u
export function workFacts(plan, result, { teamName = null, applied = [], warnings = [], today = null, viewAll = true } = {}) {
  const f = plan.filters
  const sources = result.sources ?? []
  const byStatus = { progress: 0, waiting: 0, done: 0 }
  const parsed = sources.map(s => ({ s, m: excerptOf.exec(s.excerpt ?? '')?.groups ?? {} }))
  for (const { m } of parsed) { const k = STATUS_KEY[m.status]; if (k) byStatus[k]++ }
  // 업무 순서도 사실로 정한다: 마감일 순(계획이 늦은 순을 요청했으면 늦은 순). 같은 날은 원래 순서. 답 문장의 ‘가장 이른·늦은’ 말은 이 순서로 검증한다.
  const order = plan.sort?.direction === 'desc' ? 'due_desc' : 'due_asc'
  const sign = order === 'due_desc' ? -1 : 1
  const ordered = parsed.map((row, i) => ({ ...row, i })).sort((a, b) => sign * String(a.m.due ?? '9999').localeCompare(String(b.m.due ?? '9999')) || a.i - b.i)
  return {
    conditions: { scope: plan.scope, viewAll, defaultTeam: f.team === '우리팀', team: f.team ? teamName ?? (f.team === '우리팀' ? '우리 팀' : f.team) : null, person: f.person ?? null, status: f.status ?? 'all', overdue: Boolean(f.overdue),
      range: f.period ? { start: f.period.start ?? null, end: f.period.end ?? null } : null, dateField: f.period?.field ?? null,
      companies: f.companies ?? [], excludeCompanies: f.excludeCompanies ?? [], keyword: f.keyword ?? '', output: plan.intent },
    result: { total: sources.length, byStatus, order, items: ordered.slice(0, 12).map(({ s, m }) => ({ title: s.title, team: s.context, company: m.company ?? null, assignee: m.owner ?? null, due: m.due ?? null, status: m.status ?? null })) },
    applied, warnings, today,
  }
}

// 적용한 조건을 빠짐없이: 범위·담당자·업체(제외 포함)·검색어·기간(실제 날짜와 기준)·상태·기한 초과.
// 조건 하나하나(type·text)로 내보내 답 표시(conditionText)와 LLM 답 검증(A6)이 같은 목록을 쓴다.
export function conditionParts(c, today = null) {
  const parts = []
  // 범위(팀·회사)와 담당자는 서로 다른 조건이라 둘 다 밝힌다(Codex A5 검토). 회사 범위는 실제 열람 범위대로.
  if (c.team) parts.push({ type: 'team', text: c.team, value: c.team })
  else if (c.scope === 'company') parts.push({ type: 'company', text: c.viewAll === false ? '회사 전체 중 열람 가능한 팀' : '회사 전체', value: c.viewAll !== false })
  if (c.person) parts.push({ type: 'person', text: `${c.person}님`, value: c.person })
  if (c.companies?.length) parts.push({ type: 'companies', text: `‘${c.companies.join('·')}’ 관련`, value: c.companies })
  if (c.excludeCompanies?.length) parts.push({ type: 'excludeCompanies', text: `‘${c.excludeCompanies.join('·')}’ 제외`, value: c.excludeCompanies })
  if (c.keyword) parts.push({ type: 'keyword', text: `‘${c.keyword}’ 포함`, value: c.keyword })
  const when = rangeText(c.range, today)
  if (when) parts.push({ type: 'range', text: c.dateField && FIELD_TEXT[c.dateField] ? `${when} ${FIELD_TEXT[c.dateField]}` : `${when} 기간에 걸친`, value: c.range, field: FIELD_TEXT[c.dateField] ?? null })
  if (c.overdue) parts.push({ type: 'overdue', text: '기한 초과', value: true })
  if (c.status) parts.push({ type: 'status', text: STATUS_TEXT[c.status] ?? c.status, value: c.status })
  return parts
}
export const conditionText = (c, today = null) => conditionParts(c, today).map(part => part.text).join(' · ')

export function workHead(facts) {
  const text = conditionText(facts.conditions, facts.today)
  return facts.result.total ? `${text} 업무 ${facts.result.total}건을 찾았습니다.` : `${text} 업무를 열람 범위에서 찾지 못했습니다(0건).`
}

// 비교: 모든 대상에 같은 조건은 한 번, 대상마다 다른 조건(기간·날짜 기준·상태 등)은 그 대상 옆에 밝힌다(Codex fix2 검토).
export function compareText(labels, plans, { today = null, viewAll = true, measure = 'count' } = {}) {
  const conds = plans.map(plan => workFacts(plan, { sources: [] }, { today, viewAll }).conditions)
  const keys = Object.keys(conds[0]).filter(key => key !== 'output')
  const same = key => conds.every(c => JSON.stringify(c[key]) === JSON.stringify(conds[0][key]))
  // 기간과 날짜 기준은 함께 다닌다: 기간이 대상마다 다르면 날짜 기준도 대상 쪽에 쓴다
  const shared = key => same(key) && !(key === 'dateField' && !same('range'))
  const blank = { person: null, companies: [], keyword: '', team: null, excludeCompanies: [], range: null, dateField: null, overdue: false, status: null, scope: null, viewAll }
  const common = { ...blank, ...Object.fromEntries(keys.filter(shared).map(key => [key, conds[0][key]])) }
  // 대상 이름(라벨)이 이미 보여 주는 칸(담당자·업체·검색어·팀)은 대상 옆에 다시 쓰지 않는다
  const own = c => ({ ...blank, ...Object.fromEntries(keys.filter(key => !shared(key) && !['person', 'companies', 'keyword', 'team'].includes(key)).map(key => [key, c[key]])) })
  const sides = labels.map((label, i) => { const text = conditionText(own(conds[i]), today); return text ? `${label}(${text})` : label })
  const sharedText = conditionText(common, today)
  return `${sides.join(' · ')}의 ${sharedText ? `${sharedText} ` : ''}업무를 ${measure === 'due' ? '마감일로' : '건수로'} 비교했습니다.`
}

// 자료 범위 사실(정책 4): 업무 기록에 없는 것은 셀 수 없다. 계획의 모양(담당자별·기한 초과)에 따라 붙인다(질문 표현과 무관).
export function recordScopeFacts({ byPerson = false, overdue = false } = {}) {
  const out = []
  if (byPerson) out.push('건수는 업무 기록 기준이며, 업무 난이도·소요 시간·성과는 기록에 없어 반영되지 않았습니다.')
  if (overdue) out.push('기한을 넘긴 사유는 업무 기록에 없어 알 수 없습니다.')
  return out
}
