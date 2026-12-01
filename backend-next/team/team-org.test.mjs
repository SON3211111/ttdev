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
          if (sql.startsWith('INSERT INTO team_org_history')) return { recordset: [] }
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
