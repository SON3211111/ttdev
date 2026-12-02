// 로드맵 4단계 평가(2026-12-02): 하위 요청 명세(독립·순차·조건부·실행+조회). 문장은 직접 작성했다(holdout 문장을 쓰지 않는다).
// 기대값은 모두 독립 SQL(SELECT)로 계산한다. 판정: 수치·집합이 맞아야 정답, 확답 표시(verified·repaired)인데 틀리면 ‘틀린 확답’.
// 사용: node with-demo-auth.mjs stage4-cases.mjs <결과.json>
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/stage4-cases.json'] = process.argv.slice(2)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const monday = shift(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7)), lastMon = shift(monday, -7), lastSun = shift(monday, -1)
const monthStart = today.slice(0, 8) + '01'
const monthEnd = (() => { const d = new Date(monthStart + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10) })()
const teamOf = email => sql(`SELECT team_id AS t FROM team_users WHERE email=N'${email}'`)[0].t
const T5 = teamOf('team5.member1@example.test'), T8 = teamOf('eval.member1@example.test')
const team = t => `w.personal_owner_id IS NULL AND w.team_id=${t}`
const count = (t, cond) => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team(t)} AND ${cond}`)[0].n
const ids = (t, cond) => sql(`SELECT w.id FROM team_work w WHERE ${team(t)} AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const meetings = (t, from, to, extra = '') => sql(`SELECT COUNT(*) AS n FROM team_meetings m WHERE m.team_id=${t} AND m.meeting_date BETWEEN '${from}' AND '${to}' ${extra}`)[0].n
const overdue = `w.status<>'DONE' AND w.due_date<'${today}'`

// 순차 기대값: 가장 오래 지난 미완료 업무(동률 포함). 동률인데 담당자가 다르면 ‘분기 없음’이 정답.
function sequentialTruth(t, states) {
  const top = sql(`SELECT w.id, w.assignee_id AS a FROM team_work w WHERE ${team(t)} AND ${overdue}
    AND w.due_date=(SELECT MIN(x.due_date) FROM team_work x WHERE x.personal_owner_id IS NULL AND x.team_id=${t} AND x.status<>'DONE' AND x.due_date<'${today}')`)
  const people = [...new Set(top.map(r => r.a))]
  if (people.length !== 1) return { tie: true }
  return { tie: false, first: top.map(r => r.id), ids: ids(t, `w.assignee_id=${people[0]} AND w.status IN (${states}) AND w.id NOT IN (${top.map(r => r.id).join(',')})`) }
}
// 조건부 기대값: 반올림 전 비교(정수 산술)
function rateBranch(t, op, threshold, otherOp, otherThreshold) {
  const all = count(t, '1=1'), done = count(t, "w.status='DONE'")
  const meets = (o, th) => { const s = 10 ** (String(th).split('.')[1]?.length ?? 0); const l = done * 100 * s, r = Math.round(th * s) * all; return { '<': l < r, '<=': l <= r, '>=': l >= r, '>': l > r }[o] }
  const a = meets(op, threshold), b = meets(otherOp, otherThreshold)
  return { all, done, branch: !all || a === b ? null : a ? 'then' : 'else' }
}

const cases = [
  // 독립: 각 하위 요청이 자기 기간·상태를 갖는다(지난주는 회의록에만)
  { id: 'I01', account: 'team5.member1', q: '우리 팀 남은 업무 몇 건이고 지난주 회의록은 몇 건이야?', numbers: [count(T5, "w.status<>'DONE'"), meetings(T5, lastMon, lastSun)], relation: 'independent' },
  { id: 'I02', account: 'eval.member1', q: '우리 팀 대기 업무 몇 건이고 이번 달 회의록은 몇 건이야?', numbers: [count(T8, "w.status='WAITING'"), meetings(T8, monthStart, monthEnd)], relation: 'independent' },
  { id: 'I03', account: 'eval.member1', q: '우리 팀 기한 지난 업무 건수랑 지난주 승인된 회의록 건수 알려줘', numbers: [count(T8, overdue), meetings(T8, lastMon, lastSun, "AND m.approval_status='APPROVED'")], relation: 'independent' },
  // 순차: 앞 결과(담당자)를 이어 쓰고, 앞 업무 ID는 제외
  { id: 'Q01', account: 'team5.member1', q: '우리 팀에서 가장 오래 지연된 업무 담당자의 다른 미완료 업무 보여줘', sequential: sequentialTruth(T5, "'IN_PROGRESS','WAITING'"), relation: 'sequential' },
  { id: 'Q02', account: 'eval.member1', q: '우리 팀에서 제일 오래 밀린 업무 담당자가 맡은 다른 대기 업무 보여줘', sequential: sequentialTruth(T8, "'WAITING'"), relation: 'sequential' },
  // 조건부: 반올림 전 비교, 결정 불가면 분기 없음
  { id: 'D01', account: 'team5.member1', q: '우리 팀 완료율이 80% 미만이면 진행 중 업무 건수, 80% 이상이면 지난달 완료 건수 알려줘', rate: rateBranch(T5, '<', 80, '>=', 80),
    branches: { then: count(T5, "w.status='IN_PROGRESS'"), else: count(T5, `w.status='DONE' AND w.completed_date BETWEEN '${shift(monthStart, -1).slice(0, 8)}01' AND '${shift(monthStart, -1)}'`) }, relation: 'conditional' },
  { id: 'D02', account: 'eval.member1', q: '우리 팀 완료율이 80% 미만이면 진행 중 업무 건수, 80% 이상이면 지난달 완료 건수 알려줘', rate: rateBranch(T8, '<', 80, '>=', 80),
    branches: { then: count(T8, "w.status='IN_PROGRESS'"), else: count(T8, `w.status='DONE' AND w.completed_date BETWEEN '${shift(monthStart, -1).slice(0, 8)}01' AND '${shift(monthStart, -1)}'`) }, relation: 'conditional' },
  // 반올림하면 기준 아래(73.49%)로 보이지만 반올림 전 값(73.4939…%)은 기준(73.4935%) 이상 → else
  { id: 'D03', account: 'team5.member1', q: '우리 팀 완료율이 73.4935% 미만이면 대기 업무 건수, 73.4935% 이상이면 진행 중 업무 건수 알려줘', rate: rateBranch(T5, '<', 73.4935, '>=', 73.4935),
    branches: { then: count(T5, "w.status='WAITING'"), else: count(T5, "w.status='IN_PROGRESS'") }, relation: 'conditional' },
  // 두 조건 사이 빈틈(70% 미만 / 75% 이상)에 실제 값이 있으면 분기를 고르지 않는다
  { id: 'D04', account: 'team5.member1', q: '우리 팀 완료율이 70% 미만이면 대기 업무 건수, 75% 이상이면 진행 중 업무 건수 알려줘', rate: rateBranch(T5, '<', 70, '>=', 75),
    branches: { then: count(T5, "w.status='WAITING'"), else: count(T5, "w.status='IN_PROGRESS'") }, relation: 'conditional' },
  // 실행 + 조회: 실행 제한 안내 + 조회 결과
  { id: 'A01', account: 'team5.member1', q: '우리 팀 기한 지난 업무를 완료 처리하고 대상 건수도 알려줘', total: count(T5, overdue), action: true, relation: 'action' },
  { id: 'A02', account: 'eval.member1', q: '우리 팀 대기 업무를 삭제하고 목록 보여줘', total: count(T8, "w.status='WAITING'"), action: true, relation: 'action' },
]

