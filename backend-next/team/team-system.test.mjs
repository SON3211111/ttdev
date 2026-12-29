import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { backupStatus } from './backup-alert.mjs'
import { loginLimiter } from './login-limit.mjs'
import { teamSystem } from './team-system.mjs'

const call = (method, value) => new Request('http://localhost/api/team/system', { method, body: value && JSON.stringify(value) })
const refused = status => error => error.status === status
function fake(target) {
  const statements = []
  const request = () => ({ input() {}, query: async sql => { statements.push(sql); return { recordset: sql.startsWith('SELECT email') && target ? [target] : [] } } })
  return { db: { request, transaction: () => ({ request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }) }, statements }
}
const admin = { id: 1, isAdmin: true }, manager = { id: 2, canManageSystem: true }

test('system screens need the permission and only the admin resets passwords', async () => {
  const work = fake({ email: 'a@example.test', isAdmin: false })
  for (const path of [['backup'], ['accounts'], ['accounts', '5', 'sessions']]) await assert.rejects(teamSystem(work.db, call('GET'), path, { id: 3, canManageOrg: true }), refused(403))
  await assert.rejects(teamSystem(work.db, call('PUT', { password: 'x' }), ['accounts', '5', 'password'], manager), refused(403))
  assert.equal(work.statements.length, 0)
  assert.equal((await teamSystem(work.db, call('PUT', { password: 'secret-value' }), ['accounts', '5', 'password'], admin)).status, 204)
  assert.ok(work.statements.some(sql => sql.startsWith('DELETE FROM team_sessions')))
  assert.equal((await teamSystem(work.db, call('DELETE'), ['accounts', '5', 'sessions'], manager)).status, 204)
})

test('nobody manages the admin account or oneself here', async () => {
  await assert.rejects(teamSystem(fake({ email: 'admin', isAdmin: true }).db, call('DELETE'), ['accounts', '1', 'sessions'], manager), refused(403))
  await assert.rejects(teamSystem(fake().db, call('DELETE'), ['accounts', '2', 'sessions'], manager), refused(403))
  await assert.rejects(teamSystem(fake().db, call('DELETE'), ['accounts', '9', 'lock'], manager), refused(404))
})

test('locked accounts are listed with their release time and can be released', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 8; i++) limiter.check('a@example.test', 'direct', 1000)
  limiter.check('b@example.test', 'direct', 1000)
  assert.deepEqual([...limiter.locked(2000)], [['a@example.test', 61_000]])
  assert.throws(() => limiter.check('a@example.test', 'direct', 2000), refused(429))
  limiter.unlock('a@example.test')
  assert.equal(limiter.locked(2000).size, 0)
  limiter.check('a@example.test', 'direct', 2000)
})

test('backup status tells ok, failed, stale and missing apart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ttech-system-')), now = Date.parse('2026-12-29T12:00:00+09:00')
  try {
    assert.equal((await backupStatus()).state, 'off')
    assert.equal((await backupStatus(dir, now)).state, 'none')
    await writeFile(join(dir, 'last-success.txt'), '2026-12-29-023000')
    assert.deepEqual(await backupStatus(dir, now), { state: 'ok', lastSuccessAt: '2026-12-28T17:30:00.000Z', lastFailureAt: null })
    assert.equal((await backupStatus(dir, now + 86_400_000)).state, 'stale')
    await writeFile(join(dir, 'last-failure.txt'), '2026-12-29-100000')
    assert.equal((await backupStatus(dir, now)).state, 'failed')
  } finally { await rm(dir, { recursive: true }) }
})
