import test from 'node:test'
import assert from 'node:assert/strict'
import { monthRange, plannerSkill, weekRange } from './assistant-planner.mjs'

test('기간 계산: 주는 월~일, 월은 말일까지', () => {
  assert.deepEqual(weekRange('2026-11-27'), ['2026-11-23', '2026-11-29'])
  assert.deepEqual(weekRange('2026-11-23'), ['2026-11-23', '2026-11-29'])
  assert.deepEqual(monthRange('2026-02-10'), ['2026-02-01', '2026-02-28'])
  assert.deepEqual(monthRange('2026-12-31'), ['2026-12-01', '2026-12-31'])
})

test('하위 기능 선택: NLU가 고른 도메인 안에서만, 등록 요청은 계획으로 바꾸지 않음', () => {
  assert.equal(plannerSkill('briefing', 'summary', '출근 브리핑 해줘'), 'briefing-morning')
  assert.equal(plannerSkill('briefing', 'summary', '퇴근 전에 오늘 정리해줘'), 'briefing-evening')
  assert.equal(plannerSkill('briefing', 'summary', '오늘 업무 계획 짜줘'), 'plan')
  assert.equal(plannerSkill('chat', 'action', '이번 주 계획 세워줘'), 'plan')
  assert.equal(plannerSkill('chat', 'action', '내일 회의 일정 잡아줘'), null)
  assert.equal(plannerSkill('report', 'summary', '우리 팀 주간 보고서 만들어줘'), 'report')
  assert.equal(plannerSkill('report', 'list', '기술영업 1팀 주간 업무보고 보여줘'), null)
  assert.equal(plannerSkill('work', 'aggregate', '우리 팀 업무량 불균형 있어?'), 'workload')
  assert.equal(plannerSkill('work', 'list', '지연 위험 업무 알려줘'), 'risk')
  assert.equal(plannerSkill('work', 'list', '이번 주 마감 업무'), null)
  assert.equal(plannerSkill('meeting', 'list', '회의 계획 알려줘'), null)
})
