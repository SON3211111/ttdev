// ttech_demo 읽기 전용. 실제 모델 응답과 업무 원문 ID를 독립 SQL로 비교한다.
import assert from 'node:assert/strict'
import { database, query } from '../db/db.mjs'
import { llmV2Answer } from '../team/assistant-llm-v2-answer.mjs'
import { clarificationReply } from '../team/assistant-dialogue.mjs'

assert.equal(process.env.SQLSERVER_DATABASE, 'ttech_demo')
const db = await database()
const [user] = await query(db, `SELECT TOP (1) u.id,u.name,u.team_id AS teamId,u.title
  FROM team_users u WHERE u.is_active=1 AND u.is_admin=0 AND u.team_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM team_work w WHERE w.team_id=u.team_id AND w.personal_owner_id IS NULL AND w.status='WAITING'
  AND w.due_date>='20261101' AND w.due_date<'20261201') ORDER BY u.id`)
assert.ok(user, '11월 대기 업무가 있는 팀 표본이 필요하다')
const today = '2026-12-07'
const model = process.env.ASSISTANT_BASIC_LLM_MODEL || 'ttech-planner-v2-e2'
const helpers = { arch: true, knownCompanies: async () => [], knownPeople: async () => [], clarificationReply,
  workPage: result => Response.json(result), planView: () => null,
  unconfirmedResult: () => ({ kind: 'help', sources: [] }) }
const question = async (text, turnV2) => {
  const response = await llmV2Answer(db, user, { turnV2 }, text, today, model, helpers)
  return { data: await response.json(), status: response.headers.get('x-assistant-decision'),
    modelCalls: Number(response.headers.get('x-assistant-llm-calls')) }
}
const expected = async start => (await query(db, `SELECT id FROM team_work WHERE team_id=@team
  AND personal_owner_id IS NULL AND status='WAITING' AND due_date>=@start ORDER BY id`, { team: user.teamId, start })).map(row => Number(row.id))
const check = (result, start, ids) => {
  assert.ok(['answered', 'answered-with-warning'].includes(result.status))
  assert.equal(result.data.plan?.scope, 'team')
  assert.equal(result.data.plan?.filters.status, 'waiting')
  assert.deepEqual(result.data.plan?.filters.period, { start, end: null, field: 'due' })
  assert.ok(result.data.sources.every(source => /^work\/\d+\?team=\d+$/u.test(source.route)))
  const actual = result.data.sources.map(source => Number(source.route.split(/[/?]/u)[1])).sort((a, b) => a - b)
  assert.equal(actual.length, ids.length, '독립 SQL과 건수 일치')
  assert.ok(actual.every((id, i) => id === ids[i]), '독립 SQL과 업무 ID 일치')
}
try {
  const [november, december] = await Promise.all([expected('2026-11-01'), expected('2026-12-01')])
  assert.ok(november.length > december.length, '월 경계에 따라 결과가 다른 표본')
  const first = await question('11월 이후 마감인 우리 팀 대기 업무')
  assert.equal(first.status, 'clarify')
  assert.equal(first.data.sources.length, 0)
  assert.ok(/11월 1일부터.*12월 1일부터/u.test(first.data.answer))
  const confirmed = await question('12월부터', first.data.turnV2)
  assert.equal(confirmed.modelCalls, 0)
  check(confirmed, '2026-12-01', december)
  const direct = await question('11월 1일 이후 마감인 우리 팀 대기 업무')
  check(direct, '2026-11-01', november)
  console.log(JSON.stringify({ clarification: first.status, confirmedSql: 'match', directSql: 'match',
    scopesChecked: 1, nonCoincidentalSample: true, modelCalls: [first.modelCalls, confirmed.modelCalls, direct.modelCalls],
    counts: [december.length, november.length] }))
} finally {
  await db.close()
}
