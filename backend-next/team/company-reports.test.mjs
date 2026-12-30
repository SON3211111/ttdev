import assert from 'node:assert/strict'
import test from 'node:test'
import { companyReports } from './company-reports.mjs'
import { teamReports } from './team-reports.mjs'

// 주간보고 결재(2026-12-30). answers: [SQL 조각, 결과] 중 처음 맞는 것을 돌려주는 가짜 DB.
function fakeDb(...answers) {
  const statements = []
  const request = () => {
    const bindings = {}
    return { input: (name, _type, value) => { bindings[name] = value }, query: async sql => {
      statements.push({ sql, bindings })
      return { recordset: answers.find(([part]) => sql.includes(part))?.[1] ?? [] }
    } }
  }
  return { db: { request, transaction: () => ({ begin: async () => {}, commit: async () => {}, rollback: async () => {}, request }) }, statements }
}
const week = '2026-12-28', version = '00000000-0000-4000-8000-000000000001'
const call = (method, value) => new Request('http://localhost/x', { method, ...(value && { body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } }) })
const approver = { id: 5, teamId: null, canApproveReports: true }, member = { id: 3, teamId: 1, managedTeamId: null }, lead = { id: 2, teamId: 1, managedTeamId: 1 }
const teams = ['FROM teams t', [{ id: 1, name: '1팀' }, { id: 2, name: '2팀' }]]
const submitted = ["r.kind='team'", [1, 2].map(teamId => ({ teamId, name: '팀장', accomplishments: '한 일', nextPlan: '할 일', submittedAt: '2026-12-30T00:00:00Z' }))]
const draft = ['FROM company_reports c', [{ accomplishments: '종합', nextPlan: '', name: '본부장', approvedAt: null, approvedBy: null, version }]]

test('only approvers read every team report and the unapproved company report', async () => {
  const read = async user => (await companyReports(fakeDb(teams, submitted, draft).db, call('GET'), [week], user)).json()
  const all = await read(approver), own = await read(member), viewer = await read({ id: 9, teamId: null, canViewAllReports: true })
  assert.deepEqual([all.canApprove, all.report.accomplishments, all.teams.map(item => !!item.report)], [true, '종합', [true, true]])
  assert.deepEqual([own.canApprove, own.report, own.teams.map(item => [!!item.submittedAt, !!item.report])], [false, null, [[true, true], [true, false]]])
  assert.deepEqual([viewer.report, viewer.teams.every(item => item.report)], [null, true])
})

test('writing, approving and cancelling need the approval permission', async () => {
  const input = { accomplishments: '종합', nextPlan: '', approve: true, baseVersion: null }
  for (const [method, path, value] of [['PUT', [week], input], ['DELETE', [week, 'approval'], { baseVersion: version }]]) {
    await assert.rejects(companyReports(fakeDb().db, call(method, value), path, lead), error => error.status === 403)
  }
  const done = fakeDb(['FROM company_reports', []])
  assert.equal((await companyReports(done.db, call('PUT', input), [week], approver)).status, 204)
  assert.equal(done.statements.find(({ sql }) => sql.startsWith('INSERT INTO company_reports')).bindings.approve, 1)
  const approved = fakeDb(['FROM company_reports', [{ approvedAt: new Date(), version }]])
  await assert.rejects(companyReports(approved.db, call('PUT', { ...input, baseVersion: version }), [week], approver), error => error.code === 'REPORT_APPROVED')
  assert.equal((await companyReports(approved.db, call('DELETE', { baseVersion: version }), [week, 'approval'], approver)).status, 204)
  await assert.rejects(companyReports(fakeDb().db, call('PUT', { ...input, accomplishments: '' }), [week], approver), error => error.status === 400)
})

test('the team report is written by the team lead until the week is approved', async () => {
  const input = { accomplishments: '팀 보고', issues: '', nextPlan: '', submit: true, baseVersion: null }
  const put = (fake, user) => teamReports(fake.db, call('PUT', input), [week, 'team'], user, 1)
  await assert.rejects(put(fakeDb(['managed_team_id=@team AND is_active=1', [{ id: 2 }]]), member), error => error.status === 403)
  await assert.rejects(put(fakeDb(), { ...lead, teamId: 2, managedTeamId: 2 }), error => error.status === 403)
  await assert.rejects(put(fakeDb(['FROM company_reports', [{ approvedAt: new Date() }]]), lead), error => error.code === 'REPORT_APPROVED')
  const saved = ['SELECT r.user_id AS userId', [{ userId: 2, name: '팀장', snapshot: null }]]
  assert.equal((await put(fakeDb(saved), lead)).status, 200)
  assert.equal((await put(fakeDb(saved), member)).status, 200) // 팀장이 없는 팀은 구성원 누구나
})

test('the month list counts teams and shows a draft only to approvers', async () => {
  const fake = () => fakeDb(teams, ['SELECT DISTINCT', [{ week, teamId: 1 }]], ['FROM company_reports', [{ week, approvedAt: null }]]).db
  const read = async user => (await (await companyReports(fake(), new Request('http://localhost/x?month=2026-12'), [], user)).json()).find(item => item.week === week)
  const all = await read(approver), own = await read(member)
  assert.deepEqual([all.submitted, all.total, all.missing, all.draft], [1, 2, ['2팀'], true])
  assert.equal(own.draft, false)
})
