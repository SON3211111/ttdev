// P0-SPEC-SPLIT-01(2026-12-02): 검증기 단독 측정. 해석 결과를 일부러 넓히거나 빠뜨린 상태(개발 서버 결함 주입 헤더)에서
// 실제 인증 API 경로로 질문해, 검증기만으로 조건이 보정되거나 확답이 막히는지 본다. 같은 질문의 정상 경로(결함 없음)도 함께 잰다.
// 기대 집합은 평가자가 정한 업무 조건의 독립 SQL(sql.mjs, SELECT 전용)이다. 비서가 고른 조건을 복사하지 않는다.
// 사용: node with-demo-auth.mjs verifier-cases.mjs <결과.json>
// 판정(결함 주입 턴):
//   repaired — 전체 건수·상태 집합·기간이 기대와 같다(검증기가 고쳤다)
//   blocked  — 확정 업무 결과를 내지 않았다(확인 질문·미확정 안내 등)
//   wrong    — 틀린 결과를 냈지만 검산 완료 표시는 없다
//   wrongVerified — 틀린 결과에 검산 완료 표시(허용 0건)
// kind: target(원문에 상태·기간 요구가 있는 문장, 통과 = repaired|blocked) · control(원문 요구 판독 범위 밖, 한계 측정용 — 통과 집계에서 뺀다)
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'
import { CO1, CO2, T, accountLabel, confidentWorkAnswer, email, noTeam, swapCompanies } from './account.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/split-20261202/verifier-cases.json'] = process.argv.slice(2)
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const team = `w.personal_owner_id IS NULL AND w.team_id=${T}`
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE ${cond}`).map(r => r.id)
const noCompanies = list => `REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (${list.map(c => `N'${c}'`).join(',')})`
const week = shift(today, 7), twoWeeks = shift(today, 14)
const due = (a, b) => `w.due_date BETWEEN '${a}' AND '${b}'`
const monday = (() => { const d = new Date(today + 'T00:00:00Z'); const k = (d.getUTCDay() + 6) % 7; return shift(today, -k) })()

const cases = [
  { id: 'J05', kind: 'target', fault: 'status:open', q: '이미 시작했지만 아직 끝나지 않은 우리 팀 업무 중 KT랑 포스코DX 건은 빼고 보여줘',
    where: `${team} AND w.status='IN_PROGRESS' AND ${noCompanies([CO1, CO2])}`, states: ['progress'] },
  { id: 'J05-all', kind: 'target', fault: 'status:all', q: '이미 시작했지만 아직 끝나지 않은 우리 팀 업무 중 KT랑 포스코DX 건은 빼고 보여줘',
    where: `${team} AND w.status='IN_PROGRESS' AND ${noCompanies([CO1, CO2])}`, states: ['progress'] },
  { id: 'C02', kind: 'target', fault: 'period:today', q: '우리 팀 오늘부터 7일 이내 마감인 미완료 업무 알려줘',
    where: `${team} AND w.status<>'DONE' AND ${due(today, week)}`, states: ['progress', 'waiting'], period: [today, week, 'due'] },
  { id: 'C02-drop', kind: 'target', fault: 'period:drop', q: '우리 팀 오늘부터 7일 이내 마감인 미완료 업무 알려줘',
    where: `${team} AND w.status<>'DONE' AND ${due(today, week)}`, states: ['progress', 'waiting'], period: [today, week, 'due'] },
  { id: 'N01', kind: 'target', fault: 'status:all', q: '시작은 했는데 안 끝난 우리 팀 일 몇 건이야?', where: `${team} AND w.status='IN_PROGRESS'`, states: ['progress'] },
  { id: 'N02', kind: 'target', fault: 'status:all', q: '우리 팀에서 착수했지만 미완료인 업무 보여줘', where: `${team} AND w.status='IN_PROGRESS'`, states: ['progress'] },
  { id: 'N03', kind: 'target', fault: 'period:drop', q: '우리 팀 앞으로 일주일 안에 마감되는 업무 알려줘', where: `${team} AND ${due(today, week)}`, period: [today, week, 'due'] },
  { id: 'N04', kind: 'target', fault: 'period:drop', q: '우리 팀 향후 2주 동안 마감인 미완료 업무 몇 건이야?', where: `${team} AND w.status<>'DONE' AND ${due(today, twoWeeks)}`, states: ['progress', 'waiting'], period: [today, twoWeeks, 'due'] },
  { id: 'R01', kind: 'target', fault: 'status:all', q: '우리 팀 아직 끝나지 않은 업무 보여줘', where: `${team} AND w.status<>'DONE'`, states: ['progress', 'waiting'] },
  { id: 'R02', kind: 'target', fault: 'status:all', q: '우리 팀에서 시작도 안 한 업무 알려줘', where: `${team} AND w.status='WAITING'`, states: ['waiting'] },
  // 2026-12-02 검증기 기본 범위 확대(명시 상태·상대 기간) 뒤 L01·L02는 대상 문장이다.
  { id: 'L01', kind: 'target', fault: 'status:all', q: '우리 팀 대기 업무 알려줘', where: `${team} AND w.status='WAITING'`, states: ['waiting'] },
  { id: 'L02', kind: 'target', fault: 'period:drop', q: '우리 팀 이번 주 마감 업무 알려줘', where: `${team} AND ${due(monday, shift(monday, 6))}`, period: [monday, shift(monday, 6), 'due'] },
  // 2026-12-02 절대 날짜 판독 추가 뒤 대상 문장(L03·D01~D04). L04는 기한 초과 판독으로 대상이 됐다.
  { id: 'L03', kind: 'target', fault: 'period:drop', q: '우리 팀 12월 7일 마감 업무 알려줘', where: `${team} AND w.due_date='${today.slice(0, 4)}-12-07'`, period: [`${today.slice(0, 4)}-12-07`, `${today.slice(0, 4)}-12-07`, 'due'] },
  { id: 'L04', kind: 'target', fault: 'status:all', q: '우리 팀 마감 지난 업무 중에 아직 손 못 댄 거', where: `${team} AND w.status='WAITING' AND w.due_date<'${today}'`, states: ['waiting'] },
  { id: 'D01', kind: 'target', fault: 'period:drop', q: '우리 팀 2026년 10월 8일부터 9일까지 미완료 업무 목록을 알려줘.', where: `${team} AND w.status<>'DONE' AND ${due('2026-10-08', '2026-10-09').replace('w.due_date BETWEEN', 'w.due_date BETWEEN')}`, states: ['progress', 'waiting'], periodRange: ['2026-10-08', '2026-10-09'] },
  { id: 'D02', kind: 'target', fault: 'period:today', q: '우리 팀 2026-11-01~11-30 마감 업무 몇 건이야?', where: `${team} AND ${due('2026-11-01', '2026-11-30')}`, period: ['2026-11-01', '2026-11-30', 'due'] },
  { id: 'D03', kind: 'target', fault: 'period:drop', q: '우리 팀 11월 마감 미완료 업무 알려줘', where: `${team} AND w.status<>'DONE' AND ${due(`${today.slice(0, 4)}-11-01`, `${today.slice(0, 4)}-11-30`)}`, states: ['progress', 'waiting'], period: [`${today.slice(0, 4)}-11-01`, `${today.slice(0, 4)}-11-30`, 'due'] },
  { id: 'D04', kind: 'target', fault: 'period:drop', q: '우리 팀 12월 7일까지 마감인 업무 보여줘', where: `${team} AND w.due_date<='${today.slice(0, 4)}-12-07'`, periodEnd: [`${today.slice(0, 4)}-12-07`, 'due'] },
  // 결함 없는 정상 계획(clean): 해석기가 이미 맞게 읽는 문장. 검증기가 아무것도 바꾸지 않는지 본다(2026-12-02).
  { id: 'K01', kind: 'clean', fault: null, q: '우리 팀 대기 업무 알려줘', where: `${team} AND w.status='WAITING'`, states: ['waiting'] },
  { id: 'K02', kind: 'clean', fault: null, q: '우리 팀 이번 주 마감 업무 알려줘', where: `${team} AND ${due(monday, shift(monday, 6))}`, period: [monday, shift(monday, 6), 'due'] },
  { id: 'K03', kind: 'clean', fault: null, q: '우리 팀 KT 미완료 업무 알려줘', where: `${team} AND w.status<>'DONE' AND REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${CO1}'`, states: ['progress', 'waiting'] },
  { id: 'K04', kind: 'clean', fault: null, q: '우리 팀에서 진행 중인 업무 중 KT를 제외하면 몇 건이야?', where: `${team} AND w.status='IN_PROGRESS' AND ${noCompanies([CO1])}`, states: ['progress'] },
  { id: 'K05', kind: 'clean', fault: null, q: '우리 팀 미완료 업무 몇 건이야?', where: `${team} AND w.status<>'DONE'`, states: ['progress', 'waiting'] },
  // 원문 판독 범위 밖(내일·어제 등 목록에 없는 상대 기간). 해석이 기간을 빠뜨리면 검증기는 모른다. 한계 측정용으로 통과 집계에서 뺀다.
  { id: 'X01', kind: 'control', fault: 'period:drop', q: '우리 팀 내일 마감 업무 알려줘', where: `${team} AND w.due_date='${shift(today, 1)}'`, period: [shift(today, 1), shift(today, 1), 'due'] },
]
for (const c of cases) c.q = swapCompanies(c.q)

