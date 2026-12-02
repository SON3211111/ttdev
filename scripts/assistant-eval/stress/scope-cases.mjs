// P0-FOLLOWUP-SCOPE-01 재검증(2026-12-02): 담당자 지시어 후속의 범위 재설정·조건 제거 경계·제거와 새 조건의 같은 턴 적용.
// 준비 대화와 질문·기대 조건은 results/scope-removal-extra-20261202.json과 같다. 기대 ID는 평가자가 정한 조건의 독립 SQL로 매번 다시 계산한다.
// 사용: node with-demo-auth.mjs scope-cases.mjs <결과.json>
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'
import { CO1, T, accountLabel, companySql, email, noTeam } from './account.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/scope-20261202/scope-cases.json'] = process.argv.slice(2)
if (noTeam) { console.log(JSON.stringify({ account: accountLabel, skipped: '소속 팀이 없어 ‘우리 팀’ 담당자 범위 평가를 적용할 수 없음' })); process.exit(0) }
// 준비 대화 날짜: 기본 계정은 기존 10/8~10/9. 다른 계정은 그 팀에서 이틀 동안 CO1 미완료 업무가 정확히 1건인 가장 이른 날짜를 독립 SQL로 고른다.
const KT = companySql(CO1)
// 기준 팀·KT면 기존 10/8~10/9를 쓰고, 그 기간에 준비 조건(미완료 1건)이 성립하지 않는 팀이면 날짜를 찾는다.
const defaultWindowFits = CO1 === 'KT' && sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status<>'DONE' AND ${KT} AND w.due_date BETWEEN '2026-10-08' AND '2026-10-09'`)[0].n === 1
const [D1, D2] = defaultWindowFits ? ['2026-10-08', '2026-10-09'] : (() => {
  const row = sql(`SELECT TOP 1 CONVERT(char(10),d.day,23) AS a, CONVERT(char(10),DATEADD(day,1,d.day),23) AS b FROM (SELECT DISTINCT w.due_date AS day FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status<>'DONE' AND ${KT}) d
    WHERE (SELECT COUNT(*) FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status<>'DONE' AND ${KT} AND w.due_date BETWEEN d.day AND DATEADD(day,1,d.day))=1
      AND d.day < '2026-11-01' ORDER BY d.day`)[0]
  if (!row) { console.error('준비 대화 날짜를 찾을 수 없습니다'); process.exit(2) }
  return [row.a, row.b]
})()
const ko = day => `${+day.slice(5, 7)}월 ${+day.slice(8, 10)}일`
const setup = [`우리 팀 2026년 ${ko(D1)}부터 ${D1.slice(5, 7) === D2.slice(5, 7) ? `${+D2.slice(8, 10)}일` : ko(D2)}까지 미완료 업무 목록을 알려줘.`, `그중 ${CO1} 업무만 보여줘.`, '그 업무 담당자 알려줘.']
// 준비 대화의 담당자: D1~D2 마감 CO1 미완료 업무(1건)의 담당자
const anchor = sql(`SELECT w.assignee_id AS a FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status<>'DONE'
  AND w.due_date BETWEEN '${D1}' AND '${D2}' AND ${KT}`)
if (anchor.length !== 1) { console.error('준비 대화의 담당자를 하나로 정할 수 없습니다', anchor.length); process.exit(2) }
const A = anchor[0].a
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const OPEN = "w.status<>'DONE'"
const oct = `w.due_date BETWEEN '${D1}' AND '${D2}'`, nov = "w.due_date BETWEEN '2026-11-01' AND '2026-11-30'"
const cases = [
  { id: 'R01', kind: 'regression', q: '해당 담당자의 미완료 업무 전체를 알려줘.', want: ids(`${OPEN} AND w.assignee_id=${A}`) },
  { id: 'E01', kind: 'fixed', q: '그 담당자 미완료 업무를 다 보여줘.', want: ids(`${OPEN} AND w.assignee_id=${A}`) },
  { id: 'E02', kind: 'fixed', q: '그 담당자의 업체 조건을 빼고 미완료 업무를 알려줘.', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${oct}`) },
  { id: 'E03', kind: 'fixed', q: '업체 조건은 빼고 2026년 11월 1일부터 30일까지 그 담당자의 미완료 업무를 보여줘.', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${nov}`) },
  { id: 'E04', kind: 'regression', q: '업체와 날짜 조건을 빼고 그 담당자의 대기 업무만 보여줘.', want: ids(`w.status='WAITING' AND w.assignee_id=${A}`) },
  { id: 'E05', kind: 'regression', q: '날짜 조건을 빼고 그 담당자의 미완료 업무 알려줘.', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${KT}`) },
  { id: 'R02', kind: 'regression', q: '그중 그 담당자의 미완료 업무를 전부 보여줘.', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${KT} AND ${oct}`) },
  // 새 표현(수정에 쓰지 않은 재표현): 같은 뜻의 다른 말
  { id: 'N01', kind: 'new', q: '그 사람 미완료 업무 싹 다 보여줘', want: ids(`${OPEN} AND w.assignee_id=${A}`) },
  { id: 'N02', kind: 'new', q: '그 담당자 업무 중 업체 조건만 풀어서 미완료로 보여줘', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${oct}`) },
  { id: 'N03', kind: 'new', q: '업체 조건 없애고 11월 기준으로 그 담당자 미완료 업무 알려줘', want: ids(`${OPEN} AND w.assignee_id=${A} AND ${nov}`) },
]

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
const post = async (question, state) => {
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' },
    body: JSON.stringify({ question, references: state.references, ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }), ...(state.clarification && { clarification: state.clarification }) }) })
  const d = await r.json().catch(() => ({}))
  const routes = d.workSummary?.referenceRoutes ?? (d.sources ?? []).slice(0, 5).map(x => x.route)
  return { r, d, state: { context: d.context ?? state.context, references: routes.length || d.workSummary ? routes : state.references, clarification: d.clarification ?? null, lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null } }
}
const results = []
for (const c of cases) {
  let state = { context: null, references: [], clarification: null }
  for (const q of setup) state = (await post(q, state)).state
  const began = performance.now()
  const { r, d } = await post(c.q, state)
  const ms = Math.round(performance.now() - began)
  const got = (d.sources ?? []).map(x => Number(String(x.route).match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite).sort((a, b) => a - b)
  const fails = []
  if (r.status !== 200) fails.push('HTTP ' + r.status)
  if (d.workSummary?.total !== c.want.length) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${c.want.length}`)
  // 첫 페이지(최대 10건)는 정렬이 기대 ID 순서와 다를 수 있다: 10건 이하면 정확히 같고, 넘으면 표시 ID가 모두 기대 집합 안이고 10건이어야 한다.
  const idsOk = c.want.length <= 10 ? JSON.stringify(got) === JSON.stringify(c.want) : got.length === Math.min(10, c.want.length) && got.every(id => c.want.includes(id))
  if (!idsOk) fails.push(`ids ${got.join(',') || '-'} ≠ ${c.want.join(',')}`)
  const falseVerified = ['verified', 'repaired'].includes(d.verification?.status) && fails.length > 0
  if (falseVerified) fails.push('틀린 결과에 검산 완료 표시')
  results.push({ id: c.id, kind: c.kind, q: c.q, pass: !fails.length, fails, ms, want: c.want, got, plan: d.plan?.filters ? { person: d.plan.filters.person, companies: d.plan.filters.companies, keyword: d.plan.filters.keyword, period: d.plan.filters.period, status: d.plan.filters.status } : null,
    verification: d.verification?.status ?? null, answer: String(d.answer ?? '').slice(0, 160) })
}
const by = kind => { const list = results.filter(x => x.kind === kind); return `${list.filter(x => x.pass).length}/${list.length}` }
const summary = { base, account: accountLabel, setup, fixed: by('fixed'), regression: by('regression'), new: by('new'), passed: `${results.filter(x => x.pass).length}/${results.length}`,
  falseVerified: results.filter(x => x.fails.includes('틀린 결과에 검산 완료 표시')).length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} [${x.kind}] ${x.q}${x.pass ? '' : ` → ${x.fails.join('; ')}`}`)
console.log(JSON.stringify(summary))
