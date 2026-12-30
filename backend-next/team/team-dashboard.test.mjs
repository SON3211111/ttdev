import assert from 'node:assert/strict'
import test from 'node:test'
import { companyOverview, dashboardPeriod, teamOverview, trendWeeks, weekBounds } from './team-dashboard.mjs'

test('week runs Monday to Sunday like weekly reports', () => {
  assert.deepEqual(weekBounds('2026-12-11'), { today: '2026-12-11', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
  assert.deepEqual(weekBounds('2026-12-13'), { today: '2026-12-13', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
  assert.deepEqual(weekBounds('2026-12-07'), { today: '2026-12-07', weekStart: '2026-12-07', weekEnd: '2026-12-13' })
})

// 질문 순서대로 결과를 돌려주는 가짜 DB(구성원, 담당자별, 오래된 지연, 보고 제출).
function fakeDb(collaborators = [], shared = 0) {
  const statements = [], inputs = []
  const answers = [
    [{ id: 1, name: '팀장', lead: 1 }, { id: 2, name: '팀원' }],
    [{ userId: 1, name: '팀장', inProgress: 2, waiting: 1, overdue: 1, dueThisWeek: 0, doneThisWeek: 3 },
      { userId: 9, name: '떠난 사람', inProgress: 0, waiting: 1, overdue: 1, dueThisWeek: 0, doneThisWeek: 0 }],
    [], [{ userId: 2 }],
    [{ kind: 'due', week: '2026-12-07', n: 4 }, { kind: 'done', week: '2026-12-07', n: 3 }, { kind: 'done', week: '2026-10-19', n: 2 }],
  ]
  const db = { request: () => { const bound = {}; return {
    input: (name, ...value) => { bound[name] = value.at(-1) }, query: async sql => { statements.push(sql); inputs.push(bound); return { recordset: /JOIN team_work_collaborators c ON c\.work_id=w\.id/u.test(sql) ? collaborators
      : /COUNT\(\*\) AS n FROM team_work/u.test(sql) ? [{ n: shared }] : /FROM team_users\s+WHERE is_active/u.test(sql) ? answers[0]
      : /GROUP BY w\.assignee_id/u.test(sql) ? answers[1] : /TOP \(5\)/u.test(sql) ? answers[2] : /CROSS APPLY/u.test(sql) ? answers[4] : answers[3] } },
  } } }
  return { db, statements, inputs }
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
  assert.deepEqual(body.trend[0], { weekStart: '2026-10-19', due: 0, done: 2, overdue: 0 })
  assert.deepEqual(body.trend[7], { weekStart: '2026-12-07', due: 4, done: 3, overdue: 0 })
  assert.deepEqual(body.trend[3], { weekStart: '2026-11-09', due: 0, done: 0, overdue: 0 })
  assert.match(statements.find(sql => /CROSS APPLY/u.test(sql)), /'19000101'/u)
})

// 2026-12-21 멤버: 팀원별 숫자에는 멤버로 참여한 업무도 더하고(따로 알림), 팀 합계는 주담당 팀 기준 그대로.
test('member work adds to each person but not to team totals', async () => {
  const joined = [{ userId: 2, inProgress: 1, waiting: 0, overdue: 1, dueThisWeek: 1, doneThisWeek: 0, memberOpen: 1 }]
  const body = await (await teamOverview(fakeDb(joined, 3).db, { id: 1, managedTeamId: 4 }, 4, '2026-12-11')).json()
  const member = body.members.find(row => row.id === 2)
  assert.deepEqual([member.inProgress, member.overdue, member.memberOpen, member.memberOverdue], [1, 1, 1, 1])
  assert.deepEqual(body.totals, { inProgress: 2, waiting: 2, overdue: 2, dueThisWeek: 0, doneThisWeek: 3 })
  assert.equal(body.shared, 3)
})

// 2026-12-21: 대시보드는 월 기준(기본 이번 달), 다른 달·전체도 고른다. 기간이 없으면 예전 주 기준(칸반 '이번 주 현황').
test('dashboard period accepts a month or all, nothing else', () => {
  assert.equal(dashboardPeriod(new URLSearchParams()), undefined)
  assert.deepEqual(dashboardPeriod(new URLSearchParams('month=2026-11')), { month: '2026-11' })
  assert.deepEqual(dashboardPeriod(new URLSearchParams('month=all')), { all: true })
  for (const bad of ['month=2026-13', 'month=26-11', 'month=2026-11&x=1', 'x=1', 'month=1999-01']) assert.throws(() => dashboardPeriod(new URLSearchParams(bad)))
})

test('month dashboard counts by month, shows weeks of that month, and reports only this month', async () => {
  const { db, statements } = fakeDb()
  const past = await (await teamOverview(db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21', { month: '2026-11' })).json()
  assert.equal(past.period, '2026-11')
  assert.deepEqual([past.periodStart, past.periodEnd], ['2026-11-01', '2026-11-30'])
  assert.deepEqual(past.trend.map(week => week.weekStart), ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'])
  assert.equal(past.reports, null)
  assert.deepEqual(Object.keys(past.totals), ['inProgress', 'waiting', 'overdue', 'due', 'done'])
  assert.ok(statements.some(sql => /w\.start_date<=@periodEnd AND w\.due_date>=@periodStart/u.test(sql)))
  const current = await (await teamOverview(fakeDb().db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21', { month: '2026-12' })).json()
  assert.notEqual(current.reports, null)
  const all = await (await teamOverview(fakeDb().db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21', { all: true })).json()
  assert.equal(all.trendUnit, 'month')
  assert.equal(all.trend.length, 12)
  assert.deepEqual([all.trend[0].weekStart, all.trend[11].weekStart], ['2026-01-01', '2026-12-01'])
  assert.equal(all.reports, null)
})

// 2026-12-30: 추이는 고른 달의 날짜만 세고(카드와 같은 범위), 그 주 마감 중 기한 초과도 함께 보낸다.
test('month trend counts only days of that month and reports overdue per week', async () => {
  const { db, statements, inputs } = fakeDb()
  await teamOverview(db, { id: 1, managedTeamId: 4 }, 4, '2026-12-30', { month: '2026-11' })
  const index = statements.findIndex(sql => /CROSS APPLY/u.test(sql))
  assert.match(statements[index], /'overdue',CASE WHEN w\.status<>'DONE' AND w\.due_date<@today THEN w\.due_date END/u)
  assert.deepEqual([inputs[index].trendStart, inputs[index].trendEnd], ['2026-11-01', '2026-11-30'])
})

// 2026-12-21: 흐름 통계(기한 준수율·들어온/끝낸 업무)는 월·전체 보기에서만, 달이면 앞 달도 같이.
test('month dashboard adds on-time rate and created vs done, with the previous month', async () => {
  const { db, statements } = fakeDb()
  const body = await (await teamOverview(db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21', { month: '2026-12' })).json()
  const sql = statements.find(text => /AS lateDays/u.test(text))
  assert.match(sql, /AS prevonTime/u)
  assert.match(sql, /DATEADD\(hour,9,w\.created_at\)/u)
  assert.deepEqual(Object.keys(body.insight), ['current', 'previous'])
  assert.deepEqual(Object.keys(body.insight.current), ['done', 'onTime', 'onTimeRate', 'lateDays', 'created'])
  const all = await (await teamOverview(fakeDb().db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21', { all: true })).json()
  assert.equal(all.insight.previous, null)
  const week = await (await teamOverview(fakeDb().db, { id: 1, managedTeamId: 4 }, 4, '2026-12-21')).json()
  assert.equal(week.insight, null)
})
