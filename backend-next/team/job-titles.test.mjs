import assert from 'node:assert/strict'
import test from 'node:test'
import { jobTitles } from './job-titles.mjs'
import { users } from './team-org.mjs'

const call = (method, value) => new Request('http://localhost/api/team/titles', { method, body: value && JSON.stringify(value) })
const manager = { id: 2, isAdmin: false, canManageOrg: true }

function fake(answer) {
  const statements = []
  const request = () => ({ input() {}, query: async sql => { statements.push(sql); return { recordset: answer(sql) ?? [] } } })
  const tx = { request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }
  return { db: { request, transaction: () => tx }, statements }
}

test('only org managers read or change job titles', async () => {
  for (const method of ['GET', 'POST']) await assert.rejects(jobTitles({}, call(method, method === 'POST' ? { name: '과장' } : undefined), [], { id: 3, canManageWork: true }), { status: 403 })
})

test('built-in and used titles are not deleted, unused ones are', async () => {
  const run = async (isSystem, count) => {
    const { db, statements } = fake(sql => sql.includes('XLOCK') ? [{ isSystem }] : sql.includes('COUNT(*)') ? [{ count }] : [])
    const result = await jobTitles(db, call('DELETE'), ['T1'], manager).catch(error => error)
    return [result.code ?? result.status, statements.some(sql => sql.startsWith('DELETE FROM job_titles'))]
  }
  assert.deepEqual(await run(true, 0), ['TITLE_PROTECTED', false])
  assert.deepEqual(await run(false, 2), ['TITLE_IN_USE', false])
  assert.deepEqual(await run(false, 0), [204, true])
})

test('built-in titles are renamed by an encoded code', async () => {
  const { db, statements } = fake(sql => sql.startsWith('UPDATE job_titles') ? [{ code: '프로' }] : sql.startsWith('SELECT j.code') ? [{ code: '프로', name: '매니저', isSystem: 1, usageCount: 3 }] : [])
  const result = await jobTitles(db, call('PUT', { name: '매니저' }), [encodeURIComponent('프로')], manager)
  assert.deepEqual(await result.json(), { code: '프로', name: '매니저', isSystem: true, usageCount: 3 })
  assert.ok(statements.some(sql => sql.startsWith('UPDATE job_titles SET name=@name')))
})

test('an account cannot get a title that is not in the table', async () => {
  const { db, statements } = fake(sql => sql.startsWith('SELECT is_admin') ? [{ isAdmin: true }] : [])
  await assert.rejects(users(db, call('POST', { name: 'A', email: 'a@example.test', password: 'local-unit-test-password', title: '없는직급', teamId: null }), [], { id: 1, isAdmin: true }), { status: 400 })
  assert.ok(!statements.some(sql => sql.startsWith('INSERT INTO team_users')))
})
