// 독립 검증 신호(경고 전용)·근거 없는 기간 토큰·집계 확정 계획(v3, Codex 검토 결함 수정)
import test from 'node:test'
import assert from 'node:assert/strict'
import { directionDoubts, omissionDoubts } from './assistant-signals.mjs'
import { periodEvidenceDoubts } from './assistant-canonical.mjs'
import { BASE_V2, workGroupCall } from './assistant-llm-v2.mjs'

const plan = filters => ({ version: 1, domain: 'work', intent: 'list', scope: 'team', filters: { team: '우리팀', person: null, keyword: null, excludeKeywords: [], status: 'all', overdue: false, period: null, ...filters }, groupBy: null, sort: null })

test('방향 신호: 질문에서 뺀 업체가 포함 조건에 있으면 경고, 제외 조건이면 경고 없음', () => {
  assert.equal(directionDoubts('KT 빼고 우리 팀 업무', [plan({ companies: ['KT'] })]).length, 1)
  assert.equal(directionDoubts('KT 빼고 우리 팀 업무', [plan({ excludeCompanies: ['KT'] })]).length, 0)
  assert.equal(directionDoubts('KT 업무', [plan({ companies: ['KT'] })]).length, 0)
})

test('방향 신호는 상태 충돌(‘완료된 건 제외’)은 보지 않는다', () => {
  assert.equal(directionDoubts('한빛상사 건 중 이미 완료된 건 제외하고', [plan({ companies: ['한빛상사'], status: 'open' })]).length, 0)
})

test('누락 신호: 회의록과 업무를 함께 물었는데 한쪽만 조회했으면 경고', () => {
  assert.equal(omissionDoubts('지난주 회의록이랑 우리 팀 업무 각각 몇 건이야', [{ ...BASE_V2, action: 'meeting' }]).length, 1)
  assert.equal(omissionDoubts('지난주 회의록이랑 우리 팀 업무 각각 몇 건이야', [{ ...BASE_V2, action: 'meeting' }, { ...BASE_V2, action: 'work' }]).length, 0)
})

test('근거 말 없는 기간 토큰은 경고(학습 계약: 토큰에는 늘 옮겨 적은 말이 있다)', () => {
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'last_month', period_text: '' }], '일일회의 회의록 개수').length, 1)
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'last_month', period_text: '지난달' }], '지난달 회의록 개수').length, 0)
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'none', period_text: '' }], '회의록 개수').length, 0)
})

test('집계(스위치 켬)는 목록과 같은 확정 계획에서 만든다: 별칭 → 등록 이름, 기한 초과는 미완료', () => {
  const ctx = { question: '케이티 기한 지난 거 담당자별로', today: '2026-12-04', viewerName: '한지민', companies: ['KT'], people: ['한지민', '강도윤'], companyAliases: { KT: ['케이티'] }, personAliases: null, context: null, arch: true }
  const call = workGroupCall({ ...BASE_V2, action: 'work', output: 'group_count', group_by: 'person', include_companies: ['케이티'], overdue: true, status: 'all' }, ctx)
  assert.equal(call.params.company, 'KT'); assert.equal(call.params.status, 'open'); assert.equal(call.params.overdue, 'yes')
  assert.ok(call.plan)
})

test('방향 신호(반대쪽): 질문에서 뺀 업체를 제외 조건에 넣지 않고 범위도 좁히지 않았으면 경고', () => {
  assert.equal(directionDoubts('KT 빼고 우리 팀 업무', [plan({})], { companies: ['KT', '네이버'] }).length, 1)
  assert.equal(directionDoubts('KT 빼고 우리 팀 업무', [plan({ excludeCompanies: ['KT'] })], { companies: ['KT'] }).length, 0)
  assert.equal(directionDoubts('KT 말고 네이버 업무', [plan({ companies: ['네이버'] })], { companies: ['KT', '네이버'] }).length, 0)
})

test('누락 신호: 같은 대상을 서로 다른 기간·상태로 따로 물었는데 요청이 하나면 경고', () => {
  const q = '지난주 진행 업무 몇 건이고, 이번 주 대기 업무 몇 건인가요?'
  const lastProgress = { ...BASE_V2, action: 'work', period: 'last_week', period_text: '지난주', status: 'progress' }
  const thisWaiting = { ...BASE_V2, action: 'work', period: 'this_week', period_text: '이번 주', status: 'waiting' }
  assert.equal(omissionDoubts(q, [lastProgress]).length, 1)
  assert.equal(omissionDoubts(q, [lastProgress, thisWaiting]).length, 0)
  // 같은 요청을 두 번 내면 요청 수는 맞아도 이번 주 대기 조건이 빠졌다(Codex fix3 검토)
  assert.match(omissionDoubts(q, [lastProgress, lastProgress])[0], /이번 주 대기/u)
  // 조건이 하나라도 다르면(이번 주 진행) 그 구절에 맞는 조회가 없다
  assert.equal(omissionDoubts(q, [lastProgress, { ...thisWaiting, status: 'progress' }]).length, 1)
  // 이전 기간 잇기는 기간을 맞는 것으로 본다
  assert.equal(omissionDoubts(q, [lastProgress, { ...thisWaiting, period: 'previous', period_text: '' }]).length, 0)
})

test('기간 근거: 옮겨 적은 말이 기간 표현이 아니면 경고', () => {
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'last_month', period_text: '업무' }], '우리 팀 업무 몇 건?', '2026-12-04').length, 1)
  assert.equal(periodEvidenceDoubts([{ ...BASE_V2, period: 'last_month', period_text: '지난달' }], '지난달 업무 몇 건?', '2026-12-04').length, 0)
})

test('누락 신호(Codex A6 검토): 요청 하나가 두 구절을 채운 것으로 치지 않고, 이어받은 기간은 실제 날짜로 비교', () => {
  const q = '지난주 진행 업무 몇 건이고, 이번 주 진행 업무 몇 건인가요?'
  const prev = { ...BASE_V2, action: 'work', period: 'previous', status: 'progress' }
  assert.equal(omissionDoubts(q, [prev]).length, 1)
  const lastWeek = '2026-11-23~2026-11-29', thisWeek = '2026-11-30~2026-12-06'
  const last = { ...BASE_V2, action: 'work', period: 'last_week', period_text: '지난주', status: 'progress' }
  assert.equal(omissionDoubts(q, [last, prev], { inherited: () => lastWeek, today: '2026-12-04' }).length, 1)
  assert.equal(omissionDoubts(q, [last, prev], { inherited: () => thisWeek, today: '2026-12-04' }).length, 0)
})
