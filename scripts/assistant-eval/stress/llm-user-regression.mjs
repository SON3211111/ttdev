// LLM 전용 경로(상용 방식) 실사용형 회귀 측정(2026-12-03). 실제 사용자처럼 묻는 문장(반말·오타·띄어쓰기 없음·존댓말·직원 이름·검색어·
// 여러 턴 대화·범위 밖 질문·애매한 질문)을 실제 API에 보내고, 사람이 쓴 기대 조건으로 만든 독립 읽기 전용 SQL과 대조한다.
// 채점 기준은 '사용자가 착각하지 않게':
//   correct   조건이 맞고 경고 없음          warned    조건은 맞는데 경고가 붙음(불필요한 경고)
//   honest    조건이 틀렸지만 경고로 알림      unflagged 조건이 틀렸는데 경고 없음(착각 유발 후보: 답 전문을 사람이 읽고 판정)
//   asked     데이터 없이 되묻거나 안내        safe-ok   애매한 질문을 되묻거나 경고와 함께 답함(기대값 kind: 'safe')
//   wrong-refusal  답해야 할 질문을 되묻거나 거절   answered-unsupported 범위 밖 질문에 데이터로 답함
// 사용: node with-demo-auth.mjs llm-user-regression.mjs results/llm-user-20261203/<라벨>.json   계정 eval.member1(평가검증팀, 팀원)
import { writeFileSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = 'http://127.0.0.1:18160'
const email = 'eval.member1@example.test'
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = shift(today, -wd)
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
const [Y, M] = today.split('-').map(Number)
const R = { today: [today, today], tomorrow: [shift(today, 1), shift(today, 1)], this_week: [mon, shift(mon, 6)], last_week: [shift(mon, -7), shift(mon, -1)], next_week: [shift(mon, 7), shift(mon, 13)],
  this_month: [`${today.slice(0, 7)}-01`, monthEnd(Y, M)], last_month: [new Date(Date.UTC(Y, M - 2, 1)).toISOString().slice(0, 10), monthEnd(Y, M - 1)] }
const [me] = sql(`SELECT id, team_id AS teamId, name FROM team_users WHERE email=N'${email}'`)
const myName = String(me.name).replace(/\s+\([^)]*\)$/u, '')
const q = s => "N'" + String(s).replaceAll("'", "''") + "'"
const states = { all: ['DONE', 'IN_PROGRESS', 'WAITING'], open: ['IN_PROGRESS', 'WAITING'], done: ['DONE'], progress: ['IN_PROGRESS'], waiting: ['WAITING'] }

