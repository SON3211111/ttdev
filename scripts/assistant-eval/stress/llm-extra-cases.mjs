// LLM 경로 비교용 추가 문항(2026-12-02): 업무+회의 복합(H01 유형)과 생략형 후속. 규칙 경로·LLM 경로를 같은 기준으로 판정한다.
// 사용: node with-demo-auth.mjs llm-extra-cases.mjs <결과.json>  (LLM 경로: NODE_OPTIONS=--import=./engine-preload.mjs STRESS_ENGINE=llm:<모델>)
// 기대값은 독립 SQL. 복합은 두 수치가 모두 답에 있어야 정답, 생략형 후속은 이어받은 업체·상태의 집합과 같아야 정답.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'
const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/llm-extra.json'] = process.argv.slice(2)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const monday = shift(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7)), lastMon = shift(monday, -7), lastSun = shift(monday, -1)
const teamOf = email => sql(`SELECT team_id AS t FROM team_users WHERE email=N'${email}'`)[0].t
const openCount = t => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t} AND w.status<>'DONE'`)[0].n
const meetings = (t, extra = '') => sql(`SELECT COUNT(*) AS n FROM team_meetings m WHERE m.team_id=${t} AND m.meeting_date BETWEEN '${lastMon}' AND '${lastSun}' ${extra}`)[0].n
const company = (t, name, status) => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t} AND REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name}' AND ${status}`)[0].n
const T5 = teamOf('team5.member1@example.test'), T8 = teamOf('eval.member1@example.test')
const cases = [
  { id: 'H01', account: 'team5.member1', turns: ['우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘'], numbers: [openCount(T5), meetings(T5)] },
  { id: 'H02', account: 'eval.member1', turns: ['우리 팀 미완료 업무 몇 건이고 지난주 승인된 회의록은 몇 건이야?'], numbers: [openCount(T8), meetings(T8, "AND m.approval_status='APPROVED'")] },
  { id: 'E01', account: 'eval.member1', turns: ['우리 팀 KT 미완료 업무 알려줘', '네이버는?'], total: company(T8, '네이버', "w.status<>'DONE'") },
  { id: 'E02', account: 'eval.member1', turns: ['우리 팀 대한항공 대기 업무 보여줘', '셀트리온은?'], total: company(T8, '셀트리온', "w.status='WAITING'") },
  { id: 'E03', account: 'team5.member1', turns: ['우리 팀 SK텔레콤 진행 중 업무 알려줘', '현대오토에버는?'], total: company(T5, '현대오토에버', "w.status='IN_PROGRESS'") },
]
const cookies = {}
const login = async account => cookies[account] ??= (await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${account}@example.test`, password: process.env.STRESS_PASSWORD }) })).headers.get('set-cookie').split(';')[0]
const results = []
for (const c of cases) {
  let state = { context: null, references: [], lastResult: null }, d = null
  for (const q of c.turns) {
    d = await (await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: await login(c.account), Origin: 'http://localhost:15174' },
      body: JSON.stringify({ question: q, references: state.references, ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }) }) })).json().catch(() => ({}))
    const routes = d.workSummary?.referenceRoutes ?? (d.sources ?? []).slice(0, 5).map(x => x.route)
    state = { context: d.context ?? state.context, references: routes.length || d.workSummary ? routes : state.references,
      lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null }
  }
  const answer = String(d.answer ?? '')
  const fails = []
  if (c.numbers) for (const n of c.numbers) if (!new RegExp(`(?<!\d)${n}(?!\d)`, 'u').test(answer)) fails.push(`답에 ${n} 없음`)
  if (c.total != null && d.workSummary?.total !== c.total) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${c.total}`)
  const confident = ['verified', 'repaired'].includes(d.verification?.status)
  results.push({ id: c.id, q: c.turns.at(-1), pass: !fails.length, fails, wrongConfident: confident && fails.length > 0, verification: d.verification?.status ?? null, answer: answer.slice(0, 200) })
}
const summary = { base, passed: `${results.filter(x => x.pass).length}/${results.length}`, wrongConfident: results.filter(x => x.wrongConfident).length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} ${x.q}${x.pass ? '' : ' → ' + x.fails.join('; ')} | ${x.answer.split('\n')[0].slice(0, 100)}`)
console.log(JSON.stringify(summary))
