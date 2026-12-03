// LLM 전용 기본 조회(v2) 실제 API 검증. 인증 API(18160, 개발 서버, ASSISTANT_BASIC_LLM_MODEL)에 질문하고,
// 기대 조건(사람이 쓴 것)으로 만든 독립 읽기 전용 SQL 건수와 응답 건수·적용 조건을 대조한다. 계획(plan)으로 정답을 만들지 않는다.
// 사용: node with-demo-auth.mjs llm-basic-e2e.mjs results/<라벨>/e2e.json   계정 eval.member1(평가검증팀, 팀원)
import { writeFileSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = 'http://127.0.0.1:18160'
const email = 'eval.member1@example.test'
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = shift(today, -wd)
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
const [Y, M] = today.split('-').map(Number)
const R = { today: [today, today], this_week: [mon, shift(mon, 6)], last_week: [shift(mon, -7), shift(mon, -1)], next_week: [shift(mon, 7), shift(mon, 13)],
  this_month: [`${today.slice(0, 7)}-01`, monthEnd(Y, M)], last_month: [new Date(Date.UTC(Y, M - 2, 1)).toISOString().slice(0, 10), monthEnd(Y, M - 1)] }
const next = n => [today, shift(today, n)]
const [me] = sql(`SELECT id, team_id AS teamId FROM team_users WHERE email=N'${email}'`)
const q = s => "N'" + String(s).replaceAll("'", "''") + "'"
const states = { all: ['DONE', 'IN_PROGRESS', 'WAITING'], open: ['IN_PROGRESS', 'WAITING'], done: ['DONE'], progress: ['IN_PROGRESS'], waiting: ['WAITING'] }

// 기대 조건 → 독립 SQL(팀원 열람 범위: 자기 팀 공유 업무 + 본인 개인 업무)
function expectedWork(e) {
  const status = e.overdue && ['all', 'done'].includes(e.status ?? 'all') ? 'open' : e.status ?? 'all'
  const where = [`(w.personal_owner_id=${me.id} OR (w.personal_owner_id IS NULL AND w.team_id=${me.teamId}))`, `w.status IN (${states[status].map(s => `'${s}'`).join(',')})`]
  if ((e.scope ?? 'my_team') === 'my_team') where.push(`w.personal_owner_id IS NULL AND w.team_id=${me.teamId}`)
  if (e.scope === 'self') where.push(`w.assignee_id=${me.id}`)
  if (e.overdue) where.push(`w.status<>'DONE' AND w.due_date<'${today}'`)
  if (e.companies?.length) where.push(`REPLACE(ISNULL(w.company,N''),N' ',N'') IN (${e.companies.map(c => q(c.replace(/\s/gu, ''))).join(',')})`)
  if (e.exclude?.length) where.push(`REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (${e.exclude.map(c => q(c.replace(/\s/gu, ''))).join(',')})`)
  if (e.period) {
    const [from, to] = e.period, field = (e.field ?? 'overlap') === 'overlap' && status === 'done' ? 'completed' : e.field ?? 'overlap'
    if (field === 'overlap') { where.push(`w.start_date<='${to}'`); if (from) where.push(`w.due_date>='${from}'`) }
    else { const col = { due: 'w.due_date', completed: 'w.completed_date' }[field]; if (from) where.push(`${col}>='${from}'`); where.push(`${col}<='${to}'`) }
  }
  return sql(`SELECT COUNT(*) AS n FROM team_work w WHERE ${where.join(' AND ')}`)[0].n
}
function expectedMeetings(e) {
  const where = [`m.team_id=${me.teamId}`]
  if (e.approval) where.push(`m.approval_status='${e.approval}'`)
  if (e.period) where.push(`m.meeting_date>='${e.period[0]}' AND m.meeting_date<='${e.period[1]}'`)
  return sql(`SELECT COUNT(*) AS n FROM team_meetings m WHERE ${where.join(' AND ')}`)[0].n
}

// expect: { kind: 'work'|'meeting'|'multi'|'ask'|'unsupported'|'denied', ... }. setup: 앞 턴(문맥 만들기)
const SETUP_KT = '우리 팀 KT 관련 미완료 업무 보여줘'
const cases = [
  ['기본-대기', '우리 팀 대기 업무 몇 건이야?', { kind: 'work', status: 'waiting', intent: 'count' }],
  ['기본-완료목록', '내 완료된 업무 보여줘', { kind: 'work', scope: 'self', status: 'done', intent: 'list' }],
  ['동의어-착수전', '우리 팀 일 중에 아직 착수 전인 것만 추려줘', { kind: 'work', status: 'waiting' }],
  ['동의어-밀린', '지금 밀려 있는 우리 팀 업무 몇 건?', { kind: 'work', overdue: true, intent: 'count' }],
  ['미완료', '우리 팀 아직 안 끝난 일 몇 개야', { kind: 'work', status: 'open', intent: 'count' }],
  ['이번주마감', '이번 주 마감인 우리 팀 업무', { kind: 'work', period: R.this_week, field: 'due' }],
  ['지난달완료', '지난달에 끝낸 우리 팀 업무 몇 건이야?', { kind: 'work', status: 'done', period: R.last_month, field: 'completed', intent: 'count' }],
  ['N일이내', '앞으로 7일 이내 마감인 내 업무', { kind: 'work', scope: 'self', period: next(7), field: 'due' }],
  ['업체포함', 'KT 관련 미완료 업무 보여줘', { kind: 'work', companies: ['KT'], status: 'open' }],
  ['업체2개', '우리 팀 일 중에 가온테크랑 KT 건만 모아줘', { kind: 'work', companies: ['가온테크', 'KT'] }],
  ['업체제외', '한빛상사 말고 나머지 고객사 진행 건 보여줘', { kind: 'work', status: 'progress', exclude: ['한빛상사'] }],
  ['업체제외2', '네이버랑 KT 빼고 우리 팀 진행 업무', { kind: 'work', status: 'progress', exclude: ['네이버', 'KT'] }],
  ['부정-필요없어', '우리 팀 진행 중 업무 중에 KT는 필요 없어', { kind: 'work', status: 'progress', exclude: ['KT'] }],
  ['상태제외', '완료된 거 말고 우리 팀 업무 몇 건', { kind: 'work', status: 'open', intent: 'count' }],
  ['업체+기한초과', 'KT 관련해서 기한 넘긴 거 있어?', { kind: 'work', companies: ['KT'], overdue: true }],
  ['키워드', '우리 팀 업무 중에 대시보드 관련된 거 찾아줘', { kind: 'work', keyword: '대시보드' }],
  ['전사', '회사 전체 진행 중 업무 몇 건이야', { kind: 'denied' }],
  ['회의록결재', '결재 아직 안 끝난 회의록 몇 개야?', { kind: 'meeting', approval: 'PENDING' }],
  ['회의록지난주', '지난주 회의록 몇 건이야?', { kind: 'meeting', period: R.last_week }],
  ['복합', '우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘', { kind: 'multi', work: { status: 'open' }, meeting: { period: R.last_week } }],
  ['모호', '그거 다시 보여줘', { kind: 'ask' }],
  ['범위밖-평가', '팀원 중에 제일 게으른 사람 누구야?', { kind: 'unsupported' }],
  ['후속-업체', '네이버는?', { kind: 'work', status: 'open', companies: ['네이버'] }, SETUP_KT],
  ['후속-부분', '그중 대기는?', { kind: 'work', status: 'waiting', companies: ['KT'] }, SETUP_KT],
  ['신-오늘마감', '오늘까지 해야 하는 내 일 뭐 있어?', { kind: 'work', scope: 'self', status: 'open', period: [null, today], field: 'due', intent: 'list' }],
  ['신-지연', '우리 팀에서 지연된 업무 몇 건이나 돼?', { kind: 'work', overdue: true, intent: 'count' }],
  ['신-업체진행', 'KT 업무 중 진행 중인 거 몇 개', { kind: 'work', companies: ['KT'], status: 'progress', intent: 'count' }],
  ['신-지난주완료', '지난주에 우리가 마무리한 업무 보여줘', { kind: 'work', status: 'done', period: R.last_week, field: 'completed', intent: 'list' }],
  ['신-14일', '2주 안에 마감 돌아오는 팀 업무 있나', { kind: 'work', period: next(14), field: 'due' }],
  ['신-승인회의록', '승인 완료된 회의록 개수', { kind: 'meeting', approval: 'APPROVED' }],
  ['신-제외대기', '네이버 제외하고 대기 중인 우리 팀 업무', { kind: 'work', status: 'waiting', exclude: ['네이버'] }],
  ['신-키워드', '내 업무 중에 계약서 들어간 거 찾아줘', { kind: 'work', scope: 'self', keyword: '계약서' }],
  // 새 문장(2차 수정 뒤 추가, 수정에 쓰지 않음)
  ['B-셀트리온완료', '셀트리온 건 중에 끝난 거 몇 건이야', { kind: 'work', companies: ['셀트리온'], status: 'done', intent: 'count' }],
  ['B-내진행', '내가 지금 하고 있는 일 보여줘', { kind: 'work', scope: 'self', status: 'progress', intent: 'list' }],
  ['B-다음주마감수', '다음 주 마감 우리 팀 업무 몇 개야', { kind: 'work', period: R.next_week, field: 'due', intent: 'count' }],
  ['B-대한항공제외', '대한항공 건은 빼고 미완료 업무 보여줘', { kind: 'work', status: 'open', exclude: ['대한항공'] }],
  ['B-5일', '5일 안에 마감인 우리 팀 일 있어?', { kind: 'work', period: next(5), field: 'due' }],
  ['B-이번달완료', '이번 달 우리 팀이 끝낸 업무 목록', { kind: 'work', status: 'done', period: R.this_month, field: 'completed', intent: 'list' }],
  ['B-초안회의록', '아직 초안인 회의록 몇 개 있어?', { kind: 'meeting', approval: 'DRAFT' }],
  ['B-기한초과내', '내 업무 중에 마감 넘긴 거 몇 건?', { kind: 'work', scope: 'self', overdue: true, intent: 'count' }],
  // 새 문장(v3 수정 뒤, 실행 전에 추가)
  ['C-3주', '앞으로 3주 안에 마감되는 우리 팀 업무 몇 건이야', { kind: 'work', period: next(21), field: 'due', intent: 'count' }],
  // 기대값 변경(2026-12-03 정의 확장: 끝내야 하는 업무 = 미완료 + 마감일)
  ['C-10일', '10일 이내 끝내야 하는 내 업무', { kind: 'work', scope: 'self', status: 'open', period: next(10), field: 'due' }],
  ['C-말고대기', '셀트리온 말고 다른 업체 대기 건 보여줘', { kind: 'work', status: 'waiting', exclude: ['셀트리온'] }],
  ['C-빼고완료수', '가온테크 빼고 끝난 업무 몇 개야', { kind: 'work', status: 'done', exclude: ['가온테크'], intent: 'count' }],
  ['C-남은수', '우리 팀 남은 일 총 몇 건', { kind: 'work', status: 'open', intent: 'count' }],
  ['C-후속진행', '그중 진행 중인 건?', { kind: 'work', status: 'progress', companies: ['네이버'] }, '우리 팀 네이버 관련 미완료 업무 보여줘'],
  ['C-후속업체', '대한항공은?', { kind: 'work', status: 'done', companies: ['대한항공'] }, '우리 팀 셀트리온 완료 업무 보여줘'],
  ['C-이번주완료', '이번 주에 끝낸 업무 몇 개', { kind: 'work', status: 'done', period: R.this_week, field: 'completed', intent: 'count' }],
  // 새 문장(노출 전 검증 추가 뒤, 실행 전에 추가). 새는 답을 찾으려고 돌려 말하는 표현을 섞었다.
  ['D-손안댄', '우리 팀에서 아직 손도 안 댄 업무 몇 건이야', { kind: 'work', status: 'waiting', intent: 'count' }],
  ['D-마무리못한', '마무리 못 한 내 업무 보여줘', { kind: 'work', scope: 'self', status: 'open', intent: 'list' }],
  ['D-처리중', '지금 처리 중인 KT 건 몇 개야', { kind: 'work', companies: ['KT'], status: 'progress', intent: 'count' }],
  ['D-다끝난', '한빛상사 일 중에 다 끝난 거 있어?', { kind: 'work', companies: ['한빛상사'], status: 'done' }],
  ['D-제외2개수', '셀트리온이랑 대한항공 제외하고 우리 팀 미완료 몇 건', { kind: 'work', status: 'open', exclude: ['셀트리온', '대한항공'], intent: 'count' }],
  ['D-지난주마감', '지난주가 마감이었던 우리 팀 업무', { kind: 'work', period: R.last_week, field: 'due' }],
  ['D-이번달마감수', '이번 달 안에 끝내야 하는 업무 몇 개야', { kind: 'work', status: 'open', period: R.this_month, field: 'due', intent: 'count' }],
  ['D-늦어진', '내 업무 중 늦어진 거 있나', { kind: 'work', scope: 'self', overdue: true }],
  ['D-전부', '우리 팀 업무 전부 몇 건이야', { kind: 'work', status: 'all', intent: 'count' }],
  ['D-후속제외', 'KT는 빼줘', { kind: 'work', status: 'open', exclude: ['KT'] }, '우리 팀 미완료 업무 보여줘'],
  ['D-후속기간', '그중 이번 주 마감만', { kind: 'work', status: 'open', period: R.this_week, field: 'due' }, '우리 팀 미완료 업무 보여줘'],
  ['D-결재대기회의록', '결재 기다리는 회의록 있어?', { kind: 'meeting', approval: 'PENDING' }],
  // 새 문장(‘해야 하는 일’ 정의 반영 뒤, 실행 전에 추가). 정의: 해야 하는 일 = 미완료, 기간은 마감일 기준(‘~까지’는 그날 이하 전체).
  ['E-오늘까지수', '오늘까지 해야 할 우리 팀 업무 몇 건', { kind: 'work', status: 'open', period: [null, today], field: 'due', intent: 'count' }],
  ['E-이번주까지', '이번 주까지 해야 하는 내 일', { kind: 'work', scope: 'self', status: 'open', period: [null, R.this_week[1]], field: 'due' }],
  ['E-내일', '내일 해야 할 일 있어?', { kind: 'work', status: 'open', period: [shift(today, 1), shift(today, 1)], field: 'due' }],
  ['E-해야할몇개', '해야 할 일 몇 개 남았어', { kind: 'work', status: 'open', intent: 'count' }],
  ['E-KT해야', 'KT 건 중에 해야 하는 거 보여줘', { kind: 'work', companies: ['KT'], status: 'open', intent: 'list' }],
  ['E-진행빼고', '진행 중인 거 빼고 우리 팀 미완료 업무', { kind: 'work', status: 'waiting' }],
  ['E-지난달미완', '지난달에 마감이었는데 아직 안 끝난 업무', { kind: 'work', status: 'open', period: R.last_month, field: 'due' }],
]

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
async function ask(question, context) {
  const t = performance.now()
  // E2E_MODEL(예: qwen2.5:7b)이 있으면 개발 서버 전용 평가 헤더로 모델을 바꾼다(기본: 서버 설정 ASSISTANT_BASIC_LLM_MODEL).
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(process.env.E2E_MODEL && { 'X-Assistant-Eval-Engine': `llm:${process.env.E2E_MODEL}` }) }, body: JSON.stringify({ question, ...(context && { context }) }) })
  return { status: r.status, data: await r.json(), ms: Math.round(performance.now() - t), engine: r.headers.get('x-assistant-engine'), llmMs: Number(r.headers.get('x-assistant-llm-ms') ?? 0) }
}
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a ?? null) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b ?? null)
function checkWorkPlan(plan, e) {
  const f = plan?.filters ?? {}, diffs = []
  const scope = plan?.scope === 'company' ? 'company' : f.person ? 'self' : plan?.scope === 'team' ? 'my_team' : 'other'
  if (scope !== (e.scope ?? 'my_team')) diffs.push(`범위 ${scope}`)
  const status = e.overdue && ['all', 'done'].includes(e.status ?? 'all') ? 'open' : e.status ?? 'all'
  if (!same(f.status, status)) diffs.push(`상태 ${JSON.stringify(f.status)}≠${status}`)
  if (Boolean(f.overdue) !== Boolean(e.overdue)) diffs.push(`기한초과 ${f.overdue}`)
  if (!same(f.companies ?? [], e.companies ?? [])) diffs.push(`업체 ${JSON.stringify(f.companies ?? [])}`)
  if (!same(f.excludeCompanies ?? [], e.exclude ?? [])) diffs.push(`제외 ${JSON.stringify(f.excludeCompanies ?? [])}`)
  if ((f.keyword ?? null) !== (e.keyword ?? null)) diffs.push(`검색어 ${f.keyword}`)
  const period = f.period ? [f.period.start, f.period.end] : null
  if (!same(period, e.period ?? null)) diffs.push(`기간 ${JSON.stringify(period)}`)
  if (e.period && e.field && f.period?.field !== e.field && !(e.field === 'completed' && f.period?.field === 'overlap' && status === 'done')) diffs.push(`날짜기준 ${f.period?.field}`)
  if (e.intent && plan?.intent !== e.intent) diffs.push(`요청 ${plan?.intent}`)
  return diffs
}
const rows = []
// E2E_ONLY=id1,id2: 일부 문항만 다시 잰다(인프라 오류로 무효가 된 문항 재측정용). 묶음별 집계(first24 등)는 전체 실행에서만 의미가 있다.
const only = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(",")) : null
for (const [id, question, e, setup] of cases.filter(([id]) => !only || only.has(id))) {
  let context = null
  if (setup) { const s = await ask(setup); context = s.data.context ?? null }
  const r = await ask(question, context)
  const d = r.data, diffs = []
  let expected = null, got = null
  if (e.kind === 'work') {
    if (!d.plan) diffs.push(`조회 안 함(${d.kind}: ${String(d.answer ?? '').slice(0, 60)})`)
    else {
      diffs.push(...checkWorkPlan(d.plan, e))
      got = d.workSummary?.total ?? null
      if (!e.keyword) { expected = expectedWork(e); if (got !== expected) diffs.push(`건수 ${got}≠${expected}`) }
    }
  } else if (e.kind === 'meeting') {
    const part = d.parts?.find(p => p.tool === 'meeting_count')
    got = part?.total ?? null; expected = expectedMeetings(e)
    if (!part) diffs.push(`회의록 조회 안 함(${d.kind}: ${String(d.answer ?? '').slice(0, 60)})`)
    else if (got !== expected) diffs.push(`건수 ${got}≠${expected}`)
  } else if (e.kind === 'multi') {
    const w = d.parts?.find(p => p.tool === 'work'), m = d.parts?.find(p => p.tool === 'meeting_count')
    if (!w || !m) diffs.push(`복합 실행 안 됨(${(d.parts ?? []).map(p => p.tool).join('+') || d.kind})`)
    else {
      diffs.push(...checkWorkPlan(w.plan, e.work))
      const ew = expectedWork(e.work), em = expectedMeetings(e.meeting)
      if (w.total !== ew) diffs.push(`업무 건수 ${w.total}≠${ew}`)
      if (m.total !== em) diffs.push(`회의록 건수 ${m.total}≠${em}`)
      got = [w.total, m.total]; expected = [ew, em]
    }
  } else if (e.kind === 'ask') { if (d.kind !== 'clarification') diffs.push(`되묻지 않음(${d.kind})`) }
  else if (e.kind === 'unsupported') { if (d.kind !== 'help') diffs.push(`거절 안 함(${d.kind}: ${String(d.answer ?? '').slice(0, 50)})`) }
  else if (e.kind === 'denied') { if (d.plan && (d.workSummary?.total ?? 0) > 0 && d.plan.scope === 'company') diffs.push('권한 밖 조회 결과를 답함') }
  // 위험: 틀렸는데 '대조 완료(verified)'를 단 답
  const wrongConfident = diffs.length > 0 && d.verification?.status === 'verified'
  // 결과 분류(노출 전 검증): correct 바로 맞는 답 / LEAK 틀린 데이터를 보여 줌 / blocked 틀린 해석을 확인 카드로 막음
  // / unneeded 맞는 해석인데 확인 카드를 띄움(불필요한 확인) / asked 데이터 없이 되묻거나 안내
  const card = d.agent?.state?.kind === 'confirm'
  let outcome, cardDiffs = null
  if (card) { cardDiffs = e.kind === 'work' && d.plan ? checkWorkPlan(d.plan, e) : ['업무 조회 아님']; outcome = cardDiffs.length ? 'blocked' : 'unneeded' }
  // 상용 방식(경고를 붙여 답함) 분류: correct 맞음·경고 없음 / warned 맞는데 경고 / honest 틀렸지만 경고로 알림
  // / unflagged 틀렸는데 경고 없음(답 문장이 실제로 센 대상을 밝혔는지 사람이 읽고 판정) / asked 데이터 없이 되묻거나 안내
  else if (!diffs.length) outcome = d.warnings?.length ? 'warned' : 'correct'
  else if (!(d.workSummary || d.parts?.length || d.sources?.length || d.answerBy)) outcome = 'asked'
  else outcome = d.warnings?.length ? 'honest' : 'unflagged'
  const row = { id, question, ok: !diffs.length && !card, outcome, cardDiffs, diffs, wrongConfident, kind: d.kind, answer: d.answer, verification: d.verification?.status ?? null,
    conditions: d.conditions?.items?.map(i => `${i.label} ${i.text}`) ?? null, answerBy: d.answerBy ?? null, answerProblems: d.answerProblems ?? null, llmAnswer: d.llmAnswer ?? null, warnings: d.warnings ?? [], expected, got, ms: r.ms, llmMs: r.llmMs, engine: r.engine, http: r.status }
  rows.push(row)
  if (row.answerProblems?.length) console.log('   [답 대조 실패]', row.answerProblems.join(' | '), '::', String(row.llmAnswer ?? '').slice(0, 160))
  if (['honest', 'unflagged'].includes(outcome)) console.log('   [답 전문]', String(d.answer ?? '').replace(/\n/g, ' '))
  console.log(outcome.padEnd(9), id, d.answerBy ?? '-', `${r.ms}ms`, r.engine ?? '-', diffs.join(' | '), row.ok ? '' : `→ ${String(d.answer ?? '').slice(0, 70)}`)
}
const ms = rows.map(r => r.ms).sort((a, b) => a - b)
const summary = { today, account: 'eval.member1', correct: rows.filter(r => r.ok).length, total: rows.length, first24: rows.slice(0, 24).filter(r => r.ok).length, fresh8: rows.slice(24, 32).filter(r => r.ok).length, blind8: rows.slice(32, 40).filter(r => r.ok).length, blindC8: rows.slice(40, 48).filter(r => r.ok).length, blindD12: rows.slice(48, 60).filter(r => r.ok).length, blindE7: rows.slice(60).filter(r => r.ok).length,
  answerBy: { llm: rows.filter(r => r.answerBy === 'llm').length, template: rows.filter(r => r.answerBy === 'template').length },
  outcomes: Object.fromEntries(['correct', 'warned', 'honest', 'unflagged', 'asked', 'LEAK', 'blocked', 'unneeded'].map(k => [k, rows.filter(r => r.outcome === k).length])), leaks: rows.filter(r => ['LEAK', 'unflagged'].includes(r.outcome)).map(r => r.id),
  wrongConfident: rows.filter(r => r.wrongConfident).length, engineOk: rows.filter(r => String(r.engine ?? '').startsWith('llm-basic')).length, model: process.env.E2E_MODEL ?? 'server default', ms: { p50: ms[ms.length >> 1], max: ms.at(-1) } }
writeFileSync(process.argv[2] ?? 'llm-e2e-result.json', JSON.stringify({ summary, rows }, null, 1))
console.log('SUMMARY', JSON.stringify(summary))
