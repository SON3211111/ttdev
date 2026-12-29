import assert from 'node:assert/strict'
import test from 'node:test'
import { users } from './team-org.mjs'
import { verifyPassword } from './team-auth.mjs'

const create = value => new Request('http://localhost/api/team/users', {
  method: 'POST', body: JSON.stringify(value),
})

test('account creation and retired organization actions reject non-admin users', async () => {
  const user = { id: 1, title: '팀장', isAdmin: false, managedTeamId: 10 }
  for (const path of [[], ['lead-transfer'], ['remove-member'], ['my-membership']]) {
    await assert.rejects(users({}, create({}), path, user), { status: 403 })
  }
})

const remove = id => new Request('http://localhost/api/team/users/' + id, { method: 'DELETE' })

test('account deletion is admin-only, refuses own account, and keeps the row as an inactive 프로 with history', async () => {
  await assert.rejects(users({}, remove(2), ['2'], { id: 1, title: '팀장', isAdmin: false }), { status: 403 })
  await assert.rejects(users({}, remove(1), ['1'], { id: 1, isAdmin: true }), { status: 403 })
  const statements = []
  const tx = {
    async begin() {},
    async commit() {},
    async rollback() {},
    request() {
      return {
        input() {},
        async query(sql) {
          statements.push(sql)
          if (sql.startsWith('SELECT title,is_admin')) return { recordset: [{ title: null, isAdmin: true }] }
          if (sql.startsWith('SELECT id,title')) return { recordset: [{ id: 2, title: '팀장', teamId: 10, managedTeamId: 10, isAdmin: false, isActive: true }] }
          if (sql.startsWith('SELECT code,name FROM job_titles') || sql.startsWith('UPDATE team_users') || sql.startsWith('DELETE FROM team_sessions') || sql.startsWith('INSERT INTO team_org_history')) return { recordset: [] }
          assert.fail('Unexpected delete SQL: ' + sql)
        },
      }
    },
  }
  const result = await users({ transaction: () => tx }, remove(2), ['2'], { id: 1, isAdmin: true })
  assert.equal(result.status, 204)
  assert.ok(!statements.some(sql => /DELETE FROM team_users/i.test(sql)), '사용자 행은 지우지 않는다')
  assert.ok(statements.some(sql => sql.includes("is_active=0,title=N'프로',managed_team_id=NULL")))
  assert.ok(statements.some(sql => sql.startsWith('DELETE FROM team_sessions')))
  assert.ok(statements.some(sql => sql.startsWith('INSERT INTO team_org_history')))
})

test('administrator creates an employee with a hashed password and no admin role', async () => {
  const password = 'local-unit-test-password'
  let insert
  const tx = {
    async begin() {},
    async commit() {},
    async rollback() {},
    request() {
      const parameters = {}
      return {
        input(name, type, value) { parameters[name] = value },
        async query(sql) {
          if (sql.startsWith('SELECT is_admin')) return { recordset: [{ isAdmin: true }] }
          if (sql.includes('WHERE email=@email') || sql.includes('WHERE title=@title')) return { recordset: [] }
          if (sql.startsWith('INSERT INTO team_users')) {
            assert.match(sql, /@teamId,0,@title/)
            insert = parameters
            return { recordset: [{ id: 2 }] }
          }
          if (sql.startsWith('INSERT INTO team_org_history') || sql.startsWith('SELECT code,name FROM job_titles')) return { recordset: [] }
          if (sql.startsWith('SELECT code FROM job_titles')) return { recordset: [{ code: '본부장' }] }
          if (sql.includes('LEFT JOIN teams')) return { recordset: [{ id: 2, title: '본부장', isAdmin: false }] }
          assert.fail('Unexpected account SQL')
        },
      }
    },
  }
  const result = await users({ transaction: () => tx }, create({
    name: 'Test', email: 'unit@example.test', password, title: '본부장', teamId: null,
  }), [], { id: 1, isAdmin: true })
  assert.equal(result.status, 201)
  assert.deepEqual(await result.json(), { id: 2, title: '본부장', isAdmin: false })
  assert.equal(insert.role, 'MEMBER')
  assert.equal(insert.teamId, null)
  assert.equal(await verifyPassword(password, insert.passwordHash), true)
})
