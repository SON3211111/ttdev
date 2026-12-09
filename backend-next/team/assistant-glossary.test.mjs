// 애매한 표현 목록(assistant-glossary.mjs) 시험: 항목 모양, 기본값 버튼이 붙는 조건, 버튼 문구가 버튼 질문 경로로 바뀌는지
import test from 'node:test'
import assert from 'node:assert/strict'
import { GLOSSARY, glossarySwitches } from './assistant-glossary.mjs'
import { BASE_V2 } from './assistant-llm-v2.mjs'
import { chipRequests } from './assistant-llm-v2-answer.mjs'

test('항목마다 표현·처리(default|ask)·결정일·처리 위치가 있고 id는 겹치지 않는다', () => {
  assert.equal(new Set(GLOSSARY.map(g => g.id)).size, GLOSSARY.length)
  for (const g of GLOSSARY) {
    assert.ok(g.expression && g.default && g.decided && g.where, g.id)
    assert.ok(['default', 'ask'].includes(g.handling), g.id)
    if (g.switch) assert.equal(typeof g.applies, 'function', g.id)
  }
})

test('기간이 있는 업무 조회에만 다른 날짜 기준 버튼이 붙고, 누르면 직전 요청의 기준만 바꾼다', () => {
  const work = r => ({ ...BASE_V2, action: 'work', ...r })
  assert.deepEqual(glossarySwitches(work({ period_text: '12월', date_field: 'overlap' })), ['마감일 기준으로 다시 보기'])
  assert.deepEqual(glossarySwitches(work({ period_text: '12월', date_field: 'due', status: 'open' })), ['일정이 걸친 업무로 다시 보기'])
  assert.deepEqual(glossarySwitches(work({ date_field: 'overlap' })), [])
  assert.deepEqual(glossarySwitches(work({ period_text: '지난달', date_field: 'completed', status: 'done' })), [])
  assert.deepEqual(glossarySwitches({ ...BASE_V2, action: 'meeting', period_text: '12월' }), [])
  const previous = { v: 2, state: 'executed', requests: [{ ...work({ date_field: 'overlap', period: 'none' }), period_range: '2026-12-01~2026-12-31' }] }
  const [edited] = chipRequests('마감일 기준으로 다시 보기', previous, { arch: true })
  assert.equal(edited.date_field, 'due')
  assert.equal(edited.period, 'previous')
})
