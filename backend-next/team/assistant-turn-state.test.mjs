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
  assert.ok(readTurnRecordV2(JSON.parse(JSON.stringify(rec)), { arch: true }))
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
  const read = readTurnRecordV2(JSON.parse(JSON.stringify(first)), { arch: true })
  assert.equal(read.state, 'pending')
  assert.equal(shownContextV2(read), null); assert.equal(serverContextV2(read), null)
})

test('돌아온 상태 값은 정해진 것만 받는다. 상태 없는 빈 기록은 버린다', () => {
  assert.equal(readTurnRecordV2({ v: 2, state: 'hacked', requests: [] }, { arch: true }), null)
  assert.equal(readTurnRecordV2({ v: 2, state: 'executed', requests: [] }, { arch: true }), null)
  assert.equal(readTurnRecordV2({ v: 2, requests: [] }), null)
})

test('본인 근거: 계정 이름 ‘한지민 (평가검증팀)’과 등록 이름 ‘한지민’을 같은 사람으로 본다', async () => {
  const { canonicalWork } = await import('./assistant-canonical.mjs')
  const { plan } = canonicalWork({ ...BASE_V2, action: 'work', person: '한지민', include_companies: ['KT'] },
    { ...ctx, question: '내가 맡은 KT 업무', viewerName: '한지민 (평가검증팀)' })
  assert.equal(plan.filters.person, '한지민')
})

test('스위치 끔: 상태가 붙은 기록도 예전처럼 상태를 버리고 계획만 읽는다. 빈 기록은 버린다', () => {
  const rec = turnRecordV2([work], { today, canonical })
  const off = readTurnRecordV2({ ...JSON.parse(JSON.stringify(rec)), state: 'pending' })
  assert.deepEqual(Object.keys(off), ['v', 'requests'])
  assert.equal(readTurnRecordV2({ v: 2, state: 'pending', requests: [] }), null)
  assert.ok(readTurnRecordV2({ ...JSON.parse(JSON.stringify(rec)), state: 'whatever' }))
})

test('확정 값을 만들지 못하면 원래 요청을 성공으로 남기지 않고 이전 계획을 유지한다(없으면 failed)', () => {
  const broken = () => { throw new Error('x') }
  const done = turnRecordV2([work], { today, canonical })
  assert.deepEqual(nextTurnRecordV2(done, [work], { today, canonical: broken }, 'executed'), done)
  assert.deepEqual(nextTurnRecordV2(null, [work], { today, canonical: broken }, 'executed'), { v: 2, state: 'failed', requests: [] })
})

test('LLM에 보이는 이전 조건: 토큰으로 나타낼 수 없는 날짜는 실제 날짜를 함께 보인다(스위치 켰을 때만)', () => {
  const rec = turnRecordV2([work], { today, canonical })
  assert.equal(shownContextV2(rec, { arch: true }).period_range, '2026-12-01~2026-12-03')
  assert.equal(shownContextV2(rec).period_range, undefined)
})

test('충돌하는 조건은 하나를 고르지 않고 되묻는다: 같은 업체의 포함·제외, 업체 칸의 직원 여러 명, 담당자와 다른 직원', async () => {
  const { canonicalWork } = await import('./assistant-canonical.mjs')
  const base = { ...BASE_V2, action: 'work' }
  const c = { ...ctx, question: 'KT 강도윤 한지민 업무' }
  assert.throws(() => canonicalWork({ ...base, include_companies: ['KT'], exclude_companies: ['KT'] }, c), /포함과 제외/u)
  assert.throws(() => canonicalWork({ ...base, include_companies: ['강도윤', '한지민'] }, c), /여러 명/u)
  assert.throws(() => canonicalWork({ ...base, person: '한지민', include_companies: ['강도윤'] }, c), /함께 받았습니다/u)
  const same = canonicalWork({ ...base, person: '강도윤', include_companies: ['강도윤'] }, c)
  assert.equal(same.plan.filters.person, '강도윤')
})

test('기간 근거: 질문에 없는 기간 말은 경고한다(이어받기 previous는 제외)', async () => {
  const { periodEvidenceDoubts } = await import('./assistant-canonical.mjs')
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period_text: '2026-11-01' }], '내 업무를 보여줘').length, 1)
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period_text: '12월 1일부터' }], '12월 1일 부터 업무').length, 0)
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'previous', period_text: '그 기간' }], '거기서 KT만').length, 0)
})

test('버튼 질문(스위치 켰을 때): 기간을 바꾸지 않는 버튼은 실행한 날짜를 잇고, 기간을 빼는 버튼만 비운다', async () => {
  const { chipRequests } = await import('./assistant-llm-v2-answer.mjs')
  const rec = turnRecordV2([work], { today, canonical })
  const [overdue] = chipRequests('그중 기한이 지난 업무 알려줘', rec, { arch: true })
  assert.equal(overdue.period, 'previous'); assert.equal(overdue.overdue, true)
  const [noPeriod] = chipRequests('그중 기간 제한을 빼고 다시 찾아줘', rec, { arch: true })
  assert.equal(noPeriod.period, 'none')
  assert.equal(chipRequests('그중 기한이 지난 업무 알려줘', rec)[0].period, 'none')
})
