// v2 응답 경로(assistant-llm-v2-answer.mjs) 단위 시험: Ollama 응답을 고정하고(fetch 대체), 회의록 도구는 가짜로 넘긴다(DB 없음).
import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_V2 } from './assistant-llm-v2.mjs'
import { llmV2Answer, llmV2Enabled } from './assistant-llm-v2-answer.mjs'
import { clarificationReply } from './assistant-dialogue.mjs'

const today = '2026-12-04'
const user = { id: 7, name: '한지민', teamId: 3, isAdmin: false }
const realFetch = globalThis.fetch
// 모델 답 순서대로(첫 해석, 두 번째 해석 …). 받은 메시지도 남긴다.
function fakeOllama(...answers) {
  const seen = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    seen.push(body)
    const next = answers.length > 1 ? answers.shift() : answers[0]
    return { json: async () => ({ message: { content: JSON.stringify({ requests: next }) } }) }
  }
  return seen
}
const meetingCalls = []
const helpers = {
  knownCompanies: async () => ['KT', '네이버'], knownPeople: async () => ['한지민', '강도윤'], clarificationReply,
  workPage: () => { throw new Error('업무 조회는 이 시험에서 쓰지 않는다') }, planView: () => ({ items: [] }),
  unconfirmedResult: () => ({ kind: 'help', sources: [], unavailable: false, answer: '확인 실패' }),
  executeMeetingTool: async (_db, _user, name, plan) => { meetingCalls.push({ name, plan }); return { tool: name, kind: 'count', criteria: {}, total: plan.filters.approvalStatus === 'draft' ? 2 : 5 } },
}
const ask = async (question, input = {}) => {
  const response = await llmV2Answer(null, user, { question, ...input }, question, today, 'ttech-planner-v2-e1', helpers)
  return { response, data: await response.json(), decision: response.headers.get('x-assistant-decision') }
}
const req = extra => ({ ...BASE_V2, ...extra })
test.afterEach(() => { globalThis.fetch = realFetch; meetingCalls.length = 0 })

test('v2 경로는 개발 서버에서 설정이나 평가 헤더로만 켜진다', () => {
  const header = new Request('http://x', { headers: { 'X-Assistant-Eval-Schema': 'v2' } })
  const env = { ...process.env }
  try {
    process.env.NODE_ENV = 'production'; process.env.ASSISTANT_LLM_V2 = 'true'
    assert.equal(llmV2Enabled(header), false)
    process.env.NODE_ENV = 'development'; delete process.env.ASSISTANT_LLM_V2
    assert.equal(llmV2Enabled(null), false)
    assert.equal(llmV2Enabled(header), true)
    process.env.ASSISTANT_LLM_V2 = 'true'
    assert.equal(llmV2Enabled(null), true)
  } finally { process.env = env }
})

test('ask는 되묻고, 이전 기록(turnV2)을 그대로 돌려준다(사용자 결정: 되묻기 뒤에도 이전 조건 유지)', async () => {
  fakeOllama([req({ action: 'ask', clarify: '어느 팀인가요?' })])
  const previous = { v: 2, requests: [{ ...Object.fromEntries(Object.entries(req({ action: 'work', include_companies: ['KT'] })).filter(([k]) => !k.endsWith('_text') && k !== 'clarify')), period_range: '' }] }
  const { data, decision } = await ask('그거 다른 팀은', { turnV2: previous })
  assert.equal(decision, 'clarify')
  assert.match(data.answer, /어느 팀/u)
  assert.deepEqual(data.turnV2, previous)
})

test('등록·수정 요청은 모델이 조회로 골라도 서버가 지원 안 함으로 답한다(LLM 한 번만 부름)', async () => {
  const seen = fakeOllama([req({ action: 'work', keyword: '견적' })])
  const { data, decision } = await ask('견적 확인 업무 하나 추가해줘')
  assert.equal(decision, 'unsupported')
  assert.match(data.answer, /대신할 수 없어요/u)
  assert.equal(seen.length, 1)
})

test('형식 오류(요청 없음)는 되묻는다', async () => {
  globalThis.fetch = async () => ({ json: async () => ({ message: { content: 'not json' } }) })
  const { decision, data } = await ask('뭐 있어')
  assert.equal(decision, 'clarify')
  assert.ok(data.clarification)
})

test('회의록 요청 두 개(초안 + 결재 대기)는 각각 실행해 답을 이어 붙이고 다음 턴 기록을 남긴다', async () => {
  const both = [req({ action: 'meeting', period: 'this_week', approval: 'DRAFT', output: 'count' }), req({ action: 'meeting', period: 'this_week', approval: 'PENDING', output: 'count' })]
  fakeOllama(both)
  const { data, decision } = await ask('이번주 회의록 결재 아직인거 몇 건')
  assert.equal(decision, 'answered')
  assert.deepEqual(meetingCalls.map(c => c.plan.filters.approvalStatus), ['draft', 'pending'])
  assert.match(data.answer, /초안 회의록은 2건/u)
  assert.match(data.answer, /결재 대기 회의록은 5건/u)
  assert.equal(data.turnV2.requests.length, 2)
  assert.equal(data.turnV2.requests[0].period_range, '2026-11-30~2026-12-06')
})

test('두 번째 해석이 다르면 경고를 붙이고 답은 첫 해석으로 한다', async () => {
  fakeOllama([req({ action: 'meeting', period: 'this_week', output: 'count' })], [req({ action: 'meeting', period: 'last_week', output: 'count' })])
  const { data, decision } = await ask('회의록 몇 건이야')
  assert.equal(decision, 'answered-with-warning')
  assert.ok(data.warnings.some(w => /다르게 이해/u.test(w)))
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-11-30', end: '2026-12-06', field: 'meeting' })
})

test('후속 질문일 때만 이전 조건을 모델에 보이고, 새 질문이면 보이지 않는다', async () => {
  const previous = { v: 2, requests: [{ ...Object.fromEntries(Object.entries(req({ action: 'meeting', period: 'this_week' })).filter(([k]) => !k.endsWith('_text') && k !== 'clarify')), period_range: '2026-11-30~2026-12-06' }] }
  let seen = fakeOllama([req({ action: 'meeting', period: 'previous', meeting_kind: 'daily', output: 'count' })])
  await ask('일일회의만', { turnV2: previous })
  assert.match(seen[0].messages.at(-1).content, /^이전 조건:/u)
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-11-30', end: '2026-12-06', field: 'meeting' })
  seen = fakeOllama([req({ action: 'meeting', period: 'last_month', output: 'count' })])
  await ask('지난달 우리 팀 회의록이 전부 몇 건인지 알려주세요', { turnV2: previous })
  assert.doesNotMatch(seen[0].messages.at(-1).content, /이전 조건/u)
})

test('조작된 turnV2는 버리고 이전 조건 없이 처리한다', async () => {
  const seen = fakeOllama([req({ action: 'meeting', output: 'count' })])
  const { data } = await ask('그중 일일회의', { turnV2: { v: 2, requests: [{ action: 'meeting', period_range: '2026-13-99~' }] } })
  assert.doesNotMatch(seen[0].messages.at(-1).content, /이전 조건/u)
  assert.equal(data.turnV2.requests[0].action, 'meeting')
})
