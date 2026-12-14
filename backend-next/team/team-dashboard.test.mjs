import assert from 'node:assert/strict'
import test from 'node:test'
import { companyOverview, teamOverview, trendWeeks, weekBounds } from './team-dashboard.mjs'

test('week runs Monday to Sunday like weekly reports', () => {
  assert.deepEqual(weekBounds('2026-12-11'), { today: '2026-12-11', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
  assert.deepEqual(weekBounds('2026-12-13'), { today: '2026-12-13', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
  assert.deepEqual(weekBounds('2026-12-07'), { today: '2026-12-07', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
})

// 질문 순서대로 결과를 돌려주는 가짜 DB(구성원, 담당자별, 오래된 지연, 보고 제출).
function fakeDb() {
  const statements = []
  const answers = [
    [{ id: 1, name: '팀장', lead: 1 }, { id: 2, name: '팀원' }],
    [{ userId: 1, name: '팀장', inProgress: 2, waiting: 1, overdue: 1, dueThisWeek: 0, doneThisWeek: 3 },
      { userId: 9, name: '떠난 사람', inProgress: 0, waiting: 1, overdue: 1, dueThisWeek: 0, doneThisWeek: 0 }],
    [], [{ userId: 2 }],
    [{ kind: 'due', week: '2026-12-07', n: 4 }, { kind: 'done', week: '2026-12-07', n: 3 }, { kind: 'done', week: '2026-10-19', n: 2 }],
  ]
  const db = { request: () => { const index = statements.length; return {
    input: () => {}, query: async sql => { statements.push(sql); return { recordset: /FROM team_users\s+WHERE is_active/u.test(sql) ? answers[0]
      : /GROUP BY w\.assignee_id/u.test(sql) ? answers[1] : /TOP \(5\)/u.test(sql) ? answers[2] : /CROSS APPLY/u.test(sql) ? answers[4] : answers[3] } },
  } } }
  return { db, statements }
}

// 2026-12-11: 결재가 없어 결재 대기 수는 없고, 주간보고 제출 현황은 팀원도 본다.
test('team overview counts members, keeps former assignees, and shows report status to everyone', async () => {
  const lead = { id: 1, managedTeamId: 4, teamId: 4, isAdmin: false }
  const member = { id: 2, managedTeamId: null, teamId: 4, isAdmin: false }
  const body = await (await teamOverview(fakeDb().db, lead, 4, '2026-12-11')).json()
  assert.deepEqual(body.totals, { inProgress: 2, waiting: 2, overdue: 2, dueThisWeek: 0, doneThisWeek: 3 })
  assert.deepEqual(body.members.map(row => [row.name, row.overdue, !!row.former]), [['팀장', 1, false], ['팀원', 0, false], ['떠난 사람', 1, true]])
  assert.deepEqual(body.reports, { submitted: ['팀원'], missing: ['팀장'] })
  const asMember = await (await teamOverview(fakeDb().db, member, 4, '2026-12-11')).json()
  assert.deepEqual(asMember.reports, { submitted: ['팀원'], missing: ['팀장'] })
  assert.equal('pendingMeetings' in body, false)
})

test('team work counts exclude personal calendar work', async () => {
  const { db, statements } = fakeDb()
  await teamOverview(db, { id: 1, managedTeamId: 4 }, 4, '2026-12-11')
  for (const sql of statements.filter(sql => /team_work/u.test(sql))) assert.match(sql, /w\.personal_owner_id IS NULL/u)
})

test('company overview is for company admins only', async () => {
  await assert.rejects(companyOverview({}, { id: 1, isAdmin: false }), { status: 403 })
})

// 2026-12-14: 주별 추이는 이번 주 포함 최근 8주(월요일 시작), 빈 주는 0으로 채운다.
test('trend covers the last eight Monday weeks and fills empty weeks with zero', async () => {
  assert.deepEqual(trendWeeks('2026-12-07'), ['2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'])
  const { db, statements } = fakeDb()
  const body = await (await teamOverview(db, { id: 1, managedTeamId: 4 }, 4, '2026-12-11')).json()
  assert.equal(body.trend.length, 8)
  assert.deepEqual(body.trend[0], { weekStart: '2026-10-19', due: 0, done: 2 })
  assert.deepEqual(body.trend[7], { weekStart: '2026-12-07', due: 4, done: 3 })
  assert.deepEqual(body.trend[3], { weekStart: '2026-11-09', due: 0, done: 0 })
  assert.match(statements.find(sql => /CROSS APPLY/u.test(sql)), /'19000101'/u)
})
