import assert from 'node:assert/strict'
import test from 'node:test'
import { matches } from './calendar-events.mjs'

const change = work => ({ type: 'work', scope: { team: 2 }, work: { startDate: '2026-10-01', dueDate: '2026-10-10', status: 'WAITING', ...work } })
const team = { team: 2 }

test('board subscriptions also hear about overdue work from before the visible range', () => {
  // 12월 달력 범위 밖(10월 마감) 미완료 업무: 캘린더는 무시, 칸반(overdue)은 받는다.
  assert.equal(matches(team, '2026-11-30', '2027-01-10', change()), false)
  assert.equal(matches(team, '2026-11-30', '2027-01-10', change(), true), true)
  // 이미 끝난 지난 업무, 다른 팀 업무는 받지 않는다.
  assert.equal(matches(team, '2026-11-30', '2027-01-10', change({ status: 'DONE', completedDate: '2026-10-09' }), true), false)
  assert.equal(matches(team, '2026-11-30', '2027-01-10', { ...change(), scope: { team: 3 } }, true), false)
  // 오늘 완료로 바꾸면 새 상태는 완료일이 범위 안이라 받는다.
  assert.equal(matches(team, '2026-11-30', '2027-01-10', change({ status: 'DONE', completedDate: '2026-12-21' })), true)
})

test('collaboration changes reach the owner team and every collaborator team', () => {
  // 1팀 업무(주담당 1팀)에 5팀 사람이 협업자. 5팀 사람이 자기 팀 경로(scope team 5)로 고쳐도 1팀·5팀 모두 받고, 3팀은 받지 않는다.
  const work = { startDate: '2026-12-22', dueDate: '2026-12-24', status: 'WAITING', workTeamId: 1, collaborators: [{ id: 20, teamId: 5 }] }
  const byPartner = { type: 'work', scope: { team: 5 }, work }
  assert.equal(matches({ team: 1 }, '2026-12-01', '2026-12-31', byPartner), true)
  assert.equal(matches({ team: 5 }, '2026-12-01', '2026-12-31', byPartner), true)
  assert.equal(matches({ team: 3 }, '2026-12-01', '2026-12-31', byPartner), false)
  // 다른 부서 캘린더(티앤테크 > 1팀)를 보는 멤버(20)는 받고, 멤버가 아닌 사람(21)은 받지 않는다.
  assert.equal(matches({ company: true, companyTeam: 1, viewer: 20 }, '2026-12-01', '2026-12-31', byPartner), true)
  assert.equal(matches({ company: true, companyTeam: 1, viewer: 21 }, '2026-12-01', '2026-12-31', byPartner), false)
  // 주담당자(7, 1팀)가 멤버의 부서 캘린더(티앤테크 > 5팀)를 볼 때도 받는다.
  assert.equal(matches({ company: true, companyTeam: 5, viewer: 7 }, '2026-12-01', '2026-12-31', { ...byPartner, work: { ...work, assigneeId: 7 } }), true)
  // 개인 공간 변경은 팀 화면에 알리지 않는다.
  assert.equal(matches({ team: 1 }, '2026-12-01', '2026-12-31', { type: 'work', scope: { owner: 7 }, work: { ...work, workTeamId: null } }), false)
})
