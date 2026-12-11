import assert from 'node:assert/strict'
import test from 'node:test'
import { reportWeeks } from './team-reports.mjs'

// 주간보고 주차 목록(2026-12-11): 쿼리 순서대로 결과를 돌려주는 가짜 DB.
function fakeDb(...results) {
  const statements = []
  const db = { request: () => {
    const bindings = {}
    return { input: (name, _type, value) => { bindings[name] = value }, query: async sql => { statements.push({ sql, bindings }); return { recordset: results.shift() ?? [] } } }
  } }
  return { db, statements }
}
const rows = [
  { week: '2026-11-02', kind: 'personal', userId: 2, submittedAt: '2026-11-06T01:00:00Z' },
  { week: '2026-11-02', kind: 'personal', userId: 3, submittedAt: null },
  { week: '2026-11-02', kind: 'team', userId: 1, submittedAt: null },
  { week: '2026-11-09', kind: 'team', userId: 1, submittedAt: '2026-11-13T01:00:00Z' },
]
const members = [{ id: 1, name: '김지우 (1팀)' }, { id: 2, name: '이민준 (1팀)' }, { id: 3, name: '박서연 (1팀)' }]

test('team lead sees every week of the month newest first with submission counts and missing members', async () => {
  const { db, statements } = fakeDb(rows, members)
  const weeks = await reportWeeks(db, '2026-11', { id: 1, teamId: 7, managedTeamId: 7, role: 'LEAD' }, 7)
  assert.deepEqual(weeks.map(item => item.week), ['2026-11-23', '2026-11-16', '2026-11-09', '2026-11-02'])
  const first = weeks.at(-1)
  assert.deepEqual([first.submitted, first.total, first.missing, first.team], [1, 3, ['김지우 (1팀)', '박서연 (1팀)'], 'DRAFT'])
  assert.equal(weeks.at(-2).team, 'PUBLISHED')
  assert.deepEqual(statements[0].bindings, { team: 7, first: '2026-11-02', last: '2026-11-23' })
})

test('member sees only own report state and published team reports', async () => {
  const { db, statements } = fakeDb(rows)
  const weeks = await reportWeeks(db, '2026-11', { id: 3, teamId: 7, role: 'MEMBER' }, 7)
  const first = weeks.at(-1)
  assert.deepEqual(first, { week: '2026-11-02', current: false, mine: { submittedAt: null }, team: null })
  assert.equal(weeks.at(-2).team, 'PUBLISHED')
  assert.equal(weeks.at(-3).mine, null)
  assert.equal(statements.length, 1)
})

test('week list rejects a bad month and stops at the current week', async () => {
  await assert.rejects(reportWeeks(fakeDb().db, '2026-13', { id: 1, teamId: 7 }, 7), error => error.status === 400)
  assert.deepEqual(await reportWeeks(fakeDb().db, '2099-01', { id: 1, teamId: 7 }, 7), [])
})

test('a week belongs to the month of its Thursday', async () => {
  const weeks = await reportWeeks(fakeDb([]).db, '2026-12', { id: 3, teamId: 7 }, 7)
  assert.equal(weeks.at(-1).week, '2026-11-30')
})
