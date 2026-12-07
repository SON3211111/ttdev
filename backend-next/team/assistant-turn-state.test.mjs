// 대화 상태(v3 A2): 기록 = 실행한 확정 계획, 상태 = 실행 성공·확인 대기·실패
import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_V2, nextTurnRecordV2, readTurnRecordV2, serverContextV2, shownContextV2, turnRecordV2 } from './assistant-llm-v2.mjs'
import { canonicalRecordEntry } from './assistant-canonical.mjs'

const today = '2026-12-04'
const ctx = { question: '케이티 기한 지난 거 12월 1일부터 3일까지', today, viewerName: '한지민', companies: ['KT', '대한항공'], people: ['한지민', '강도윤'],
  companyAliases: { KT: ['케이티'] }, personAliases: null, context: null }
const work = { ...BASE_V2, action: 'work', include_companies: ['케이티'], overdue: true, status: 'all', period: 'none', period_text: '12월 1일부터 3일까지' }
const canonical = (r) => canonicalRecordEntry(r, ctx)

test('실행 성공 기록은 LLM 원래 요청이 아니라 확정 값(등록 이름·정규화 상태·계산한 날짜)을 남긴다', () => {
  const rec = turnRecordV2([work], { today, canonical })
  assert.equal(rec.state, 'executed')
  assert.deepEqual(rec.requests[0].include_companies, ['KT'])
  assert.equal(rec.requests[0].status, 'open')
  assert.equal(rec.requests[0].period_range, '2026-12-01~2026-12-03')
  assert.equal(serverContextV2(rec).period, '2026-12-01~2026-12-03')
  assert.ok(readTurnRecordV2(JSON.parse(JSON.stringify(rec))))
})

test('스위치 끔(canonical 없음): 기록 모양은 예전 그대로(state 없음)', () => {
  const rec = turnRecordV2([{ ...BASE_V2, action: 'org', org_target: 'members' }], { today })
  assert.equal('state' in rec, false)
  assert.deepEqual(nextTurnRecordV2(rec, [], { today }), rec)
})

test('확인 질문·실패 턴은 마지막 실행 계획을 그 상태로 들고 가고, 다음 성공 턴은 executed로 돌아온다', () => {
  const done = turnRecordV2([work], { today, canonical })
  const pending = nextTurnRecordV2(done, [], { today, canonical }, 'pending')
  assert.equal(pending.state, 'pending'); assert.deepEqual(pending.requests, done.requests)
  const failed = nextTurnRecordV2(pending, [], { today, canonical }, 'failed')
  assert.equal(failed.state, 'failed'); assert.deepEqual(failed.requests, done.requests)
  const again = nextTurnRecordV2(failed, [{ ...BASE_V2, action: 'org', org_target: 'teams' }], { today, canonical }, 'executed')
  assert.equal(again.state, 'executed'); assert.equal(again.requests[0].action, 'org')
})

test('첫 턴이 확인 질문이면 빈 계획 + pending. 빈 기록은 문맥으로 쓰지 않는다', () => {
  const first = nextTurnRecordV2(null, [], { today }, 'pending')
  assert.deepEqual(first, { v: 2, state: 'pending', requests: [] })
  const read = readTurnRecordV2(JSON.parse(JSON.stringify(first)))
  assert.equal(read.state, 'pending')
  assert.equal(shownContextV2(read), null); assert.equal(serverContextV2(read), null)
})

test('돌아온 상태 값은 정해진 것만 받는다. 상태 없는 빈 기록은 버린다', () => {
  assert.equal(readTurnRecordV2({ v: 2, state: 'hacked', requests: [] }), null)
  assert.equal(readTurnRecordV2({ v: 2, state: 'executed', requests: [] }), null)
  assert.equal(readTurnRecordV2({ v: 2, requests: [] }), null)
})

test('본인 근거: 계정 이름 ‘한지민 (평가검증팀)’과 등록 이름 ‘한지민’을 같은 사람으로 본다', async () => {
  const { canonicalWork } = await import('./assistant-canonical.mjs')
  const { plan } = canonicalWork({ ...BASE_V2, action: 'work', person: '한지민', include_companies: ['KT'] },
    { ...ctx, question: '내가 맡은 KT 업무', viewerName: '한지민 (평가검증팀)' })
  assert.equal(plan.filters.person, '한지민')
})
