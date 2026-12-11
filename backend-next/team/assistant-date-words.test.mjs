// 날짜 말 보정(2026-12-11, R2 실측): 날짜 범위 꼴, 서수 주·요일(표준 주차), 크리스마스·연말·월말, 기준 시점·기간 아닌 말, 날짜만 든 검색어
import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalPeriod, periodEvidenceDoubts, periodTextRange } from './assistant-canonical.mjs'
import { dateKeywordToPeriod } from './assistant-llm-v2-answer.mjs'

const today = '2026-12-04' // 금요일
const range = text => periodTextRange(text, today)
const period = (request, question, context = null) => canonicalPeriod(request, { today, context, question }).range

test('‘7~11일’은 7일부터 11일까지다(앞 숫자를 버리지 않는다). ‘3~4일 안에’는 날짜 범위가 아니다', () => {
  assert.deepEqual(range('12월 7~11일'), { start: '2026-12-07', end: '2026-12-11' })
  assert.deepEqual(range('7~11일'), { start: '2026-12-07', end: '2026-12-11' })
  assert.notDeepEqual(range('3~4일 안에'), { start: '2026-12-03', end: '2026-12-04' })
})

test('주 말 없는 요일 범위는 두 요일을 같은 주로 본다', () => {
  assert.deepEqual(range('월요일부터 수요일까지'), { start: '2026-12-07', end: '2026-12-09' })
  assert.deepEqual(range('금요일부터 화요일까지'), { start: '2026-12-04', end: '2026-12-08' })
})

test('서수 주는 월~일, 목요일이 든 달의 주로 센다', () => {
  assert.deepEqual(range('12월 둘째 주'), { start: '2026-12-07', end: '2026-12-13' })
  assert.deepEqual(range('11월 첫째 주'), { start: '2026-11-02', end: '2026-11-08' })
  assert.deepEqual(range('11월 마지막 주'), { start: '2026-11-23', end: '2026-11-29' })
})

test('서수 요일, 그 요일이 든 주, 요일 범위', () => {
  assert.deepEqual(range('11월 마지막 금요일'), { start: '2026-11-27', end: '2026-11-27' })
  assert.deepEqual(range('11월 둘째 월요일 시작한 주'), { start: '2026-11-09', end: '2026-11-15' })
  assert.deepEqual(range('10월 마지막 월요일 주차'), { start: '2026-10-26', end: '2026-11-01' })
  assert.deepEqual(range('11월 마지막 월요일부터 금요일까지'), { start: '2026-11-30', end: '2026-12-04' })
  assert.deepEqual(range('11월 마지막 월~금'), { start: '2026-11-30', end: '2026-12-04' })
})

test('크리스마스·연말까지·월말까지. 경계 없는 ‘연말’은 계산하지 않는다(되묻기)', () => {
  assert.deepEqual(range('크리스마스'), { start: '2026-12-25', end: '2026-12-25' })
  assert.deepEqual(range('크리스마스 지나고 연말까지'), { start: '2026-12-26', end: '2026-12-31' })
  assert.deepEqual(range('크리스마스 다음 날부터 월말까지'), { start: '2026-12-26', end: '2026-12-31' })
  assert.equal(range('연말'), null)
})

test('근거 말이 ‘연말’뿐이면 질문에서 바로 붙은 시작 말·경계말을 함께 읽는다', () => {
  assert.deepEqual(period({ action: 'work', period_text: '연말', period: 'none', date_field: 'due' }, '크리스마스 지나고 연말까지 마감인 대한항공 일은 아직 대기야?'),
    { start: '2026-12-26', end: '2026-12-31' })
})

test('‘오늘 기준으로’의 오늘은 기간이 아니다', () => {
  assert.equal(period({ action: 'work', period_text: '오늘', period: 'today' }, '오늘 기준으로 문태오한테 남아 있는 대한항공 건 몇 개'), null)
  assert.deepEqual(period({ action: 'work', period_text: '오늘', period: 'today' }, '오늘 마감인 업무'), { start: today, end: today })
})

test('날짜 단위가 없는 말(‘지난’)은 기간으로 쓰지 않고, 기간 없이 찾았다고 밝힌다', () => {
  assert.equal(period({ action: 'work', period_text: '지난', period: 'last_month', date_field: 'due' }, '셀트리온 대기 업무, 지난 마감 건도 넣어'), null)
  assert.deepEqual(periodEvidenceDoubts([{ period_text: '지난', period: 'last_month' }], '셀트리온 대기 업무, 지난 마감 건도 넣어', today),
    ['‘지난’은 기간을 나타내는 말이 아니어서 기간 조건 없이 찾았어요.'])
})

test('달 없는 날짜 범위가 오늘 뒤이고 이미 있는 기록을 물으면 지난달로 본다', () => {
  assert.deepEqual(period({ action: 'meeting', period_text: '24일부터 27일까지', period: 'none' }, '24일부터 27일까지 일일회의 몇 건이야'),
    { start: '2026-11-24', end: '2026-11-27' })
  assert.deepEqual(period({ action: 'meeting', period_text: '23일~29일', period: 'none' }, '23일~29일 회의록'), { start: '2026-11-23', end: '2026-11-29' })
  assert.deepEqual(period({ action: 'work', period_text: '7~11일', period: 'none', date_field: 'due' }, '7~11일 마감 업무'), { start: '2026-12-07', end: '2026-12-11' })
})

test('날짜만 든 검색어는 기간 말이 비었을 때 기간 말로 옮긴다', () => {
  assert.deepEqual(dateKeywordToPeriod([{ action: 'meeting', keyword: '27일', period_text: '', period: 'none' }]),
    [{ action: 'meeting', keyword: '', period_text: '27일', period: 'none' }])
  const kept = [{ action: 'meeting', keyword: '27일', period_text: '지난주', period: 'last_week' }, { action: 'work', keyword: '협의', period_text: '', period: 'none' }]
  assert.deepEqual(dateKeywordToPeriod(kept), kept)
})
