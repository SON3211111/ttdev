import test from 'node:test'
import assert from 'node:assert/strict'
import { koreanDates, parsePeriodText } from './assistant-llm-path.mjs'
import { periodEvidenceDoubts } from './assistant-canonical.mjs'

test('영어 날짜를 한국어 날짜로 바꾼다', () => {
  assert.equal(koreanDates('Nov 27 이후 마감 업무'), '11월 27일 이후 마감 업무')
  assert.equal(koreanDates('nov 27부터'), '11월 27일부터')
  assert.equal(koreanDates('November 27th, 2025 회의록'), '2025년 11월 27일 회의록')
  assert.equal(koreanDates('27 Nov 업무보고'), '11월 27일 업무보고')
  assert.equal(koreanDates('Dec 1-5 업무'), '12월 1일~5일 업무')
  assert.equal(koreanDates('Dec 1~Dec 5 업무'), '12월 1일~12월 5일 업무')
  assert.equal(koreanDates('Nov 회의록'), '11월 회의록')
  assert.equal(koreanDates('Sept 3 업무'), '9월 3일 업무')
})

test('빗금 날짜를 한국어 날짜로 바꾸고, 날짜가 아닌 빗금은 그대로 둔다', () => {
  assert.equal(koreanDates('10/19 주 영업팀 업무보고'), '10월 19일 주 영업팀 업무보고')
  assert.equal(koreanDates('2026/10/19 회의'), '2026년 10월 19일 회의')
  assert.equal(koreanDates('A/S 업무'), 'A/S 업무')
  assert.equal(koreanDates('v2/3 버전'), 'v2/3 버전')
  assert.equal(koreanDates('13/40 진행'), '13/40 진행')
  assert.equal(koreanDates('may 확인'), 'may 확인')
})

test('바꾼 문장에서 기간을 계산하고, 모델이 한국어로 옮겨 적은 기간에 헛경고를 내지 않는다', () => {
  const today = '2026-12-10'
  const nov = koreanDates('Nov 27부터 마감 업무')
  assert.deepEqual(parsePeriodText('11월 27일부터', today, nov, { nearest: true }), { start: '2026-11-27' })
  assert.deepEqual(periodEvidenceDoubts([{ period_text: '10월 19일 주' }], koreanDates('10/19 주 영업팀 업무보고 안 낸 사람'), today), [])
})
