// 확인 질문에 대한 짧은 답(로드맵 3단계, 2026-12-02): 이분형 확인의 “응 맞아”는 선택 확정, 여러 선택지 질문의 “응”은 미확정,
// 명백한 새 질문은 이전 확인과 섞지 않는다. 정정 답의 앞 공백·쉼표를 떼고 바꿀 내용을 남긴다(\s 누락 수정 포함).
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePendingReply } from './assistant-agent.mjs'

const binary = { kind: 'confirm', options: [{ id: 'yes', text: '네, 이대로 조회' }, { id: 'edit', text: '아니요, 조건을 수정할게요' }] }
const multi = { kind: 'tool', options: [{ id: 'person', text: '담당자별 업무 부담' }, { id: 'date', text: '날짜별 일정 집중도' }, { id: 'both', text: '둘 다 확인' }] }

test('이분형 확인의 “응 맞아”는 예로 확정한다', () => {
  for (const reply of ['응 맞아', '네', '맞아요', 'ㅇㅇ']) assert.equal(resolvePendingReply(binary, reply).option?.id, 'yes', reply)
})

test('여러 선택지 질문의 “응”만으로는 확정하지 않는다', () => {
  for (const reply of ['응', '응 맞아', '네']) assert.equal(resolvePendingReply(multi, reply).kind, 'unclear', reply)
  assert.equal(resolvePendingReply(multi, '담당자별로').option?.id, 'person')
  assert.equal(resolvePendingReply(multi, '둘 다').option?.id, 'both')
})

test('명백한 새 질문은 이전 확인과 섞지 않는다', () => {
  for (const reply of ['우리 팀 대기 업무 몇 건이야?', '이번 주 승인된 회의록 보여줘']) assert.equal(resolvePendingReply(binary, reply).kind, 'new', reply)
})

test('정정 답은 앞 공백·쉼표를 떼고 바꿀 내용을 남긴다', () => {
  assert.deepEqual(resolvePendingReply(binary, '아니, KT만 빼줘'), { kind: 'revise', text: 'KT만 빼줘' })
  assert.deepEqual(resolvePendingReply(binary, '아니요 sk텔레콤만'), { kind: 'revise', text: 'sk텔레콤만' }) // 글자 s를 지우지 않는다
  assert.equal(resolvePendingReply(binary, '아니').kind, 'decline')
})
