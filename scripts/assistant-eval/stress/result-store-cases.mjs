// 결과 집합 서버 보관 평가(로드맵 3단계, 2026-12-02). 같은 데모 계정으로 실제 API를 부르고, 보관 기록은 독립 SQL(SELECT)로 확인한다.
// 사용: node with-demo-auth.mjs result-store-cases.mjs <결과.json>
// 24시간 만료·권한 변경은 result-store-tamper.mjs(ttech_demo 전용, 보관 기록만 조작)로 흉내 낸다.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/result-store-cases.json'] = process.argv.slice(2)
const email = 'team5.member1@example.test'
const T = sql(`SELECT team_id AS t FROM team_users WHERE email=N'${email}'`)[0].t
const waitIds = sql(`SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status='WAITING'`).map(r => r.id).sort((a, b) => a - b)
const login = async () => (await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })).headers.get('set-cookie').split(';')[0]
let cookie = await login()
const ask = async (conversation, question) => (await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' },
  body: JSON.stringify({ question, references: [], conversation }) })).json()
const rows = conversation => sql(`SELECT turn, kind, total FROM assistant_result_sets WHERE conversation_id='${conversation}' ORDER BY turn`)
const tamper = (action, conversation) => execFileSync('docker', ['exec', '-i', '-e', `ACTION=${action}`, '-e', `CONVERSATION=${conversation}`, 'dev-backend', 'sh', '-c', 'cd /app && node --input-type=module'],
  { input: readFileSync(new URL('./result-store-tamper.mjs', import.meta.url)), env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).toString().trim()
const reopen = '방금 찾은 업무 원문 전부 보여줘'
const asked = d => d.kind === 'clarification' || Boolean(d.clarification)
const ids = d => (d.sources ?? []).map(s => Number(String(s.route).match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite).sort((a, b) => a - b)
const results = []
const check = (id, title, fails, extra = {}) => results.push({ id, title, pass: !fails.length, fails, ...extra })

{ // S1 같은 집합 복원: 저장된 전체 원문 집합과 같으면 ‘대조 완료’(same-set)
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  const d = await ask(c, reopen)
  const fails = []
  if (JSON.stringify(ids(d)) !== JSON.stringify(waitIds)) fails.push(`ids ${ids(d)} ≠ ${waitIds}`)
  if (d.verification?.status !== 'verified') fails.push(`표시 ${d.verification?.status}`)
  check('S1', '같은 집합 복원은 대조 완료', fails, { stored: rows(c) })
}
{ // S2 확인 질문 뒤에는 직전 결과 없음(none 턴)
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  await ask(c, '우리 팀 가나다상사 업무 보여줘')
  const d = await ask(c, reopen)
  check('S2', '확인 질문 뒤 직전 결과 참조는 되묻기', asked(d) ? [] : ['되묻지 않음'], { stored: rows(c) })
}
{ // S3 파생 답(담당자 답) 뒤에는 그 이전 결과 유지
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 2026년 10월 8일부터 9일까지 미완료 업무 목록을 알려줘.')
  await ask(c, '그 업무 담당자 알려줘.')
  const d = await ask(c, '그중 KT 업무만 보여줘.')
  check('S3', '파생 답 뒤 부분집합 후속은 이전 결과에 잇기', asked(d) ? ['되물음'] : [], { stored: rows(c) })
}
{ // S4 로그아웃하면 그 사용자 기록 전체 폐기
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  await fetch(base + '/api/team/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: 'http://localhost:15174' } })
  const left = rows(c).length
  cookie = await login()
  const d = await ask(c, reopen)
  check('S4', '로그아웃 뒤 이전 대화 참조는 되묻기', [...(left ? [`로그아웃 뒤 기록 ${left}건 남음`] : []), ...(asked(d) ? [] : ['되묻지 않음'])])
}
{ // S5 24시간 만료
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  tamper('age', c)
  const d = await ask(c, reopen)
  check('S5', '24시간 지난 기록은 만료(되묻기)', [...(asked(d) ? [] : ['되묻지 않음']), ...(rows(c).length > 1 ? ['만료 기록이 남음'] : [])])
}
{ // S6 권한·소속 변경: 더 넓은 조회로 이어지지 않고 되묻고, 그 사용자의 기록을 지운다
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  tamper('scope', c)
  const d = await ask(c, reopen)
  const fails = []
  if (!asked(d)) fails.push(`되묻지 않음(${d.workSummary?.total ?? '-'}건 조회)`)
  if (!/권한이나 소속이 바뀌어/u.test(String(d.answer ?? ''))) fails.push('변경 안내 없음')
  check('S6', '권한·소속 변경 뒤 이전 참조는 넓은 조회 없이 되묻기', fails, { left: rows(c).length })
}
{ // S7 대화당 최근 10턴만 유지
  const c = crypto.randomUUID()
  for (let i = 0; i < 12; i++) await ask(c, i % 2 ? '우리 팀 대기 업무 보여줘' : '우리 팀 진행 중 업무 보여줘')
  const turns = new Set(rows(c).map(r => r.turn))
  check('S7', '대화당 최근 10턴 유지', turns.size <= 10 && Math.min(...turns) === 3 ? [] : [`보관 턴 ${[...turns].join(',')}`])
}
{ // S8 대화 종료(새로 시작)하면 그 대화 기록 폐기
  const c = crypto.randomUUID()
  await ask(c, '우리 팀 대기 업무 보여줘')
  await fetch(base + '/api/team/assistant/conversation-end', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify({ conversation: c }) })
  check('S8', '대화 종료 시 기록 폐기', rows(c).length ? [`기록 ${rows(c).length}건 남음`] : [])
}
const summary = { base, passed: `${results.filter(x => x.pass).length}/${results.length}` }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'} ${x.id} ${x.title}${x.pass ? '' : ' → ' + x.fails.join('; ')}`)
console.log(JSON.stringify(summary))
