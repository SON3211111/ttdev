// 두 해석 고르기 확인(2026-12-09, 읽기 전용, ttech_eval). 모델 답은 고정하고(가짜 fetch) 서버 경로·DB 조회는 실제로 한다.
// 사용: docker exec -e SQLSERVER_DATABASE=ttech_eval -e NODE_ENV=development dev-backend node testing/v2-reading-choice-probe.mjs
// ① 두 해석의 결과가 다르면 되묻고(두 조건·건수), ‘두 번째’는 모델 없이 두 번째 해석으로 조회한다(독립 SQL 대조).
// ② 두 해석이 달라도 결과가 같으면 경고 없이 답한다.
import assert from 'node:assert/strict'
import { database, query } from '../db/db.mjs'
import { BASE_V2 } from '../team/assistant-llm-v2.mjs'
import { llmV2Answer } from '../team/assistant-llm-v2-answer.mjs'
import { clarificationReply } from '../team/assistant-dialogue.mjs'

assert.equal(process.env.SQLSERVER_DATABASE, 'ttech_eval')
const db = await database()
const [user] = await query(db, `SELECT TOP 1 id,name,team_id AS teamId,title,is_admin AS isAdmin FROM team_users WHERE email='eval.member1@example.test'`)
user.isAdmin = !!user.isAdmin
const today = '2026-12-04'
const realFetch = globalThis.fetch
let answers = [], calls = 0
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('/api/chat')) return realFetch(url, init)
  calls++
  const next = answers.length > 1 ? answers.shift() : answers[0]
  return { ok: true, json: async () => ({ message: { content: JSON.stringify({ requests: [next] }) } }) }
}
const work = r => ({ ...BASE_V2, action: 'work', ...r })
const helpers = { arch: true, knownCompanies: async () => (await query(db, 'SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL')).map(r => r.company),
  knownPeople: async () => (await query(db, 'SELECT name FROM team_users WHERE is_active=1')).map(r => r.name), clarificationReply,
  workPage: result => Response.json(result), planView: () => null, unconfirmedResult: () => ({ kind: 'help', sources: [] }) }
const ask = async (text, turnV2) => {
  calls = 0
  const res = await llmV2Answer(db, user, { turnV2 }, text, today, 'ttech-planner-v2-e2', helpers)
  return { data: await res.json(), decision: res.headers.get('x-assistant-decision'), calls }
}
const ids = sources => sources.map(s => Number(s.route.split(/[/?]/u)[1])).sort((a, b) => a - b)
try {
  // ① 미완료 vs 모든 상태(우리 팀, KT)
  answers = [work({ status: 'open', include_companies: ['KT'] }), work({ status: 'all', include_companies: ['KT'] })]
  const first = await ask('KT 업무 보여줘')
  assert.equal(first.decision, 'clarify', JSON.stringify(first.data).slice(0, 300))
  assert.match(first.data.answer, /① .*\n② .*\n어느 쪽/u)
  console.log(first.data.answer)
  assert.equal(first.data.turnV2.readingChoices.length, 2)
  const picked = await ask('두 번째', first.data.turnV2)
  assert.equal(picked.calls, 0)
  assert.ok(['answered', 'answered-with-warning'].includes(picked.decision), picked.decision)
  const truth = (await query(db, `SELECT id FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND company=N'KT' ORDER BY id`, { t: user.teamId })).map(r => Number(r.id))
  assert.deepEqual(ids(picked.data.sources), truth, '두 번째 해석(모든 상태) = 독립 SQL')
  console.log('두 번째 →', picked.data.answer.split('\n')[0], `(${truth.length}건, 독립 SQL 일치, 모델 호출 0)`)
  // ② 정렬만 다름 → 결과 같음 → 경고 없음
  answers = [work({ include_companies: ['KT'], sort: 'due_asc' }), work({ include_companies: ['KT'], sort: 'due_desc' })]
  const same = await ask('KT 업무 마감 순으로')
  assert.equal(same.decision, 'answered', `${same.decision} ${JSON.stringify(same.data.warnings)}`)
  console.log('결과 같음 → 경고 없이 답함')
} finally {
  globalThis.fetch = realFetch
  await db.close()
}