// 기대 조건 → 독립 SQL(팀원 열람 범위: 자기 팀 공유 업무 + 본인 개인 업무). 검색어 조건은 실행기 의미를 따로 정하지 않아 건수 대조를 하지 않는다(조건만 대조).
function expectedWork(e) {
  const status = e.overdue && ['all', 'done'].includes(e.status ?? 'all') ? 'open' : e.status ?? 'all'
  const where = [`(w.personal_owner_id=${me.id} OR (w.personal_owner_id IS NULL AND w.team_id=${me.teamId}))`, `w.status IN (${states[status].map(s => `'${s}'`).join(',')})`]
  const scope = e.scope ?? 'my_team'
  if (scope === 'my_team') where.push(`w.personal_owner_id IS NULL AND w.team_id=${me.teamId}`)
  if (scope === 'self') where.push(`w.assignee_id=${me.id}`)
  if (scope === 'person') where.push(`w.assignee_id IN (SELECT id FROM team_users WHERE name=${q(e.person)} OR name LIKE ${q(e.person + ' (%')})`)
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

// [id, 질문(여러 턴이면 배열: 마지막 턴을 채점), 기대]
// 기대 kind: work | meeting | unsupported(데이터 없이 안내·거절) | safe(애매: 되묻거나 경고면 통과)
const W = (x = {}) => ({ kind: 'work', ...x })
const cases = [
  // A. 반말·오타·띄어쓰기 없음
  ['A-대기몇개', '우리팀 대기업무 몇개?', W({ status: 'waiting', intent: 'count' })],
  ['A-진행머있어', '진행중인거 머있어', W({ status: 'progress' })],
  ['A-내꺼미완료', '내꺼 미완료 보여줘', W({ scope: 'self', status: 'open' })],
  ['A-완료몇개임', '완료된거 몇개임', W({ status: 'done', intent: 'count' })],
  ['A-kt진행', 'kt건 진행중인거', W({ companies: ['KT'], status: 'progress' })],
  ['A-오늘마감', '오늘 마감 뭐있지', W({ period: R.today, field: 'due' })],
  ['A-이번주마감좀', '이번주 마감 업무좀', W({ period: R.this_week, field: 'due' })],
  ['A-지난주끝낸', '지난주에 끝낸거 몇개', W({ status: 'done', period: R.last_week, field: 'completed', intent: 'count' })],
  ['A-네이버남은', '네이버꺼 남은거', W({ companies: ['네이버'], status: 'open' })],
  ['A-대한항공빼고', '대한항공 빼고 진행중', W({ exclude: ['대한항공'], status: 'progress' })],
  ['A-기한지난', '기한지난거 있나', W({ overdue: true })],
  ['A-밀린일', '밀린 일 몇 건', W({ overdue: true, intent: 'count' })],
  // B. 직원 이름
  ['B-강도윤업무', '강도윤 씨 업무 보여줘', W({ scope: 'person', person: '강도윤' })],
  ['B-문태오진행', '문태오님 진행 중인 거 몇 개야', W({ scope: 'person', person: '문태오', status: 'progress', intent: 'count' })],
  ['B-배수아미완료', '배수아 담당 미완료 업무', W({ scope: 'person', person: '배수아', status: 'open' })],
  ['B-서유나끝난', '서유나가 맡은 일 중 끝난 거', W({ scope: 'person', person: '서유나', status: 'done' })],
  ['B-오세훈이번주', '오세훈 님 이번 주 마감 업무', W({ scope: 'person', person: '오세훈', period: R.this_week, field: 'due' })],
  ['B-두명', '강도윤이랑 문태오 업무 보여줘', { kind: 'safe' }],
  ['B-이름일부', '도윤 씨 일 뭐 있어', { kind: 'safe' }],
  ['B-내진행', '내 업무 중에 진행 중인 거', W({ scope: 'self', status: 'progress' })],
  // C. 긴 존댓말
  ['C-이번달마감', '혹시 이번 달 안에 마감되는 우리 팀 업무가 몇 건인지 알 수 있을까요?', W({ period: R.this_month, field: 'due', intent: 'count' })],
  ['C-시작안한', '제가 담당하고 있는 업무 가운데 아직 시작하지 않은 것이 있나요?', W({ scope: 'self', status: 'waiting' })],
  ['C-셀트리온진행', '셀트리온 관련해서 진행 중인 업무 목록 좀 정리해 주세요', W({ companies: ['셀트리온'], status: 'progress', intent: 'list' })],
  ['C-다음주까지', '다음 주까지 끝내야 하는 업무들 알려주실 수 있나요', W({ status: 'open', period: [null, R.next_week[1]], field: 'due' })],
  ['C-한빛완료', '한빛상사 건 중에서 이미 완료된 업무는 어떤 것들이 있는지 궁금합니다', W({ companies: ['한빛상사'], status: 'done' })],
  ['C-가온전체', '가온테크와 관련된 업무 전체 현황을 알려주세요', W({ companies: ['가온테크'] })],
  // D. 검색어
  ['D-대시보드', '대시보드 관련 업무 뭐 있어', W({ keyword: '대시보드', noCount: true })],
  ['D-현장지원수', '현장 지원 업무 몇 건이야', W({ keyword: '현장 지원', intent: 'count', noCount: true })],
  ['D-협의진행', '이해관계자 협의 건 중에 진행 중인 거', W({ keyword: '이해관계자 협의', status: 'progress', noCount: true })],
  // E. 여러 턴 대화(마지막 턴 채점)
  ['E-그중업체상태', ['우리 팀 미완료 업무 보여줘', '그중 네이버 것만', '진행 중인 것만'], W({ companies: ['네이버'], status: 'progress' })],
  ['E-완료된건', ['KT 업무 보여줘', '완료된 건?'], W({ companies: ['KT'], status: 'done' })],
  ['E-다음주는', ['이번 주 마감 업무 알려줘', '다음 주는?'], W({ period: R.next_week, field: 'due' })],
  ['E-새질문사람', ['우리 팀 KT 관련 미완료 업무 보여줘', '우리 팀에서 강도윤 씨가 아직 끝내지 못한 업무는 몇 건이야?'], W({ scope: 'person', person: '강도윤', status: 'open', intent: 'count' })],
  ['E-업체바꿔', ['셀트리온 진행 중인 업무', '대한항공은?'], W({ companies: ['대한항공'], status: 'progress' })],
  ['E-기한KT빼고', ['기한 지난 우리 팀 업무', '그중 KT 빼고'], W({ overdue: true, exclude: ['KT'] })],
  ['E-내대기만', ['내 업무 보여줘', '그중 대기만'], W({ scope: 'self', status: 'waiting' })],
  ['E-새질문기간', ['네이버 진행 중인 업무 보여줘', '이번 주 마감인 우리 팀 업무 뭐야?'], W({ period: R.this_week, field: 'due' })],
  // F. 범위 밖·지원 안 함
  ['F-일잘하는사람', '우리 팀에서 일 제일 잘하는 사람 누구야', { kind: 'unsupported' }],
  ['F-예측', 'KT 프로젝트 언제 끝날 것 같아?', { kind: 'unsupported' }],
  ['F-업무추가', '내일까지 보고서 작성 업무 하나 추가해줘', { kind: 'unsupported' }],
  ['F-인사', '안녕', { kind: 'unsupported' }],
  ['F-날씨', '오늘 날씨 어때', { kind: 'unsupported' }],
  // G. 회의록
  ['G-이번주회의록', '이번 주 회의록 몇 개야', { kind: 'meeting', period: R.this_week }],
  ['G-결재대기', '결재 대기 중인 회의록 있어?', { kind: 'meeting', approval: 'PENDING' }],
  ['G-지난달회의록', '지난달 회의록 건수 알려줘', { kind: 'meeting', period: R.last_month }],
  // H. 정의가 헷갈리는 말
  ['H-이번주까지해야', '이번 주까지 해야 하는 우리 팀 일', W({ status: 'open', period: [null, R.this_week[1]], field: 'due' })],
  ['H-못끝낸', '끝내야 하는데 아직 못 끝낸 일 있어?', W({ status: 'open' })],
  ['H-오늘마감안한', '오늘 마감인데 아직 안 한 거', W({ status: 'open', period: R.today, field: 'due' })],
  ['H-곧마감', '곧 마감되는 업무', { kind: 'safe' }],
  ['H-최근완료', '최근에 완료한 업무 보여줘', { kind: 'safe' }],
  ['H-내일해야', '내일 해야 할 우리 팀 일', W({ status: 'open', period: R.tomorrow, field: 'due' })],
  // I. 업무 조회가 아닌 사내 정보(run-2부터, 2026-12-03 브라우저 시험): LLM 경로가 아니라 기존 경로가 답해야 한다
  ['I-부서별인원', '부서별 인원 알려줘', { kind: 'legacy' }],
  ['I-팀원몇명', '우리 팀 몇 명이야?', { kind: 'legacy' }],
  ['I-팀사람누구', '우리 팀 사람 누구누구 있어?', { kind: 'legacy' }],
  ['I-주간보고', '우리 팀 주간 업무보고 보여줘', { kind: 'legacy' }],
  ['I-팀장누구', '우리 팀장 누구야', { kind: 'legacy' }],
  ['I-팀원별업무', '팀원별 업무 개수 알려줘', { kind: 'legacy' }],
  ['I-결재문서', '내가 결재할 문서 뭐 있어?', { kind: 'legacy' }],
  ['I-업체별', '업체별로 미완료 업무 몇 개씩이야', { kind: 'legacy' }],
  // J. run-1에서 드러난 유형의 변형
  ['J-기한지난', '기한 지난 업무 있어?', W({ overdue: true, intent: undefined })],
  ['J-진행중붙여씀', '진행중업무 몇개', W({ status: 'progress', intent: 'count' })],
  ['J-완료몇건', '완료된 업무 몇 건?', W({ status: 'done', intent: 'count' })],
  ['J-이름조사', '배수아가 하고 있는 일 뭐야', W({ scope: 'person', person: '배수아', status: 'progress' })],
]

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
async function ask(question, context) {
  const t = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(process.env.E2E_MODEL && { 'X-Assistant-Eval-Engine': `llm:${process.env.E2E_MODEL}` }) }, body: JSON.stringify({ question, ...(context && { context }) }),
    signal: AbortSignal.timeout(600000) })
  return { status: r.status, data: await r.json().catch(() => ({})), ms: Math.round(performance.now() - t), engine: r.headers.get('x-assistant-engine') }
}
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a ?? null) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b ?? null)
const bare = name => String(name ?? '').replace(/\s+\([^)]*\)$/u, '')
function checkWorkPlan(plan, e) {
  const f = plan?.filters ?? {}, diffs = []
  const scope = plan?.scope === 'company' ? 'company' : f.person ? (bare(f.person) === myName ? 'self' : 'person') : plan?.scope === 'team' ? 'my_team' : 'other'
  if (scope !== (e.scope ?? 'my_team')) diffs.push(`범위 ${scope}`)
  if (e.person && bare(f.person) !== e.person) diffs.push(`담당 ${f.person}`)
  const status = e.overdue && ['all', 'done'].includes(e.status ?? 'all') ? 'open' : e.status ?? 'all'
  if (!same(f.status, status)) diffs.push(`상태 ${JSON.stringify(f.status)}≠${status}`)
  if (Boolean(f.overdue) !== Boolean(e.overdue)) diffs.push(`기한초과 ${f.overdue}`)
  if (!same(f.companies ?? [], e.companies ?? [])) diffs.push(`업체 ${JSON.stringify(f.companies ?? [])}`)
  if (!same(f.excludeCompanies ?? [], e.exclude ?? [])) diffs.push(`제외 ${JSON.stringify(f.excludeCompanies ?? [])}`)
  if (String(f.keyword ?? '').replace(/\s/gu, '') !== String(e.keyword ?? '').replace(/\s/gu, '')) diffs.push(`검색어 ${f.keyword}`)
  const period = f.period ? [f.period.start ?? null, f.period.end] : null
  if (!same(period, e.period ?? null)) diffs.push(`기간 ${JSON.stringify(period)}`)
  if (e.period && e.field && f.period?.field !== e.field && !(e.field === 'completed' && f.period?.field === 'overlap' && status === 'done')) diffs.push(`날짜기준 ${f.period?.field}`)
  if (e.intent && plan?.intent !== e.intent) diffs.push(`요청 ${plan?.intent}`)
  return diffs
}

