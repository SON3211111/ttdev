// 직접 써 보는 대화 도구(2026-12-07): 실제 서버 코드(새 구조 스위치 켬)와 실제 e2로 질문 하나에 답한다. 대화 상태(turnV2)는 파일에 이어 둔다.
// 화면·dev-backend 설정은 바꾸지 않는다(개발 컨테이너 안에서 한 번 실행되고 끝남). DB는 평가 스냅샷 ttech_eval, 기준일 2026-12-04.
// 사용: bash chat.sh "질문"   (새 대화: bash chat.sh --new "질문")
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { database, query } from './db/db.mjs'
import { assistant } from './team/team-assistant.mjs'
import { issueToken, tokenHash, currentUser } from './team/team-auth.mjs'

const STATE = '/tmp/chat-state.json'
const args = process.argv.slice(2)
if (args[0] === '--new') { rmSync(STATE, { force: true }); args.shift() }
const question = args.join(' ').trim()
if (!question) { console.log('질문을 넣어 주세요'); process.exit(2) }
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { turns: 0 }
const model = process.env.MODEL ?? 'ttech-planner-v2-e2'

const db = await database()
const token = issueToken()
const [{ id }] = await query(db, 'SELECT id FROM team_users WHERE email=@email', { email: process.env.EMAIL })
await query(db, 'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(second,600,SYSUTCDATETIME()))', { hash: tokenHash(token), id })
const cookie = `ttech_session=${token}`
try {
  const user = await currentUser(db, new Request('http://x/', { headers: { cookie } }))
  const started = performance.now()
  const res = await assistant(db, new Request('http://x/api/team/assistant', { method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie, 'x-assistant-eval-engine': `llm:${model}`, 'x-assistant-phrase': '1', 'x-assistant-v2-arch': '1' },
    body: JSON.stringify({ question, ...(state.turnV2 ? { turnV2: state.turnV2 } : {}) }) }), user)
  const data = await res.json()
  const sec = ((performance.now() - started) / 1000).toFixed(0)
  writeFileSync(STATE, JSON.stringify({ turns: state.turns + 1, turnV2: data.turnV2 ?? state.turnV2 ?? null }))
  console.log(`[${state.turns + 1}턴 · ${res.headers.get('x-assistant-decision') ?? '-'} · 답 ${data.answerBy ?? '서버 문장'} · ${sec}초]`)
  console.log(`질문: ${question}`)
  console.log(`답: ${data.answer ?? data.clarification?.question ?? '(답 없음)'}`)
  for (const w of data.warnings ?? []) console.log(`경고: ${w}`)
  if (data.answerProblems?.length) console.log(`LLM 답 탈락 이유: ${data.answerProblems.join(' / ')}`)
  const items = data.sources ?? []
  if (items.length) console.log(`목록(${items.length}): ${items.slice(0, 5).map(s => s.title).join(' · ')}${items.length > 5 ? ' …' : ''}`)
} finally {
  await query(db, 'DELETE FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(token) })
  await db.close()
}
