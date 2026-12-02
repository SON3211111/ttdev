import assert from 'node:assert/strict'
import test from 'node:test'
import { previousResultReference } from './assistant-frame.mjs'

test('직전 결과 전체 참조: 새 조건 없이 직전 조회 집합을 가리키는 표현(F05)', () => {
  for (const q of ['방금 찾은 업무 원문 전부 보여줘', '아까 조회한 거 다 보여줘', '방금 나온 업무들 전부', '앞에서 찾은 결과 전체 다시 보여줘',
    '그 업무들 전부 보여줘', '방금 본 업무 목록 전부 알려줘', '위에서 찾은 업무 원문 다 열어줘', '좀 전에 찾아 준 거 전부요']) {
    assert.equal(previousResultReference(q), true, q)
  }
})

test('직전 결과 참조가 아닌 것: 조건이 섞인 후속·단일 대상·새 질문', () => {
  for (const q of ['방금 찾은 업무 중 KT만 보여줘', '그중 대기는?', '그 업무 마감일 알려줘', '그 담당자 업무 전부', '우리 팀 업무 전부 보여줘',
    '방금 찾은 업무 담당자 누구야?', '전부 보여줘']) {
    assert.equal(previousResultReference(q), false, q)
  }
})

test('후속 병합: 제거와 같은 턴의 새 기간을 함께 적용하고, 담당자 전체 표현의 "다"를 인정한다', async () => {
  const { mergeFollowup, wholeAssigneeScope } = await import('./assistant-frame.mjs')
  const previous = { team: '우리팀', name: null, companies: ['KT'], period: '2026-10-08~2026-10-09', status: 'open', dateField: 'due' }
  const frame = { scope: 'none', status: 'none', overdue: 0, date_field: 'none', intent: 'list' }
  const merged = mergeFollowup(previous, frame, { person: '박서연', period: '2026-11-01~2026-11-30', statedStatus: 'open' }, null, ['keyword'])
  assert.equal(merged.period, '2026-11-01~2026-11-30')
  assert.equal(merged.name, '박서연')
  assert.equal(merged.companies, null)
  assert.equal(wholeAssigneeScope('그 담당자 미완료 업무를 다 보여줘.'), true)
  assert.equal(wholeAssigneeScope('그 담당자 미완료 업무 중 KT만 보여줘.'), false)
})
