// 동적 연속 대화용 한 턴 실행기. 세션 상태(조건·되묻기·참조 원문)와 전체 응답을 파일에 저장하고 요약만 출력합니다.
// 사용: STRESS_URL=... STRESS_PASSWORD=... node session.mjs <세션이름> "<질문>" [viewer=ceo]
//       node session.mjs <세션이름> --verdict <턴번호> <pass|fail|partial> "<판정 이유·원인 계층>" <first|followup|retry> [repeat]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const [name, question, third, fourth, fifth, sixth, seventh] = process.argv.slice(2)
const dir = new URL('./results/sessions/', import.meta.url)
mkdirSync(dir, { recursive: true })
const file = new URL(name + '.json', dir)
const session = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { name, viewer: third ?? 'ceo', state: {}, turns: [] }

if (question === '--verdict') {
  // type: first(세션 첫 질문)|followup(새 후속 질문)|retry(직전 실패를 다시 묻기). repeat: 같은 오류 반복이면 'repeat'.
  // 최초 실패 판정은 이후 재질문이 성공해도 바꾸지 않습니다(재질문 턴에 따로 기록).
  session.turns[Number(third) - 1].verdict = { result: fourth, note: fifth, type: sixth ?? 'followup', repeat: seventh === 'repeat' }
  writeFileSync(file, JSON.stringify(session, null, 1))
  process.exit(0)
}
const base = process.env.STRESS_URL
if (!base || !/^http:\/\/127\.0\.0\.1:18\d{3}$/u.test(base)) throw new Error('Use a local isolated server.')
const accounts = { ceo: 'ceo@example.test', lead1: 'team1.lead@example.test', member1: 'team1.member1@example.test' }
// 로그인 횟수 제한에 걸리지 않도록 계정별 세션 쿠키를 로컬 임시 파일(커밋 대상 아님)에 재사용합니다.
const cookieFile = new URL('.cookies.local.json', dir)
const cookies = existsSync(cookieFile) ? JSON.parse(readFileSync(cookieFile, 'utf8')) : {}
let cookie = cookies[session.viewer]
if (!cookie || (await fetch(base + '/api/team/auth/session', { headers: { Cookie: cookie } })).status !== 200) {
  const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: accounts[session.viewer], password: process.env.STRESS_PASSWORD }) })
  if (!login.ok) throw new Error('login failed HTTP ' + login.status)
  cookie = cookies[session.viewer] = login.headers.get('set-cookie').split(';')[0]
  writeFileSync(cookieFile, JSON.stringify(cookies))
}
const began = performance.now()
const response = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({ question, ...session.state }) })
const data = await response.json()
const turn = { n: session.turns.length + 1, question, ms: Math.round(performance.now() - began), mode: response.headers.get('x-assistant-mode'),
  outcome: response.headers.get('x-assistant-outcome'), kind: data.kind ?? null, answer: data.answer ?? null, criteria: data.criteria ?? [],
  clarification: data.clarification ?? null, sources: (data.sources ?? []).map(({ route, title, context, date }) => ({ route, title, context, date })) }
session.turns.push(turn)
session.state = { context: data.context ?? session.state.context, clarification: data.clarification,
  references: data.sources?.length ? data.sources.slice(0, 5).map(source => source.route) : session.state.references }
writeFileSync(file, JSON.stringify(session, null, 1))
console.log(`#${turn.n} [${turn.mode}/${turn.outcome}${turn.kind ? '/' + turn.kind : ''} ${turn.ms}ms 원문 ${turn.sources.length}] ${String(turn.answer ?? '(답변 없음)').replace(/\s+/gu, ' ').slice(0, 260)}`)
if (turn.sources.length) console.log('   ' + turn.sources.slice(0, 3).map(source => `${source.title}(${source.context},${source.date})`).join(' | '))
