// 넓힌 형식(e4, ASSISTANT_V2_WIDE=1): 후속 요청 둘, include_zero 칸, previous + 경계 말로 앞 기간의 끝·시작만 바꾸기. 꺼져 있으면 예전 형식 그대로.
import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_V2_WIDE, SYSTEM_V2, meetingToolCall, SYSTEM_V2_WIDE, planMessagesV2, planSchemaV2 } from './assistant-llm-v2.mjs'
import { canonicalPeriod } from './assistant-canonical.mjs'

const withWide = (on, run) => { const before = process.env.ASSISTANT_V2_WIDE; if (on) process.env.ASSISTANT_V2_WIDE = '1'; else delete process.env.ASSISTANT_V2_WIDE
  try { return run() } finally { if (before === undefined) delete process.env.ASSISTANT_V2_WIDE; else process.env.ASSISTANT_V2_WIDE = before } }

test('형식: 넓히면 후속에도 요청 둘, include_zero 필수. 기본은 예전 그대로', () => {
  assert.equal(planSchemaV2({ hasContext: true }).properties.requests.maxItems, 1)
  assert.equal(planSchemaV2({ hasContext: true, wide: true }).properties.requests.maxItems, 2)
  assert.ok(!planSchemaV2({ hasContext: false }).properties.requests.items.required.includes('include_zero'))
  assert.ok(planSchemaV2({ hasContext: false, wide: true }).properties.requests.items.required.includes('include_zero'))
  assert.equal(BASE_V2_WIDE.include_zero, false)
  assert.deepEqual(planSchemaV2({ hasContext: false, wide: true }).properties.requests.items.required.sort(), Object.keys(BASE_V2_WIDE).sort())
  assert.equal(planMessagesV2('질문', { companies: [], context: null })[0].content, SYSTEM_V2)
  assert.equal(planMessagesV2('질문', { companies: [], context: null, wide: true })[0].content, SYSTEM_V2_WIDE)
})

test('previous + ‘N일까지’는 앞 기간의 끝만, ‘N일부터’는 시작만 바꾼다(넓힌 형식에서만)', () => {
  const ctx = { today: '2026-12-04', context: { action: 'work', period: '2026-12-07~2026-12-13' }, question: '10일까지로 줄여줘' }
  const end = { action: 'work', period: 'previous', period_text: '10일까지', date_field: 'due' }
  assert.deepEqual(withWide(true, () => canonicalPeriod(end, ctx).range), { start: '2026-12-07', end: '2026-12-10' })
  assert.deepEqual(withWide(true, () => canonicalPeriod({ ...end, period_text: '9일부터' }, ctx).range), { start: '2026-12-09', end: '2026-12-13' })
  assert.deepEqual(withWide(false, () => canonicalPeriod(end, ctx).range), { start: '2026-12-07', end: '2026-12-13' })
})

test('후속 비교: 앞 기간(previous)과 ‘그 전날’(앞 기간 기준)', () => {
  const ctx = { today: '2026-12-04', context: { action: 'meeting', period: '2026-11-27~2026-11-27' }, question: '그 전날 건이랑 결재 상태 비교해줘' }
  assert.deepEqual(withWide(true, () => canonicalPeriod({ action: 'meeting', period: 'previous', period_text: '' }, ctx).range), { start: '2026-11-27', end: '2026-11-27' })
  assert.deepEqual(withWide(true, () => canonicalPeriod({ action: 'meeting', period: 'none', period_text: '그 전날' }, ctx).range), { start: '2026-11-26', end: '2026-11-26' })
})

test('회의록 요청의 업체 하나는 버리지 않고 본문 검색어로 쓴다(P4-06 유형)', () => {
  assert.equal(meetingToolCall({ action: 'meeting', include_companies: ['셀트리온'] }, { today: '2026-12-04' }).content.keyword, '셀트리온')
  assert.equal(meetingToolCall({ action: 'meeting', include_companies: ['셀트리온'], keyword: '착수' }, { today: '2026-12-04' }).content.keyword, '착수')
})
