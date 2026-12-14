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

// 2026-12-11: 팀 일은 그 팀 구성원 누구나 동등하게. 직급만으로는 권한이 없고, 팀이 없는 관리자는 조회만.
test('team members are equal in their own team; titles and admin grant no team writes', () => {
  const admin = { title: null, isAdmin: true, teamId: null }
  const lead = { title: '팀장', role: 'LEAD', isAdmin: false, teamId: 3, managedTeamId: 3 }
  const member = { title: '프로', isAdmin: false, teamId: 3 }
  assert.equal(authorization.canViewAll(admin), true)
  assert.equal(authorization.canViewAll(lead), false)
  assert.equal(authorization.canManageTeam(member, 3), true)
  assert.equal(authorization.canManageTeam(lead, 3), true)
  assert.equal(authorization.canManageTeam(member, 4), false)
  assert.equal(authorization.canManageTeam(admin, 3), false)
  assert.equal(authorization.canManageTeam(member, null), false)
})

// 로그인 실패 제한(2026-12-11 개정): 통과한 시도는 미리 실패로 세고, 성공하면 succeed가 돌려주며 그 주소·계정 기록을 지운다.
// 서버처럼: 막히면(429) 기록하지 않는다. 실패 = check만, 성공 = check 뒤 succeed.
const failTimes = (limiter, n, account, ip, now) => { for (let i = 0; i < n; i++) { try { limiter.check(account, ip, now) } catch { continue } } }
const login = (limiter, account, ip, now) => { limiter.check(account, ip, now); limiter.succeed(account, ip) }

test('failed logins from one place pause that account there and resume after the window', () => {
  const limiter = loginLimiter()
  failTimes(limiter, 8, 'first@example.test', '10.0.0.1', 1000)
  assert.throws(() => limiter.check('first@example.test', '10.0.0.1', 1000), { status: 429 })
  login(limiter, 'second@example.test', '10.0.0.1', 1000)
  login(limiter, 'first@example.test', '10.0.0.1', 61000)
})

test('someone failing on purpose cannot lock the owner out from another place', () => {
  const limiter = loginLimiter()
  for (let minute = 0; minute < 10; minute++) failTimes(limiter, 30, 'lead@example.test', '10.9.9.9', 1000 + minute * 60_000)
  assert.throws(() => limiter.check('lead@example.test', '10.9.9.9', 5 * 60_000), { status: 429 })
  login(limiter, 'lead@example.test', '10.0.0.5', 5 * 60_000)
})

test('successful logins are not counted and clear earlier failures', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 50; i++) login(limiter, 'me@example.test', '10.0.0.2', 1000)
  failTimes(limiter, 7, 'me@example.test', '10.0.0.2', 1000)
  login(limiter, 'me@example.test', '10.0.0.2', 1000)
  failTimes(limiter, 7, 'me@example.test', '10.0.0.2', 1000)
  login(limiter, 'me@example.test', '10.0.0.2', 1000)
})

// 비밀번호 확인 전에 세므로, 동시에 보낸 요청도 정해진 수만 통과한다.
test('simultaneous guesses are counted before the password check finishes', () => {
  const limiter = loginLimiter()
  let passed = 0
  for (let i = 0; i < 500; i++) { try { limiter.check('rush@example.test', '10.0.0.3', 1000); passed++ } catch { /* 막힘 */ } }
  assert.equal(passed, 8)
})

test('one address hammering many accounts does not lock out everyone else', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 30; i++) failTimes(limiter, 1, `guess${i}@example.test`, '10.0.0.9', 1000)
  assert.throws(() => limiter.check('guess99@example.test', '10.0.0.9', 1000), { status: 429 })
  for (let i = 0; i < 200; i++) failTimes(limiter, 1, `staff${i}@example.test`, `10.0.1.${i}`, 1000)
})

test('an account attacked from many addresses blocks only addresses that failed on it', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 100; i++) failTimes(limiter, 1, 'target@example.test', `10.0.2.${i}`, 1000)
  assert.throws(() => limiter.check('target@example.test', '10.0.2.5', 2000), { status: 429 })
  login(limiter, 'target@example.test', '10.0.3.1', 2000)
  login(limiter, 'target@example.test', '10.0.2.5', 1000 + 3_600_000)
})

test('blocked checks do not add records', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 30; i++) failTimes(limiter, 1, `g${i}@example.test`, '10.0.0.8', 1000)
  for (let i = 0; i < 1000; i++) failTimes(limiter, 1, `r${i}@example.test`, '10.0.0.8', 1000)
  // 막힌 1000번은 기록되지 않았으므로, 1분 뒤에는 그 계정들도 바로 시도할 수 있다.
  login(limiter, 'r1@example.test', '10.0.0.8', 61_000)
})

test('client address is the last forwarded hop', () => {
  const request = headers => new Request('http://x/api', { headers })
  assert.equal(clientAddress(request({ 'x-forwarded-for': '1.1.1.1, 192.168.0.7' }), {}), '192.168.0.7')
  assert.equal(clientAddress(request({}), {}), 'direct')
})

// 2026-12-14: 운영(Windows Docker Desktop)에서는 모든 직원이 게이트웨이 주소 하나로 보인다.
// 공유 주소 모드에서는 주소를 쓰지 않아, 여러 사람이 틀려도 다른 사람의 로그인은 막히지 않고 계정 제한은 그대로다.
test('shared address mode ignores the gateway address and keeps account limits', () => {
  const request = new Request('http://x/api', { headers: { 'x-forwarded-for': '172.19.0.1' } })
  const address = clientAddress(request, { TEAM_CLIENT_ADDRESS: 'shared' })
  assert.equal(address, 'direct')
  const limiter = loginLimiter()
  for (let i = 0; i < 40; i++) failTimes(limiter, 1, `w${i}@example.test`, address, 1000)
  login(limiter, 'someone@example.test', address, 2000)
  failTimes(limiter, 8, 'typo@example.test', address, 3000)
  assert.throws(() => limiter.check('typo@example.test', address, 4000), { status: 429 })
})

test('requests without a forwarded address skip the address rule but keep the account rule', () => {
  const limiter = loginLimiter()
  for (let i = 0; i < 60; i++) failTimes(limiter, 1, `eval${i}@example.test`, 'direct', 1000)
  failTimes(limiter, 8, 'same@example.test', 'direct', 1000)
  assert.throws(() => limiter.check('same@example.test', 'direct', 1000), { status: 429 })
})

// 2026-12-14: 관리자처럼 메일이 필요 없는 계정은 아이디로 만들고 로그인한다. '@'가 있으면 이메일 검사를 그대로 한다.
test('login id accepts an email or a simple lowercase id', () => {
  const { loginIdOf } = authorization
  assert.equal(loginIdOf('Admin'), 'admin')
  assert.equal(loginIdOf('team.admin-1'), 'team.admin-1')
  assert.equal(loginIdOf('Lead@Example.test'), 'lead@example.test')
  for (const bad of ['ad', '1admin', 'admin user', 'lead@example', 'a'.repeat(33)]) {
    assert.throws(() => loginIdOf(bad), { status: 400 })
  }
})
