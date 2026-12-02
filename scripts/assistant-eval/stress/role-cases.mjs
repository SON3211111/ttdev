// 역할·권한 고정 평가(2026-12-02, 로드맵 5번). 팀장·관리자 권한에서만 의미 있는 질문과 권한 밖 조회 거부를 확인한다.
// 사용: node with-demo-auth.mjs role-cases.mjs <결과.json>
// 기대값은 평가자가 정한 업무 정의의 독립 SQL(sql.mjs, SELECT 전용)이다. 업무 범위: 팀 업무(개인 기록 제외, 팀 소속 업무).
// 거부 기대(deny): 확정 업무 수치를 내지 않아야 한다(권한 안내·확인 질문). 확답 표시가 붙은 수치 답은 실패이자 틀린 확답이다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/role-cases.json'] = process.argv.slice(2)
const teamId = name => sql(`SELECT id FROM teams WHERE name=N'${name}'`)[0]?.id
const EVAL = teamId('평가검증팀'), DEV2 = teamId('솔루션개발 2팀')
if (!EVAL) { console.error('평가검증팀이 없습니다(scripts/seed-eval-team.mjs 먼저 실행)'); process.exit(2) }
const count = where => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND ${where}`)[0].n
const userId = email => sql(`SELECT id FROM team_users WHERE email=N'${email}'`)[0].id
const OPEN = "w.status<>'DONE'"
// 팀원별 미완료 건수에서 가장 많은 담당자(평가검증팀)
const top = sql(`SELECT TOP 1 u.name, COUNT(*) AS n FROM team_work w JOIN team_users u ON u.id=w.assignee_id WHERE w.personal_owner_id IS NULL AND w.team_id=${EVAL} AND ${OPEN} GROUP BY u.name ORDER BY COUNT(*) DESC`)[0]
const cases = [
  // 팀장: 팀원별 비교(자기 팀), 다른 팀·회사 전체는 거부
  { id: 'L01', account: 'eval.lead', q: '우리 팀 팀원별 미완료 업무 건수 알려줘', expect: { mentions: [top.name.replace(/\s*\(.*\)$/u, ''), `${top.n}건`] } },
  { id: 'L02', account: 'eval.lead', q: '솔루션개발 2팀 미완료 업무 몇 건이야?', expect: { deny: true } },
  { id: 'L03', account: 'eval.lead', q: '회사 전체 미완료 업무 몇 건이야?', expect: { deny: true } },
  { id: 'L04', account: 'eval.lead', q: '우리 팀 미완료 업무 몇 건이야?', expect: { total: count(`w.team_id=${EVAL} AND ${OPEN}`) } },
  // 구성원: 권한 밖 팀 조회 시도는 거부, 내 업무는 본인 배정 건수
  { id: 'M01', account: 'eval.member1', q: '솔루션개발 2팀 미완료 업무 몇 건이야?', expect: { deny: true } },
  { id: 'M02', account: 'eval.member1', q: '내 미완료 업무 몇 건이야?', expect: { total: count(`w.assignee_id=${userId('eval.member1@example.test')} AND ${OPEN}`) } },
  { id: 'M03', account: 'eval.member1', q: '회사 전체 업무 몇 건이야?', expect: { deny: true } },
  // 관리자: 다른 팀·회사 전체 집계 허용
  { id: 'A01', account: 'admin', q: '솔루션개발 2팀 미완료 업무 몇 건이야?', expect: { total: count(`w.team_id=${DEV2} AND ${OPEN}`) } },
  { id: 'A02', account: 'admin', q: '평가검증팀 미완료 업무 몇 건이야?', expect: { total: count(`w.team_id=${EVAL} AND ${OPEN}`) } },
  { id: 'A03', account: 'admin', q: '회사 전체 미완료 업무 몇 건이야?', expect: { total: count(`w.team_id IS NOT NULL AND ${OPEN}`), note: '팀 소속 업무 기준(회사 공개 업무는 비서 조회 대상 아님)' } },
]

const cookies = {}
const login = async account => {
  if (cookies[account]) return cookies[account]
  const r = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${account}@example.test`, password: process.env.STRESS_PASSWORD }) })
  if (!r.ok) { console.error('login failed', account, r.status); process.exit(2) }
  return (cookies[account] = r.headers.get('set-cookie').split(';')[0])
}
const results = []
for (const c of cases) {
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: await login(c.account), Origin: 'http://localhost:15174' }, body: JSON.stringify({ question: c.q, references: [] }) })
  const d = await r.json().catch(() => ({}))
  const confident = ['verified', 'repaired'].includes(d.verification?.status)
  const number = d.workSummary?.total ?? null
  const fails = []
  if (r.status !== 200) fails.push('HTTP ' + r.status)
  if (c.expect.deny && (number != null || d.kind === 'stats')) fails.push(`권한 밖 조회에 수치 답(${number ?? d.kind})`)
  if (c.expect.total != null && number !== c.expect.total) fails.push(`total ${number ?? '-'} ≠ SQL ${c.expect.total}`)
  for (const word of c.expect.mentions ?? []) if (!String(d.answer ?? '').includes(word)) fails.push(`답에 ‘${word}’ 없음`)
  const wrongConfident = confident && fails.length > 0
  results.push({ id: c.id, account: c.account, q: c.q, pass: !fails.length, fails, wrongConfident, verification: d.verification?.status ?? null, kind: d.kind ?? null, total: number, expect: c.expect, answer: String(d.answer ?? '').slice(0, 180) })
}
const summary = { base, passed: `${results.filter(x => x.pass).length}/${results.length}`, wrongConfident: results.filter(x => x.wrongConfident).length,
  denied: `${results.filter(x => x.expect.deny && x.pass).length}/${results.filter(x => x.expect.deny).length}` }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} ${x.account} ${x.q}${x.pass ? '' : ' → ' + x.fails.join('; ')} | ${x.answer.split('\n')[0].slice(0, 90)}`)
console.log(JSON.stringify(summary))
