import test from 'node:test'
import assert from 'node:assert/strict'
import { slotProblems, fillSlots, conditionPhrase, slotInput } from './assistant-answer-slots.mjs'
import { workFacts } from './assistant-facts.mjs'

const today = '2026-12-04'
const plan = filters => ({ version: 1, domain: 'work', intent: 'list', scope: 'team', filters: { team: '우리팀', person: null, keyword: null, excludeKeywords: [], status: 'open', overdue: false, period: { start: '2026-11-30', end: '2026-12-06', field: 'due' }, ...filters } })
const source = (title, company, owner, due, status) => ({ title, context: '평가검증팀', excerpt: `${company} · 담당자 ${owner} · 기간 2026-11-20 ~ ${due} · ${status}` })
const result = { sources: [source('[평가] 장비 검수', 'A사', '강도윤', '2026-12-04', '진행 중'), source('[평가] 계약 갱신', 'B사', '한지민', '2026-12-11', '대기')] }
const names = { companies: ['A사', 'B사', 'KT'], people: ['강도윤', '한지민'] }
const facts = (filters = {}, r = result) => workFacts(plan(filters), r, { today })

test('자리표로 쓴 틀은 통과하고, 서버가 확정 사실로 채운다', () => {
  const t = '{조건} 업무는 {전체}예요({진행중}, {대기}). 가장 이른 마감은 {업무1}입니다. 전체 목록은 아래에 있어요.'
  assert.deepEqual(slotProblems(t, facts(), names), [])
  assert.equal(fillSlots(t, facts()), '11월 30일~12월 6일 마감 미완료 업무는 2건이에요(진행 중 1건, 대기 1건). 가장 이른 마감은 ‘[평가] 장비 검수’(마감 12월 4일, 진행 중, 담당 강도윤)입니다. 전체 목록은 아래에 있어요.'.replace('2건이에요', '2건예요'))
})

test('Codex A6 재현: 포함·제외 뒤집기, 다른 업무 날짜, 담당→작성은 자리표 밖 사실 말이라 탈락', () => {
  const f = facts({ companies: ['A사'], excludeCompanies: ['B사'] })
  assert.ok(slotProblems('A사 제외, B사 관련 업무는 {전체}입니다.', f, names).length)
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. {업무1}은 12월 11일 마감입니다.', f, names).some(p => p.includes('숫자')))
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. 한지민님이 작성한 {업무1}이 있어요.', f, names).some(p => p.includes('한지민')))
  // 포함·제외는 서버가 {조건}으로 채우므로 뒤집힐 수 없다
  assert.match(fillSlots('{조건} 업무는 {전체}예요.', f), /^‘A사’ 관련 ‘B사’ 제외 /u)
})

test('필수 자리표·최상급·판단 말', () => {
  assert.ok(slotProblems('업무는 {전체}예요.', facts(), names).some(p => p.includes('{조건}')))
  assert.ok(slotProblems('{조건} 업무가 있어요.', facts(), names).some(p => p.includes('{전체}')))
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. 가장 가까운 마감은 {업무1}입니다.', facts(), names).length)
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. 가장 이른 마감은 {업무2}입니다.', facts(), names).some(p => p.includes('최상급')))
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. 가장 늦은 마감은 {업무1}입니다.', facts(), names).some(p => p.includes('최상급')))
  assert.ok(slotProblems('{조건} 업무는 {전체}예요. {업무9}도 있어요.', facts(), names).some(p => p.includes('없는 자리표')))
  assert.ok(slotProblems('{조건} 진행 중인 업무는 {전체}예요.', facts(), names).some(p => p.includes('상태 말')))
})

test('{조건}: 본인 담당도 밝히고(사용자가 정한 범위), 우리 팀·모든 상태 기본값은 생략', () => {
  assert.equal(conditionPhrase(facts({ person: '한지민 (평가검증팀)', status: 'all', period: null }).conditions, today), '한지민님 담당')
  assert.equal(conditionPhrase(facts({ status: 'all', period: null }).conditions, today), '')
  assert.equal(fillSlots('{조건} 업무는 {전체}예요.', facts({ status: 'all', period: null })), '업무는 2건예요.')
  assert.equal(conditionPhrase(facts({ overdue: true, period: null }).conditions, today), '기한이 지난')
})

test('LLM 입력에는 이름·날짜가 없다(자리표와 건수만)', () => {
  const input = JSON.stringify(slotInput('남은 거?', facts()))
  assert.ok(!/장비|강도윤|12-04/u.test(input))
})
