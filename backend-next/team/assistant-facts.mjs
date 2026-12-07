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
export function workFacts(plan, result, { teamName = null, applied = [], warnings = [], today = null } = {}) {
  const f = plan.filters
  const sources = result.sources ?? []
  const byStatus = { progress: 0, waiting: 0, done: 0 }
  const parsed = sources.map(s => ({ s, m: excerptOf.exec(s.excerpt ?? '')?.groups ?? {} }))
  for (const { m } of parsed) { const k = STATUS_KEY[m.status]; if (k) byStatus[k]++ }
  return {
    conditions: { scope: plan.scope, team: f.team ? teamName ?? (f.team === '우리팀' ? '우리 팀' : f.team) : null, person: f.person ?? null, status: f.status ?? 'all', overdue: Boolean(f.overdue),
      range: f.period ? { start: f.period.start ?? null, end: f.period.end ?? null } : null, dateField: f.period?.field ?? null,
      companies: f.companies ?? [], excludeCompanies: f.excludeCompanies ?? [], keyword: f.keyword ?? '', output: plan.intent },
    result: { total: sources.length, byStatus, items: parsed.slice(0, 12).map(({ s, m }) => ({ title: s.title, team: s.context, company: m.company ?? null, assignee: m.owner ?? null, due: m.due ?? null, status: m.status ?? null })) },
    applied, warnings, today,
  }
}

// 적용한 조건을 빠짐없이 한 줄로: 범위·담당자·업체(제외 포함)·검색어·기간(실제 날짜와 기준)·상태·기한 초과
export function conditionText(c, today = null) {
  const parts = []
  if (c.person) parts.push(`${c.person}님`)
  else if (c.team) parts.push(c.team)
  else if (c.scope === 'company') parts.push('회사 전체')
  if (c.person && c.team) parts.push(c.team)
  if (c.companies?.length) parts.push(`‘${c.companies.join('·')}’ 관련`)
  if (c.excludeCompanies?.length) parts.push(`‘${c.excludeCompanies.join('·')}’ 제외`)
  if (c.keyword) parts.push(`‘${c.keyword}’ 포함`)
  const when = rangeText(c.range, today)
  if (when) parts.push(c.dateField && FIELD_TEXT[c.dateField] ? `${when} ${FIELD_TEXT[c.dateField]}` : `${when} 기간에 걸친`)
  if (c.overdue) parts.push('기한 초과')
  parts.push(STATUS_TEXT[c.status] ?? c.status)
  return parts.join(' · ')
}

export function workHead(facts) {
  const text = conditionText(facts.conditions, facts.today)
  return facts.result.total ? `${text} 업무 ${facts.result.total}건을 찾았습니다.` : `${text} 업무를 열람 범위에서 찾지 못했습니다(0건).`
}
