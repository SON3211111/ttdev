import assert from 'node:assert/strict'
import test from 'node:test'
import { users, teams } from './team-org.mjs'
import { assertCategories, workCategories } from './work-categories.mjs'

const call = (method, value) => new Request('http://localhost/api/team/x', { method, body: value && JSON.stringify(value) })
const manager = { id: 2, isAdmin: false, canManageWork: true }
const admin = { id: 1, isAdmin: true }

function fake(answer) {
  const statements = []
  const request = () => {
    const bindings = {}
    return { input: (name, _type, value) => { bindings[name] = value },
      query: async sql => { statements.push({ sql, bindings }); return { recordset: answer(sql, bindings) ?? [] } } }
  }
  const tx = { request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }
  return { db: { request, transaction: () => tx }, statements }
}

test('everyone reads categories but only work managers change them', async () => {
  const { db } = fake(() => [{ code: 'QUOTE', name: '견적', isSystem: true, defaultKinds: 'SALES,DEV' }])
  const plain = { id: 3, isAdmin: false, canManageOrg: true }
  assert.deepEqual(await (await workCategories(db, call('GET'), [], plain)).json(), [{ code: 'QUOTE', name: '견적', isSystem: true, defaultKinds: ['SALES', 'DEV'] }])
  for (const [method, path] of [['GET', ['manage']], ['POST', []], ['PUT', ['HR']], ['DELETE', ['HR']]]) {
    await assert.rejects(workCategories(db, call(method, method === 'GET' ? undefined : {}), path, plain), { status: 403 })
  }
})

test('built-in and used categories are not deleted, unused ones are', async () => {
  const run = async (isSystem, count) => {
    const { db, statements } = fake(sql => sql.includes('XLOCK') ? [{ isSystem }] : sql.includes('AS count') ? [{ count }] : [])
    const result = await workCategories(db, call('DELETE'), ['C1'], manager).catch(error => error)
    return [result.code ?? result.status, statements.some(({ sql }) => sql.startsWith('DELETE'))]
  }
  assert.deepEqual(await run(true, 0), ['CATEGORY_PROTECTED', false])
  assert.deepEqual(await run(false, 3), ['CATEGORY_IN_USE', false])
  assert.deepEqual(await run(false, 0), [204, true])
})

test('category input is validated and duplicate names are refused', async () => {
  const good = { name: '교육', groupName: '공통', color: '#112233' }
  const { db } = fake(sql => sql.includes('AS total') ? [{ total: 11, sortOrder: 120 }] : sql.includes('name=@name') ? [{ code: 'HR' }] : [])
  await assert.rejects(workCategories(db, call('POST', { ...good, color: 'red;x' }), [], manager), { status: 400, field: 'color' })
  await assert.rejects(workCategories(db, call('POST', { ...good, name: ' ' }), [], manager), { status: 400, field: 'name' })
  await assert.rejects(workCategories(db, call('POST', good), [], manager), { status: 400, field: 'name' })
  const full = fake(sql => sql.includes('AS total') ? [{ total: 30, sortOrder: 310 }] : [])
  await assert.rejects(workCategories(full.db, call('POST', good), [], manager), { status: 409, code: 'CATEGORY_LIMIT' })
})

test('unknown or malformed codes are refused before saving work', async () => {
  const { db, statements } = fake(() => [{ code: 'QUOTE' }])
  assert.equal(await assertCategories(db, ['QUOTE']), true)
  assert.equal(await assertCategories(db, ['QUOTE', 'LOST']), false)
  const before = statements.length
  assert.equal(await assertCategories(db, ["A','B"]), false)
  assert.equal(await assertCategories(db, [{}]), false)
  assert.equal(statements.length, before)
})

