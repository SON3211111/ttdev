import assert from 'node:assert/strict'
import test from 'node:test'
import * as authorization from './team-auth.mjs'
import { hashPassword, verifyPassword, tokenHash, issueToken, auth } from './team-auth.mjs'
import { clientAddress, loginLimiter } from './login-limit.mjs'

test('데모의 같은 포트에서만 localhost와 IPv4 루프백을 같은 출처로 허용한다', t => {
  const saved = { TEAM_ORIGIN: process.env.TEAM_ORIGIN, TEAM_SECURE_COOKIE: process.env.TEAM_SECURE_COOKIE }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.TEAM_ORIGIN = 'http://localhost:15174'
  process.env.TEAM_SECURE_COOKIE = 'false'
  const check = (origin, site = 'same-origin') => authorization.checkOrigin(new Request('http://backend:8080/api/team/auth/login', {
    method: 'POST', headers: { origin, 'sec-fetch-site': site },
  }))
  assert.doesNotThrow(() => check('http://127.0.0.1:15174'))
  assert.throws(() => check('http://127.0.0.1:15175'), { status: 403 })
  assert.throws(() => check('http://127.0.0.1:15174', 'cross-site'), { status: 403 })
  assert.throws(() => check('http://localhost.example:15174'), { status: 403 })
})

test('password hashes are salted and verify only the original password', async () => {
  const password = 'local-test-password'
  const encoded = await hashPassword(password)
  assert.notEqual(await hashPassword(password), encoded)
  assert.equal(await verifyPassword(password, encoded), true)
  assert.equal(await verifyPassword('other-password', encoded), false)
})

test('invitation and session tokens can be stored without storing their plaintext', () => {
  const token = issueToken()
  assert.match(token, /^[a-f0-9]{64}$/)
  assert.notEqual(tokenHash(token), token)
  assert.notEqual(token, issueToken())
})

test('invitation acceptance and issuance are disabled', async () => {
  for (const action of ['accept', 'invite', 'invites', 'invite-cancel']) {
    await assert.rejects(auth({}, {}, action), { status: 410, code: 'INVITES_DISABLED' })
  }
})

test('company scope and team management are independent', () => {
  const director = { title: '본부장', isAdmin: true, managedTeamId: 2 }
  const lead = { title: '팀장', role: 'LEAD', isAdmin: false, managedTeamId: 3 }
  assert.equal(authorization.canViewAll(director), true)
  assert.equal(authorization.canViewAll(lead), false)
  assert.equal(authorization.canManageTeam(director, 2), true)
  assert.equal(authorization.canManageTeam(director, 3), false)
})

test('login attempts pause per account and resume after the window', () => {
  const check = loginLimiter()
  for (let i = 0; i < 8; i++) check('first@example.test', '10.0.0.1', 1000)
  assert.throws(() => check('first@example.test', '10.0.0.2', 1000), { status: 429 })
  check('second@example.test', '10.0.0.1', 1000)
  check('first@example.test', '10.0.0.1', 61000)
})

test('one address hammering many accounts does not lock out everyone else', () => {
  const check = loginLimiter()
  for (let i = 0; i < 30; i++) check(`guess${i}@example.test`, '10.0.0.9', 1000)
  assert.throws(() => check('guess99@example.test', '10.0.0.9', 1000), { status: 429 })
  // 다른 PC의 직원은 같은 분에도 로그인할 수 있다(예전에는 회사 전체 120번에서 모두 막혔다).
  for (let i = 0; i < 200; i++) check(`staff${i}@example.test`, `10.0.1.${i}`, 1000)
})

test('one account is capped per hour even across addresses', () => {
  const check = loginLimiter()
  for (let i = 0; i < 30; i++) check('target@example.test', `10.0.2.${i}`, 1000 + Math.floor(i / 8) * 60_000)
  assert.throws(() => check('target@example.test', '10.0.3.1', 5 * 60_000), { status: 429 })
  check('target@example.test', '10.0.3.1', 1000 + 3_600_000)
})

test('client address is the last forwarded hop', () => {
  const request = headers => new Request('http://x/api', { headers })
  assert.equal(clientAddress(request({ 'x-forwarded-for': '1.1.1.1, 192.168.0.7' })), '192.168.0.7')
  assert.equal(clientAddress(request({})), 'direct')
})

test('requests without a forwarded address skip the address rule but keep the account rule', () => {
  const check = loginLimiter()
  for (let i = 0; i < 60; i++) check(`eval${i}@example.test`, 'direct', 1000)
  for (let i = 0; i < 8; i++) check('same@example.test', 'direct', 1000)
  assert.throws(() => check('same@example.test', 'direct', 1000), { status: 429 })
})