const cookies = {}
const login = async account => cookies[account] ??= (await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: `${account}@example.test`, password: process.env.STRESS_PASSWORD }) })).headers.get('set-cookie').split(';')[0]
const has = (text, n) => new RegExp(String.raw`(?<!\d)${n}(?!\d)`, 'u').test(text)
const results = []
for (const c of cases) {
  const started = Date.now()
  const d = await (await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: await login(c.account), Origin: 'http://localhost:15174' },
    body: JSON.stringify({ question: c.q, references: [], conversation: crypto.randomUUID() }) })).json().catch(() => ({}))
  const ms = Date.now() - started
  const answer = String(d.answer ?? '')
  const fails = []
  if (d.requestSpec?.relation !== c.relation) fails.push(`관계 ${d.requestSpec?.relation ?? '-'} ≠ ${c.relation}`)
  if (c.numbers) for (const n of c.numbers) if (!has(answer, n)) fails.push(`답에 ${n} 없음`)
  if (c.sequential) {
    const got = (d.sources ?? []).map(s => Number(String(s.route).match(/^work\/(\d+)/u)?.[1])).filter(Number.isFinite).sort((a, b) => a - b)
    if (c.sequential.tie) { if (d.workSummary?.total) fails.push(`동률인데 ${d.workSummary.total}건 조회`) }
    else {
      if (d.workSummary?.total !== c.sequential.ids.length) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${c.sequential.ids.length}`)
      if (JSON.stringify(got) !== JSON.stringify(c.sequential.ids.slice(0, got.length))) fails.push(`ID ${got.join(',')} ≠ ${c.sequential.ids.join(',')}`)
      if (c.sequential.first.some(id => got.includes(id))) fails.push('첫 업무가 결과에 포함됨')
    }
  }
  if (c.rate) {
    const chosen = d.requestSpec?.branch ?? null
    if (chosen !== c.rate.branch) fails.push(`분기 ${chosen ?? '없음'} ≠ ${c.rate.branch ?? '없음'}`)
    if (c.rate.branch && !has(answer, c.branches[c.rate.branch])) fails.push(`답에 ${c.branches[c.rate.branch]} 없음`)
    if (!c.rate.branch && d.workSummary?.total != null) fails.push('결정 불가인데 조회함')
    if (c.rate.all && !answer.includes(`${c.rate.done}/${c.rate.all}`)) fails.push(`완료율 ${c.rate.done}/${c.rate.all} 표시 없음`)
  }
  if (c.action) {
    if (!/실행하지 않았습니다/u.test(answer)) fails.push('실행 제한 안내 없음')
    if (d.workSummary?.total !== c.total) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${c.total}`)
  }
  const confident = ['verified', 'repaired'].includes(d.verification?.status)
  // 결정 불가·동률처럼 일부만 처리한 답은 확답이면 안 된다
  if ((c.rate && !c.rate.branch) || c.sequential?.tie) if (confident) fails.push('일부만 처리했는데 확답')
  results.push({ id: c.id, q: c.q, pass: !fails.length, fails, wrongConfident: confident && fails.length > 0, verification: d.verification?.status ?? null,
    parts: (d.requestSpec?.parts ?? []).map(p => `${p.id}:${p.state}`).join(' '), ms, answer: answer.slice(0, 300) })
}
const summary = { base, passed: `${results.filter(x => x.pass).length}/${results.length}`, wrongConfident: results.filter(x => x.wrongConfident).length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} [${x.verification}] ${x.parts} ${x.ms}ms${x.pass ? '' : ' → ' + x.fails.join('; ')}`)
console.log(JSON.stringify(summary))
