import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_V2 } from './assistant-llm-v2.mjs'
import { readingLabel } from './assistant-reading-choice.mjs'

const r = extra => ({ ...BASE_V2, ...extra })
test('버튼 이름은 두 번째 해석이 다른 칸만으로 만든다', () => {
  assert.equal(readingLabel(r({ action: 'report', report_target: 'content' }), r({ action: 'report', report_target: 'submitted' })), '업무보고 제출 현황 보기')
  assert.equal(readingLabel(r({ action: 'work', status: 'open' }), r({ action: 'work', status: 'waiting' })), '대기 보기')
  assert.equal(readingLabel(r({ action: 'work' }), r({ action: 'work', team: '기업부설연구소', include_companies: ['KT'] })), '기업부설연구소 · KT 보기')
  const periodText = x => x.period === 'last_week' ? '11월 23일~29일' : '이번 주'
  assert.equal(readingLabel(r({ action: 'work', period: 'this_week' }), r({ action: 'work', period: 'last_week' }), { periodText }), '11월 23일~29일 보기')
  assert.equal(readingLabel(r({ action: 'work' }), r({ action: 'work' })), null)
})
