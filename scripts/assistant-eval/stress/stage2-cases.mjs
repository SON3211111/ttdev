// 로드맵 2단계 마무리(2026-12-02): 실패 분석의 ‘규칙·업무 정의 보완’ 유형을 직접 작성한 같은 구조의 문장으로 평가한다(holdout 문장 미사용).
// 유형: 불필요한 확인(명확한 요청을 되묻지 않음) · 업체·범위(업체 필드·기간·기한) · 형식(우선순위 정렬, 문맥 없는 지시어는 확인 질문, 담당자별 건수).
// 사용: node with-demo-auth.mjs stage2-cases.mjs <결과.json>   (계정 team5.member1)
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/stage2-cases.json'] = process.argv.slice(2)
const email = 'team5.member1@example.test'
const T = sql(`SELECT team_id AS t FROM team_users WHERE email=N'${email}'`)[0].t
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const monday = shift(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7))
const team = `w.personal_owner_id IS NULL AND w.team_id=${T}`
const company = name => `REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name}'`
const count = where => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team} AND ${where}`)[0].n
const perPerson = where => sql(`SELECT u.name, COUNT(*) AS n FROM team_work w JOIN team_users u ON u.id=w.assignee_id WHERE ${team} AND ${where} GROUP BY u.name ORDER BY COUNT(*) DESC`)
const OPEN = "w.status<>'DONE'", OVERDUE = `w.status<>'DONE' AND w.due_date<'${today}'`
// expect: total(독립 SQL 건수) · noAsk(확인 질문 없이 답) · ask(확인 질문이어야 함) · companies(업체 필드 조건) · sortedByDue · people(답에 담당자별 건수)
const cases = [
  { id: 'C01', type: '불필요한 확인', turns: ['우리 팀 일 중에 포스코DX랑 현대오토에버 건만 보여줘'], expect: { noAsk: true, total: count(`(${company('포스코DX')} OR ${company('현대오토에버')})`), companies: ['포스코DX', '현대오토에버'] } },
  { id: 'C02', type: '불필요한 확인', turns: ['우리 팀 업무 중에 기능 검증 관련된 거 찾아줘'], expect: { noAsk: true, total: count("CHARINDEX(N'기능 검증', w.title)>0") } },
  { id: 'C03', type: '불필요한 확인', turns: ['우리 팀 업무에서 KT 뺀 나머지 몇 건이야?'], expect: { noAsk: true, total: count(`NOT ${company('KT')}`) } },
  { id: 'C04', type: '불필요한 확인', turns: ['우리 팀 진행 중 업무 몇 개야?', '그럼 그중 기한 지난 건?'], expect: { noAsk: true, total: count(`w.status='IN_PROGRESS' AND w.due_date<'${today}'`) } },
  { id: 'C05', type: '업체·범위', turns: ['KT 건 중에 이번 주 마감인 거'], expect: { noAsk: true, total: count(`${company('KT')} AND w.due_date BETWEEN '${monday}' AND '${shift(monday, 6)}'`), companies: ['KT'] } },
  { id: 'C06', type: '업체·범위', turns: ['포스코DX 쪽 기한 지난 거 있어?'], expect: { noAsk: true, total: count(`${company('포스코DX')} AND ${OVERDUE}`), companies: ['포스코DX'] } },
  { id: 'C07', type: '형식', turns: ['마감 급한 업무부터 순서대로 보여줘'], expect: { noAsk: true, total: count(OPEN), sortedByDue: true } },
  { id: 'C08', type: '형식', turns: ['그거 다시 보여줘'], expect: { ask: true } },
  { id: 'C09', type: '형식', turns: ['담당자별로 미완료 업무 몇 개씩인지 알려줘'], expect: { noAsk: true, people: perPerson(OPEN) } },
]

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
const results = []
for (const c of cases) {
  let state = { context: null, references: [], lastResult: null }, d = null
  for (const q of c.turns) {
    d = await (await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' },
      body: JSON.stringify({ question: q, references: state.references, ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }) }) })).json().catch(() => ({}))
    const routes = d.workSummary?.referenceRoutes ?? (d.sources ?? []).slice(0, 5).map(x => x.route)
    state = { context: d.context ?? state.context, references: routes.length || d.workSummary ? routes : state.references,
      lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null }
  }
  const e = c.expect, fails = []
  const asked = d.kind === 'clarification' || Boolean(d.clarification) || Boolean(d.agent?.state && !d.workSummary)
  const answer = String(d.answer ?? '')
  if (e.noAsk && asked) fails.push('되물음')
  if (e.ask && !asked) fails.push('확인 질문이 아님')
  if (e.total != null && !asked && d.workSummary?.total !== e.total && !(d.workSummary == null && new RegExp(`(?<!\\d)${e.total}건`, 'u').test(answer))) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${e.total}`)
  if (e.companies) { const got = [...(d.plan?.filters?.companies ?? [])].sort(); if (JSON.stringify(got) !== JSON.stringify([...e.companies].sort())) fails.push(`업체 필드 ${JSON.stringify(got)} ≠ ${JSON.stringify(e.companies)}`) }
  if (e.sortedByDue) { const dates = (d.sources ?? []).map(x => x.date).filter(Boolean); if (!dates.length || dates.some((v, i) => i && v < dates[i - 1])) fails.push('마감 순 정렬 아님') }
  if (e.people) for (const p of e.people.slice(0, 3)) if (!answer.includes(p.name.replace(/\s*\(.*\)$/u, '')) || !answer.includes(`${p.n}건`)) fails.push(`담당자별 ${p.name.replace(/\s*\(.*\)$/u, '')} ${p.n}건 없음`)
  const confident = ['verified', 'repaired'].includes(d.verification?.status)
  results.push({ id: c.id, type: c.type, q: c.turns.at(-1), pass: !fails.length, fails, wrongConfident: confident && fails.length > 0, kind: d.kind ?? null, verification: d.verification?.status ?? null, answer: answer.slice(0, 160) })
}
const summary = { base, passed: `${results.filter(x => x.pass).length}/${results.length}`, wrongConfident: results.filter(x => x.wrongConfident).length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} [${x.type}] ${x.q}${x.pass ? '' : ' → ' + x.fails.join('; ')} | ${x.answer.split('\n')[0].slice(0, 90)}`)
console.log(JSON.stringify(summary))