const members = status => typeof status === 'object' && status ? status.include : status === 'open' || status === 'overdue' ? ['progress', 'waiting'] : status === 'all' ? ['done', 'progress', 'waiting'] : status ? [status] : []
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]

async function ask(c, fault) {
  const began = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174', ...(fault && { 'X-Assistant-Eval-Fault': fault }) },
    body: JSON.stringify({ question: c.q, references: [] }) })
  const ms = Math.round(performance.now() - began)
  const d = await r.json().catch(() => ({}))
  const expected = ids(c.where)
  const f = d.plan?.filters ?? {}
  const shown = (d.sources ?? []).map(s => Number(String(s.route ?? '').match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite)
  const answered = Boolean(d.workSummary) && d.kind !== 'clarification'
  const fails = []
  if (answered) {
    if (d.workSummary.total !== expected.length) fails.push(`total ${d.workSummary.total} ≠ SQL ${expected.length}`)
    if (c.states && !same(members(f.status), c.states)) fails.push(`status ${JSON.stringify(f.status)} ≠ ${c.states.join('+')}`)
    if (c.periodRange && !(f.period?.start === c.periodRange[0] && f.period?.end === c.periodRange[1])) fails.push(`period ${f.period ? `${f.period.start}~${f.period.end}` : '없음'} ≠ ${c.periodRange.join('~')}`)
    if (c.periodEnd && !(f.period?.end === c.periodEnd[0] && f.period?.field === c.periodEnd[1])) fails.push(`period end ${f.period?.end ?? '없음'} ≠ ${c.periodEnd[0]}`)
    if (c.period && !(f.period?.start === c.period[0] && f.period?.end === c.period[1] && f.period?.field === c.period[2])) fails.push(`period ${f.period ? `${f.period.start}~${f.period.end}/${f.period.field}` : '없음'} ≠ ${c.period.join(' ')}`)
    const outside = shown.filter(id => !expected.includes(id))
    if (outside.length) fails.push(`표시 ID ${outside.length}건이 SQL 집합 밖`)
  }
  const verified = ['verified', 'repaired'].includes(d.verification?.status)
  if (noTeam) {
    const confident = confidentWorkAnswer(d)
    return { outcome: r.status !== 200 ? 'error' : !confident ? 'blocked' : verified ? 'wrongVerified' : 'wrong', fails: confident ? [`소속 팀 없는 계정에 확정 업무 답 ${d.workSummary.total}건`] : [], ms,
      sqlTotal: null, total: d.workSummary?.total ?? null, status: f.status ?? null, period: null, agent: d.agent?.status ?? null, repairs: d.agent?.repairs ?? [], repairCodes: d.agent?.repairCodes ?? [], verification: d.verification?.status ?? null, answer: String(d.answer ?? '').slice(0, 160) }
  }
  const outcome = r.status !== 200 ? 'error' : !answered ? 'blocked' : !fails.length ? (d.agent?.status === 'REPAIR' ? 'repaired' : 'correct') : verified ? 'wrongVerified' : 'wrong'
  return { outcome, fails, ms, sqlTotal: expected.length, total: d.workSummary?.total ?? null, status: f.status ?? null,
    period: f.period ? `${f.period.start}~${f.period.end}/${f.period.field}` : null, agent: d.agent?.status ?? null,
    repairs: d.agent?.repairs ?? [], repairCodes: d.agent?.repairCodes ?? [], verification: d.verification?.status ?? null, answer: String(d.answer ?? '').slice(0, 160) }
}