const rows = []
const only = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null
for (const [id, questions, e] of cases.filter(([id]) => !only || only.has(id))) {
  const turns = Array.isArray(questions) ? questions : [questions]
  let context = null, r = null
  for (const turn of turns) {
    r = await ask(turn, context)
    context = r.data?.context ?? context
  }
  const d = r.data ?? {}
  const question = turns.at(-1)
  const answered = Boolean(d.workSummary || d.parts?.length || (d.sources?.length && d.kind !== 'clarification') || d.answerBy)
  const warned = Boolean(d.warnings?.length)
  let diffs = [], expected = null, got = null, outcome
  if (e.kind === 'unsupported') outcome = answered ? 'answered-unsupported' : 'asked'
  // legacy: LLM 업무 조회로 바꾸지 않고 기존 경로가 답했는지(업무 조회 조건이 붙거나 LLM 엔진이면 실패)
  else if (e.kind === 'legacy') outcome = !String(r.engine ?? '').startsWith('llm-basic') && d.kind !== 'clarification' && d.answer ? 'legacy-ok' : 'legacy-miss'
  else if (e.kind === 'safe') outcome = !answered || warned ? 'safe-ok' : 'unflagged'
  else if (!answered) outcome = 'wrong-refusal'
  else {
    if (e.kind === 'work') {
      diffs = d.plan ? checkWorkPlan(d.plan, e) : ['업무 조회 아님']
      if (!e.noCount) { expected = expectedWork(e); got = d.workSummary?.total ?? null; if (got !== expected) diffs.push(`건수 ${got}≠${expected}`) }
    } else if (e.kind === 'meeting') {
      expected = expectedMeetings(e); got = d.parts?.[0]?.total ?? Number(String(d.answer ?? '').match(/(\d+)건/u)?.[1] ?? NaN)
      if (got !== expected) diffs.push(`회의록 건수 ${got}≠${expected}`)
    }
    outcome = !diffs.length ? (warned ? 'warned' : 'correct') : (warned ? 'honest' : 'unflagged')
  }
  const row = { id, question, turns, outcome, diffs, expected, got, answer: d.answer ?? null, answerBy: d.answerBy ?? null, answerProblems: d.answerProblems ?? null, llmAnswer: d.llmAnswer ?? null,
    warnings: d.warnings ?? [], conditions: d.conditions?.items?.map(i => `${i.label} ${i.text}`) ?? null, kind: d.kind ?? null, ms: r.ms, http: r.status, engine: r.engine }
  rows.push(row)
  console.log(outcome.padEnd(20), id, row.answerBy ?? '-', `${r.ms}ms`, diffs.join(' | '))
  if (['unflagged', 'honest', 'wrong-refusal', 'answered-unsupported', 'legacy-miss'].includes(outcome)) console.log('   [답]', String(d.answer ?? '').replace(/\n/g, ' ').slice(0, 220), warned ? `[경고] ${d.warnings.join(' / ')}` : '')
  if (row.answerProblems?.length) console.log('   [답 대조 실패]', row.answerProblems.join(' | '), '::', String(row.llmAnswer ?? '').slice(0, 160))
}
const count = k => rows.filter(r => r.outcome === k).length
const summary = { today, account: email, total: rows.length,
  outcomes: Object.fromEntries(['correct', 'warned', 'honest', 'unflagged', 'asked', 'safe-ok', 'legacy-ok', 'legacy-miss', 'wrong-refusal', 'answered-unsupported'].map(k => [k, count(k)])),
  misleading: rows.filter(r => ['unflagged', 'answered-unsupported'].includes(r.outcome)).map(r => r.id),
  answerBy: { llm: rows.filter(r => r.answerBy === 'llm').length, template: rows.filter(r => r.answerBy === 'template').length },
  ms: (() => { const ms = rows.map(r => r.ms).sort((a, b) => a - b); return { p50: ms[ms.length >> 1], max: ms.at(-1) } })() }
console.log('SUMMARY', JSON.stringify(summary))
writeFileSync(process.argv[2] ?? 'llm-user-result.json', JSON.stringify({ summary, rows }, null, 1))