test('only the administrator grants permissions; an org manager cannot pass them on or edit the administrator', async () => {
  const org = { id: 2, isAdmin: false, canManageOrg: true }
  const grant = { canManageOrg: true, canManageWork: false }
  await assert.rejects(users({}, call('PUT', grant), ['5', 'permissions'], org), { status: 403 })
  await assert.rejects(users({}, call('PUT', grant), ['1', 'permissions'], admin), { status: 403, code: 'SELF_MANAGEMENT' })
  const target = isAdmin => fake(sql => sql.startsWith('SELECT title,is_admin') ? [{ isAdmin: true }]
    : sql.startsWith('SELECT id,title') ? [{ id: 5, isAdmin, isActive: true, canManageOrg: false, canManageWork: false, canManageTeamWork: false, canViewAllTeams: true }] : [])
  const { db, statements } = target(false)
  assert.equal((await users(db, call('PUT', grant), ['5', 'permissions'], admin)).status, 204)
  const update = statements.find(({ sql }) => sql.startsWith('UPDATE team_users'))
  assert.match(update.sql, /SET can_manage_org=@canManageOrg,can_manage_work=@canManageWork WHERE/u)
  assert.deepEqual([update.bindings.canManageOrg, update.bindings.canManageWork], [1, 0])
  const history = statements.find(({ sql }) => sql.startsWith('INSERT INTO team_org_history'))
  assert.deepEqual(JSON.parse(history.bindings.changes), { canManageOrg: { before: false, after: true } })
  // 보낸 권한만 바뀐다
  const work = target(false)
  await users(work.db, call('PUT', { canManageTeamWork: true, canViewAllTeams: false }), ['5', 'permissions'], admin)
  assert.match(work.statements.find(({ sql }) => sql.startsWith('UPDATE team_users')).sql, /SET can_manage_team_work=@canManageTeamWork,can_view_all_teams=@canViewAllTeams WHERE/u)
  assert.deepEqual(JSON.parse(work.statements.find(({ sql }) => sql.startsWith('INSERT INTO team_org_history')).bindings.changes),
    { canManageTeamWork: { before: false, after: true }, canViewAllTeams: { before: true, after: false } })
  for (const bad of [{}, { isAdmin: true }]) await assert.rejects(users(db, call('PUT', bad), ['5', 'permissions'], admin), { status: 400 })
  await assert.rejects(users(target(true).db, call('PUT', grant), ['5', 'permissions'], admin), { status: 403 })
  await assert.rejects(users(db, call('PUT', { canManageOrg: 1, canManageWork: false }), ['5', 'permissions'], admin), { status: 400 })
})

test('only the administrator resets a password, which signs the person out and is recorded without its value', async () => {
  const target = isAdmin => fake(sql => sql.startsWith('SELECT title,is_admin') ? [{ isAdmin: true }]
    : sql.startsWith('SELECT id,title') ? [{ id: 5, isAdmin, isActive: true }] : sql.includes('OUTPUT inserted.email') ? [{ email: 'a@example.test' }] : [])
  const reset = { password: 'fresh-secret' }
  await assert.rejects(users({}, call('PUT', reset), ['5', 'password'], { id: 2, isAdmin: false, canManageOrg: true }), { status: 403 })
  await assert.rejects(users(target(true).db, call('PUT', reset), ['5', 'password'], admin), { status: 403 })
  const { db, statements } = target(false)
  await assert.rejects(users(db, call('PUT', {}), ['5', 'password'], admin), { status: 400 })
  assert.equal((await users(db, call('PUT', reset), ['5', 'password'], admin)).status, 204)
  assert.ok(statements.some(({ sql }) => sql.startsWith('DELETE FROM team_sessions')))
  const history = statements.find(({ sql }) => sql.startsWith('INSERT INTO team_org_history')).bindings.changes
  assert.deepEqual(JSON.parse(history), { password: { before: '이전 비밀번호', after: '재설정' } })
  assert.ok(!JSON.stringify(statements).includes('fresh-secret'))
})

test('a team is deleted only when it has no members or records', async () => {
  const org = { id: 2, canManageOrg: true }
  const none = { members: 0, works: 0, meetings: 0, reports: 0, invites: 0 }
  const run = async used => {
    const { db, statements } = fake(sql => sql.includes('XLOCK') ? [{ id: 9 }] : sql.includes('AS members') ? [used] : [])
    const result = await teams(db, call('DELETE'), ['9'], org).catch(error => error)
    return [result.code ?? result.status, statements.some(({ sql }) => sql.startsWith('DELETE FROM teams'))]
  }
  for (const key of Object.keys(none)) assert.deepEqual(await run({ ...none, [key]: 1 }), ['TEAM_IN_USE', false])
  assert.deepEqual(await run(none), [204, true])
  await assert.rejects(teams({}, call('DELETE'), ['9'], { id: 3, canManageWork: true }), { status: 403 })
})

test('an org manager sees every team without work counts; others are refused', async () => {
  const { db } = fake(() => [{ id: 1, name: 'A', kind: 'DEV', location: 'x', leadName: null, memberCount: 2, todayCount: 4, overdueCount: 5 }])
  const rows = await (await teams(db, call('GET'), ['manage'], { id: 2, canManageOrg: true })).json()
  assert.deepEqual(rows, [{ id: 1, name: 'A', kind: 'DEV', location: 'x', leadName: null, memberCount: 2 }])
  await assert.rejects(teams(db, call('GET'), ['manage'], { id: 2, canManageWork: true }), { status: 403 })
})
