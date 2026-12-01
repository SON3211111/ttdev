import assert from 'node:assert/strict'
import test from 'node:test'
import { deadlineNotPassed } from './assistant-slots.mjs'
import { validateQueryPlan, QueryPlanError } from './assistant-query-plan.mjs'
import { workFiltersFromFrame, contentWord } from './assistant-frame.mjs'
import { filtersFromWorkPlan, workPlanFromFilters } from './assistant-work-plan.mjs'
import { asksAssignee, coverageOf } from './assistant-coverage.mjs'
import { workLead } from './assistant-agent.mjs'

test('기한 부정 표현은 기한 초과의 반대 조건이다', () => {
  for (const q of ['마감이 지나지 않은 건', '마감이 안 지난 거', '기한이 남은 것', '기한 내 업무', '기한 초과 아닌 것', '지연 안 된 업무', '마감 전 업무'])
    assert.equal(deadlineNotPassed.test(q), true, q)
  for (const q of ['마감 지난 업무', '기한 초과 업무', '마감일이 다음 주인 업무', '지연된 업무', '미완료 업무'])
    assert.equal(deadlineNotPassed.test(q), false, q)
})

test('Query Plan: 기한 미도래는 기한 초과와 함께 쓸 수 없다', () => {
  const base = { version: 1, domain: 'work', intent: 'list', scope: 'team', filters: { team: '우리팀', status: 'open' } }
  assert.equal(validateQueryPlan({ ...base, filters: { ...base.filters, notOverdue: true } }).filters.notOverdue, true)
  assert.equal('notOverdue' in validateQueryPlan(base).filters, false)
  assert.throws(() => validateQueryPlan({ ...base, filters: { ...base.filters, notOverdue: true, overdue: true } }), QueryPlanError)
})

test('프레임 → 필터 → Plan → 필터: 기한 미도래가 보존되고 모델의 기한 초과 판정을 이긴다', () => {
  const frame = { scope: 'my_team', status: 'none', intent: 'list', overdue: 1, date_field: 'none', personal: 0 }
  const f = workFiltersFromFrame(frame, { notOverdue: true, words: [] }, '홍길동')
  assert.equal(f.overdue, false)
  assert.equal(f.notOverdue, true)
  assert.equal(f.status, 'open')
  const plan = workPlanFromFilters(f, { question: '우리 팀 마감 안 지난 업무', today: '2026-12-01' })
  assert.equal(plan.filters.notOverdue, true)
  assert.equal(filtersFromWorkPlan(plan).notOverdue, true)
  // 완료 업무의 “기한 내”(제때 끝냄)는 기한 미도래 조건으로 바꾸지 않는다.
  assert.equal(workFiltersFromFrame({ ...frame, status: 'done', overdue: 0 }, { notOverdue: true, words: [] }, '홍길동').notOverdue, false)
  assert.match(workLead(plan, { total: 1, byStatus: { waiting: 1 } }, '솔루션개발 2팀'), /마감이 지나지 않은 미완료 업무는 1건/u)
})

test('부정 보조 용언은 검색어 후보가 아니다', () => {
  for (const w of ['못한', '않은', '안된']) assert.equal(contentWord(w), null, w)
  assert.equal(contentWord('대시보드'), '대시보드')
})

test('담당자를 함께 달라는 요청은 결과에 담당자가 있어야 충족된다', () => {
  assert.equal(asksAssignee('마감 안 지난 거 담당자도 같이 알려줘'), true)
  assert.equal(asksAssignee('미완료 업무 알려줘'), false)
  const plain = { kind: 'assignment', answer: '미완료 업무는 1건입니다.', sources: [], workSummary: {} }
  assert.deepEqual(coverageOf('담당자도 같이 알려줘', plain).missing, ['담당자'])
  const grouped = { ...plain, answer: '미완료 업무는 1건입니다.\n· 솔루션개발 2팀 · 이민준 (1건): KT 대시보드 개선' }
  assert.equal(coverageOf('담당자도 같이 알려줘', grouped).status, 'met')
})

test('후속 병합: 기한 초과와 기한 미도래는 배타적이고, 모델이 추정한 진행 중·대기만으로 상태를 좁히지 않는다', async () => {
  const { mergeFollowup } = await import('./assistant-frame.mjs')
  const previous = { team: '우리팀', status: 'open', notOverdue: true }
  const frame = { scope: 'none', status: 'progress', intent: 'list', overdue: 1, date_field: 'none' }
  const f = mergeFollowup(previous, frame, { person: '이민준', openState: null, words: [] }, '홍길동')
  assert.equal(f.overdue, true)
  assert.equal(f.notOverdue, false)
  assert.equal(f.status, 'open')
  assert.equal(f.name, '이민준')
  assert.equal(f.team, '우리팀')
  assert.equal(mergeFollowup(previous, frame, { openState: 'progress', words: [] }, '홍길동').status, 'progress')
})
