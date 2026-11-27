import test from 'node:test'
import assert from 'node:assert/strict'
import { continueQuestion } from './assistant-dialogue.mjs'
import { workQuestion } from './assistant-work-query.mjs'

const today = '2026-11-26'
const question = '솔개2팀 이번주 기한초과업무는 몇건이야?'
const stale = { question: '이번달에', field: 'subject' }

test('새 업무 건수 질문에 이전 대상 확인 문장이 섞이지 않는다', () => {
  const next = continueQuestion(question, stale, today)
  assert.equal(next, question)
  const filters = workQuestion(next, null, null, today)
  assert.equal(filters.team, '솔개2팀')
  assert.equal(filters.period, 'thisWeek')
  assert.equal(filters.status, 'overdue')
  assert.equal(filters.dateField, 'due')
  assert.equal(filters.keyword, null)
})
for (const [field, q] of [
  ['team', question],
  ['subject', '이번 주 우리팀 업무 몇 개?'],
  ['subject', '지난달 완료 업무 건수'],
  ['team', '전사 회의 건수'],
  ['subject', '승인 완료 결재 몇 건'],
]) {
  test(`독립 건수 질문 보존: ${field} / ${q}`, () => {
    assert.equal(continueQuestion(q, { ...stale, field }, today), q)
  })
}
test('실제 팀 이름 답변은 기존 질문에 결합한다', () => {
  const prior = { field: 'team', question: '지난주 주간 업무보고는?' }
  assert.equal(continueQuestion('기술영업1팀', prior, today), '기술영업1팀 지난주 주간 업무보고는?')
  assert.equal(continueQuestion('기술영업 1팀?', prior, today), '기술영업 1팀? 지난주 주간 업무보고는?')
})
test('실제 대상 이름 답변은 기존 질문에 결합한다', () => {
  assert.equal(continueQuestion('삼성전자', { field: 'subject', question: '이번주 업무' }, today), '삼성전자 이번주 업무')
})
test('기간·상태·의도 추가 확인 동작 보존', () => {
  assert.equal(continueQuestion('이번 주', { field: 'period', question: '우리팀 보고서' }, today), '이번 주 우리팀 보고서')
  assert.equal(continueQuestion('완료', { field: 'status', question: '업무' }, today), '업무 완료')
  assert.equal(continueQuestion('업무', { field: 'intent', question: '솔개2팀 이번주' }, today), '솔개2팀 이번 주 업무')
})
test('이전 추가 확인이 없으면 원문을 유지한다', () => {
  assert.equal(continueQuestion(question, null, today), question)
})
