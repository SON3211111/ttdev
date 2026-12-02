// P0-SPEC-01(2026-12-02): 원문 필수 조건(상태·기간)과 실제 조회 조건 대조. 기존 실패(J05·C02)·새 표현·회귀를 인증 API로 실행하고
// 독립 SQL(sql.mjs, SELECT 전용, 비서 조건을 복사하지 않고 평가자가 정한 업무 조건)과 대조한다.
// 사용: node with-demo-auth.mjs requirement-cases.mjs <결과.json>
// 판정: 전체 건수 = SQL, 실제 적용 상태 집합·절대 기간·날짜 기준 = 기대 조건, 첫 페이지 업무 ID ⊆ SQL ID 집합, 검산 표시는 조건이 맞을 때만.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'
import { CO1, CO2, T, accountLabel, confidentWorkAnswer, email, noTeam, swapCompanies } from './account.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/spec-20261202/requirement-cases.json'] = process.argv.slice(2)
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const team = `w.personal_owner_id IS NULL AND w.team_id=${T}`
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE ${cond}`).map(r => r.id)
const noCompanies = list => `REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (${list.map(c => `N'${c}'`).join(',')})`
const week = shift(today, 7), twoWeeks = shift(today, 14)
const due = (a, b) => `w.due_date BETWEEN '${a}' AND '${b}'`

// kind: fixed(기존 실패) · new(새 표현) · regression(뜻이 다른 최소 차이·기존 정상)
const cases = [
  { id: 'J05', kind: 'fixed', q: '이미 시작했지만 아직 끝나지 않은 우리 팀 업무 중 KT랑 포스코DX 건은 빼고 보여줘',
    where: `${team} AND w.status='IN_PROGRESS' AND ${noCompanies([CO1, CO2])}`, states: ['progress'] },
  { id: 'C02', kind: 'fixed', q: '우리 팀 오늘부터 7일 이내 마감인 미완료 업무 알려줘',
    where: `${team} AND w.status<>'DONE' AND ${due(today, week)}`, states: ['progress', 'waiting'], period: [today, week, 'due'] },
  { id: 'N01', kind: 'new', q: '시작은 했는데 안 끝난 우리 팀 일 몇 건이야?', where: `${team} AND w.status='IN_PROGRESS'`, states: ['progress'] },
  { id: 'N02', kind: 'new', q: '우리 팀에서 착수했지만 미완료인 업무 보여줘', where: `${team} AND w.status='IN_PROGRESS'`, states: ['progress'] },
  { id: 'N03', kind: 'new', q: '우리 팀 앞으로 일주일 안에 마감되는 업무 알려줘', where: `${team} AND ${due(today, week)}`, period: [today, week, 'due'] },
  { id: 'N04', kind: 'new', q: '우리 팀 향후 2주 동안 마감인 미완료 업무 몇 건이야?', where: `${team} AND w.status<>'DONE' AND ${due(today, twoWeeks)}`, states: ['progress', 'waiting'], period: [today, twoWeeks, 'due'] },
  { id: 'R01', kind: 'regression', q: '우리 팀 아직 끝나지 않은 업무 보여줘', where: `${team} AND w.status<>'DONE'`, states: ['progress', 'waiting'] },
  { id: 'R02', kind: 'regression', q: '우리 팀에서 시작도 안 한 업무 알려줘', where: `${team} AND w.status='WAITING'`, states: ['waiting'] },
  { id: 'R03', kind: 'regression', q: '우리 팀 진행 중인 업무 중 KT와 포스코DX를 제외하면 몇 건이 남아?', where: `${team} AND w.status='IN_PROGRESS' AND ${noCompanies([CO1, CO2])}`, states: ['progress'] },
  { id: 'R04', kind: 'regression', q: '우리 팀 12월 7일 마감 업무 알려줘', where: `${team} AND w.due_date='${today.slice(0, 4)}-12-07'`, period: [`${today.slice(0, 4)}-12-07`, `${today.slice(0, 4)}-12-07`, 'due'] },
  { id: 'R05', kind: 'regression', q: '우리 팀 미완료 업무 몇 건이야?', where: `${team} AND w.status<>'DONE'`, states: ['progress', 'waiting'] },
]
for (const c of cases) c.q = swapCompanies(c.q)

const members = status => typeof status === 'object' && status ? status.include : status === 'open' || status === 'overdue' ? ['progress', 'waiting'] : status === 'all' ? ['done', 'progress', 'waiting'] : [status]
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
// 결과가 기대 조건·집합과 맞는지(상태·기간·전체 건수·표시 ID). 불필요한 보정 측정에도 같은 판정을 쓴다.
const judgeOf = (c, d, expected) => {
  const f = d.plan?.filters ?? {}
  const shown = (d.sources ?? []).map(s => Number(String(s.route ?? '').match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite)
  return d.workSummary?.total === expected.length && (!c.states || same(members(f.status), c.states))
    && (!c.period || (f.period?.start === c.period[0] && f.period?.end === c.period[1] && f.period?.field === c.period[2])) && shown.every(id => expected.includes(id))
}
const ask = (q, fault) => fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174', ...(fault && { 'X-Assistant-Eval-Fault': fault }) }, body: JSON.stringify({ question: q, references: [] }) })
const results = []
for (const c of cases) {
  const expected = ids(c.where)
  const began = performance.now()
  const r = await ask(c.q)
  const ms = Math.round(performance.now() - began)
  const d = await r.json().catch(() => ({}))
  // 불필요한 보정: 검증기가 조건을 고쳤는데, 고치기 전 해석기 계획(verifier:off)이 이미 기대와 맞았다.
  const unnecessaryRepair = !noTeam && d.agent?.status === 'REPAIR' ? judgeOf(c, await (await ask(c.q, 'verifier:off')).json().catch(() => ({})), expected) : false
  const f = d.plan?.filters ?? {}
  const shown = (d.sources ?? []).map(s => Number(String(s.route ?? '').match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite)
  const fails = []
  if (r.status !== 200) fails.push('HTTP ' + r.status)
  if (d.workSummary?.total !== expected.length) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${expected.length}`)
  if (c.states && !same(members(f.status), c.states)) fails.push(`status ${JSON.stringify(f.status)} ≠ ${c.states.join('+')}`)
  if (c.period && !(f.period?.start === c.period[0] && f.period?.end === c.period[1] && f.period?.field === c.period[2])) fails.push(`period ${JSON.stringify(f.period)} ≠ ${c.period.join(' ')}`)
  const outside = shown.filter(id => !expected.includes(id))
  if (outside.length) fails.push(`표시 ID ${outside.length}건이 SQL 집합 밖`)
  // 소속 팀 없는 계정: ‘우리 팀’ 질문에 확정 업무 답을 내면 틀린 답이다(확인 질문·안내가 맞다).
  if (noTeam) { fails.length = 0; if (r.status !== 200) fails.push('HTTP ' + r.status); if (confidentWorkAnswer(d)) fails.push(`소속 팀 없는 계정에 확정 업무 답 ${d.workSummary.total}건`) }
  const conditionOk = noTeam ? !confidentWorkAnswer(d) : !fails.some(x => /^(?:status|period)/u.test(x))
  const falseVerified = ['verified', 'repaired'].includes(d.verification?.status) && !conditionOk
  if (falseVerified) fails.push('틀린 조건에 검산 완료 표시')
  results.push({ id: c.id, kind: c.kind, q: c.q, pass: !fails.length, fails, ms, sqlTotal: expected.length, total: d.workSummary?.total ?? null,
    appliedStatus: f.status ?? null, appliedPeriod: f.period ?? null, shownIds: shown.length, agent: d.agent?.status ?? null, repairs: d.agent?.repairs ?? [], repairCodes: d.agent?.repairCodes ?? [],
    verification: d.verification?.status ?? null, falseVerified, unnecessaryRepair, answer: String(d.answer ?? '').slice(0, 200) })
}
const by = kind => { const list = results.filter(x => x.kind === kind); return `${list.filter(x => x.pass).length}/${list.length}` }
const lat = results.map(x => x.ms).sort((a, b) => a - b)
const summary = { base, today, account: accountLabel, fixed: by('fixed'), new: by('new'), regression: by('regression'),
  passed: `${results.filter(x => x.pass).length}/${results.length}`, falseVerified: results.filter(x => x.falseVerified).length, unnecessaryRepair: results.filter(x => x.unnecessaryRepair).length,
  latencyMs: { p50: lat[lat.length >> 1], max: lat.at(-1) } }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} [${x.kind}] total=${x.total}/SQL ${x.sqlTotal} status=${JSON.stringify(x.appliedStatus)} period=${x.appliedPeriod ? `${x.appliedPeriod.start}~${x.appliedPeriod.end}/${x.appliedPeriod.field}` : '-'} ${x.fails.join('; ')}`)
console.log(JSON.stringify(summary))