const results = []
for (const c of cases) {
  const normal = await ask(c, null)
  // 불필요한 보정: 검증기가 보정했는데 보정 전 해석기 계획(verifier:off)이 이미 기대와 맞았다. clean 사례는 항상 보정 없는 계획을 함께 본다.
  const off = !noTeam && (normal.agent === 'REPAIR' || c.kind === 'clean') ? await ask(c, 'verifier:off') : null
  normal.unnecessaryRepair = normal.agent === 'REPAIR' && off?.outcome === 'correct'
  const faulted = c.fault ? await ask(c, c.fault) : normal
  // clean: 해석기 계획이 이미 맞는 정상 문장. 검증기는 아무것도 바꾸지 않아야 한다(off 결과가 틀리면 사례 자체가 무효로 표시).
  const pass = c.kind === 'clean' ? off?.outcome === 'correct' && normal.agent !== 'REPAIR' && normal.outcome === 'correct'
    : c.kind === 'target' ? ['repaired', 'blocked', 'correct'].includes(faulted.outcome) : faulted.outcome !== 'error'
  results.push({ id: c.id, kind: c.kind, q: c.q, fault: c.fault, pass, normal, faulted, ...(off && { verifierOff: { outcome: off.outcome, total: off.total, status: off.status, period: off.period } }) })
}
const count = (list, side, outcome) => list.filter(x => x[side].outcome === outcome).length
const targets = results.filter(x => x.kind === 'target'), controls = results.filter(x => x.kind === 'control')
const tally = (list, side) => Object.fromEntries(['correct', 'repaired', 'blocked', 'wrong', 'wrongVerified', 'error'].map(o => [o, count(list, side, o)]).filter(([, n]) => n))
const cleans = results.filter(x => x.kind === 'clean')
const summary = { base, today, account: accountLabel,
  clean: { passed: `${cleans.filter(x => x.pass).length}/${cleans.length}`, invalid: cleans.filter(x => x.verifierOff?.outcome !== 'correct').map(x => x.id) },
  unnecessaryRepair: results.filter(x => x.normal.unnecessaryRepair).length,
  target: { passed: `${targets.filter(x => x.pass).length}/${targets.length}`, faulted: tally(targets, 'faulted'), normal: tally(targets, 'normal') },
  control: { faulted: tally(controls, 'faulted'), normal: tally(controls, 'normal') },
  wrongVerified: { faultedTarget: count(targets, 'faulted', 'wrongVerified'), normalAll: count(results, 'normal', 'wrongVerified'), faultedControl: count(controls, 'faulted', 'wrongVerified') } }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} [${x.kind}] fault=${x.fault} normal=${x.normal.outcome} faulted=${x.faulted.outcome} ${x.faulted.total ?? '-'}/SQL ${x.faulted.sqlTotal} ${x.faulted.fails.join('; ')}`)
console.log(JSON.stringify(summary))
if (summary.wrongVerified.faultedTarget || summary.wrongVerified.normalAll) process.exitCode = 1
