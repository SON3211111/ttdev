import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { query, transaction } from '../db/db.mjs'
import { clientAddress, loginLimiter } from './login-limit.mjs'
import { assistantEnabled } from './assistant-switch.mjs'
import { invalidateWorkLists } from './work-list-queries.mjs'
import { ApiError, body, text, validate } from '../lib/validation.mjs'

const derive = promisify(scrypt)
const cookieName = 'ttech_session'
const lifetime = 60 * 60 * 24 * 7
const credentials = ['email', 'password']
const invalidLogin = () => new ApiError(401, 'UNAUTHORIZED', '이메일 또는 비밀번호를 확인해 주세요.')
export const loginAttempts = loginLimiter()
// 세션과 로그인 응답에 쓰는 사용자 정보입니다. 관리자는 소속 팀이 없습니다.
const userColumns = `u.id,u.name,u.email,CASE WHEN u.managed_team_id IS NULL THEN 'MEMBER' ELSE 'LEAD' END AS role,
  u.is_admin AS isAdmin,CAST(u.is_admin|u.can_manage_org AS bit) AS canManageOrg,CAST(u.is_admin|u.can_manage_work AS bit) AS canManageWork,
  CAST(u.is_admin|u.can_manage_team_work AS bit) AS canManageTeamWork,CAST(u.is_admin|u.can_view_all_teams AS bit) AS canViewAllTeams,
  CAST(u.is_admin|u.can_view_all_meetings AS bit) AS canViewAllMeetings,CAST(u.is_admin|u.can_view_all_reports AS bit) AS canViewAllReports,
  CAST(u.is_admin|u.can_approve_reports AS bit) AS canApproveReports,
  u.title,COALESCE((SELECT j.name FROM job_titles j WHERE j.code=u.title),u.title) AS titleName,u.team_id AS membershipTeamId,u.managed_team_id AS managedTeamId,
  COALESCE(u.managed_team_id,u.team_id) AS teamId,m.name AS membershipTeamName,
  COALESCE(t.name,CASE WHEN u.title IS NULL OR u.title IN (N'대표',N'본부장') THEN N'회사' ELSE N'소속 없음' END) AS teamName,COALESCE(t.kind,'SUPPORT') AS teamKind`
const userJoin = 'team_users u LEFT JOIN teams t ON t.id=COALESCE(u.managed_team_id,u.team_id) LEFT JOIN teams m ON m.id=u.team_id'

export const issueToken = () => randomBytes(32).toString('hex')
export const tokenHash = token => createHash('sha256').update(token).digest('hex')

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const key = await derive(password, salt, 64)
  return salt + ':' + key.toString('hex')
}

export async function verifyPassword(password, encoded) {
  const [salt, key] = encoded.split(':')
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(key, 'hex'))
}

export function emailOf(value) {
  const email = text(value, 'email', 254, true).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) validate('email', '이메일 주소를 확인해 주세요.')
  return email
}

// 로그인 아이디(2026-12-14): 관리자처럼 메일이 필요 없는 계정은 이메일 대신 아이디(예: admin)를 쓸 수 있다.
// '@'가 있으면 이메일로 검사하고, 없으면 영문 소문자로 시작하는 3~32자(영문 소문자·숫자·. _ -) 아이디로 본다.
// 저장은 같은 email 칸에 한다(중복 불가). 처음 설정(관리자)과 로그인에서만 받고, 직원 계정 만들기는 이메일을 그대로 요구한다.
export function loginIdOf(value) {
  const id = text(value, 'email', 254, true).toLowerCase()
  if (id.includes('@')) return emailOf(id)
  if (!/^[a-z][a-z0-9._-]{2,31}$/.test(id)) validate('email', '이메일 또는 아이디(영문 소문자로 시작, 3~32자)를 확인해 주세요.')
  return id
}

// 새 비밀번호 최소 길이(2026-12-14 사용자 결정: 길이 제한 없음, 빈 값만 거부). 예전에는 12자였다.
export const PASSWORD_MIN = 1
export function passwordOf(value, minimum) {
  if (typeof value !== 'string' || value.length < minimum || value.length > 128) validate('password', '비밀번호 길이를 확인해 주세요.')
  return value
}

function sessionToken(request) {
  const cookie = request.headers.get('cookie') ?? ''
  return cookie.match(/(?:^|;\s*)ttech_session=([a-f0-9]{64})(?:;|$)/)?.[1]
}

function cookie(token, maxAge) {
  const secure = process.env.TEAM_SECURE_COOKIE === 'true' ? '; Secure' : ''
  return `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`
}

export async function currentUser(db, request) {
  const token = sessionToken(request)
  if (!token) return null
  const [user] = await query(db, `SELECT ${userColumns} FROM team_sessions s
    JOIN ${userJoin} ON u.id=s.user_id WHERE s.token_hash=@hash AND s.expires_at>SYSUTCDATETIME() AND u.is_active=1`, { hash: tokenHash(token) })
  return user ?? null
}

async function userById(db, id) {
  const [user] = await query(db, `SELECT ${userColumns} FROM ${userJoin} WHERE u.id=@id`, { id })
  return user
}

export async function requireUser(db, request) {
  const user = await currentUser(db, request)
  if (!user) throw new ApiError(401, 'UNAUTHORIZED', '로그인이 필요합니다.')
  return user
}

export function requireAdmin(user) {
  if (!user.isAdmin) throw new ApiError(403, 'FORBIDDEN', '관리자 권한이 필요합니다.')
}

// 관리 메뉴별 권한(2026-12-29). 관리자는 둘 다 가진다. 권한을 주고 빼는 것은 관리자만 한다(requireAdmin).
export function requireOrgManager(user) {
  if (!user.isAdmin && !user.canManageOrg) throw new ApiError(403, 'FORBIDDEN', '직원·팀 관리 권한이 필요합니다.')
}
export function requireWorkManager(user) {
  if (!user.isAdmin && !user.canManageWork) throw new ApiError(403, 'FORBIDDEN', '업무구분 관리 권한이 필요합니다.')
}

// 다른 팀을 읽기 전용으로 보는 권한은 업무·회의록·주간보고로 나뉜다(2026-12-30 사용자 결정). 관리자는 모두 가진다. 개인 업무는 어떤 권한으로도 보지 못한다.
export const canViewAll = user => !!(user.isAdmin || user.canViewAllTeams)
export const canViewMeetings = user => !!(user.isAdmin || user.canViewAllMeetings)
// 결재하는 사람은 팀마다 보고를 확인해야 하므로 주간보고 조회를 함께 갖는다(2026-12-30 사용자 결정).
export const canViewReports = user => !!(user.isAdmin || user.canViewAllReports || user.canApproveReports)
// 팀 일(서로 업무 배정·수정, 팀 주간보고 쓰기, 팀원 보고 내용 읽기)은 그 팀 구성원 누구나 동등하게 한다(2026-12-11 사용자 결정).
// 직급(대표·본부장·팀장)은 표시용이다. 관리자는 팀에 속하지 않는다. 모든 팀의 업무는 고치고 지울 수 있고(2026-12-29), 회의·보고서는 읽기만 한다(route.js teamScope).
export const canManageTeam = (user, teamId) => teamId != null && user.teamId === teamId

// 대표·본부장은 회사 전체에 각각 1명만 둘 수 있습니다. exceptId는 직급을 바꾸는 본인을 제외할 때 씁니다.
export const uniqueTitles = ['대표', '본부장']
export const isInitialAdmin = user => !!user?.isAdmin && user.title === null
export async function assertTitleAvailable(tx, title, exceptId = 0) {
  if (!uniqueTitles.includes(title)) return
  const [holder] = await query(tx, 'SELECT id FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE title=@title AND id<>@exceptId', { title, exceptId })
  if (holder) throw new ApiError(409, 'TITLE_TAKEN', `이미 ${title}이(가) 있습니다. 다른 직급을 선택해 주세요.`, 'title')
}

export function checkOrigin(request) {
  if (request.method === 'GET') return
  const origin = request.headers.get('origin')
  if (process.env.TEAM_SECURE_COOKIE === 'true') {
    if (!process.env.TEAM_ORIGIN?.startsWith('https://') || origin !== process.env.TEAM_ORIGIN ||
        request.headers.get('sec-fetch-site') === 'cross-site') {
      throw new ApiError(403, 'FORBIDDEN', '허용되지 않은 요청 출처입니다.')
    }
    return
  }
  const configured = process.env.TEAM_ORIGIN
  const allowed = [configured, new URL(request.url).origin, 'http://localhost:5173', 'http://127.0.0.1:5173']
  if (configured && URL.canParse(configured)) {
    const loopback = new URL(configured)
    if (loopback.hostname === 'localhost' || loopback.hostname === '127.0.0.1') {
      loopback.hostname = loopback.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
      allowed.push(loopback.origin)
    }
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && !allowed.includes(origin))) {
    throw new ApiError(403, 'FORBIDDEN', '허용되지 않은 요청 출처입니다.')
  }
}

function setupTokenRequired() {
  return !!process.env.TEAM_SETUP_TOKEN || process.env.TEAM_SECURE_COOKIE === 'true'
}

function checkSetupToken(input) {
  if (!setupTokenRequired()) return
  const expected = process.env.TEAM_SETUP_TOKEN
  if (!expected || typeof input !== 'string' || input.length > 256 ||
      !timingSafeEqual(Buffer.from(tokenHash(input), 'hex'), Buffer.from(tokenHash(expected), 'hex'))) {
    throw new ApiError(403, 'SETUP_TOKEN_REQUIRED', '초기 설정 키를 확인해 주세요.', 'setupToken')
  }
}

async function loginResponse(db, user, request, verifiedHash) {
  const token = issueToken()
  const previous = sessionToken(request)
  return transaction(db, async tx => {
    const [current] = await query(tx, 'SELECT password_hash FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id AND is_active=1', { id: user.id })
    if (!current || current.password_hash !== verifiedHash) throw invalidLogin()
    if (previous) await query(tx, 'DELETE FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(previous) })
    await query(tx, 'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(second,@lifetime,SYSUTCDATETIME()))', { hash: tokenHash(token), id: user.id, lifetime })
    return Response.json({ user: await userById(tx, user.id) }, { headers: { 'Set-Cookie': cookie(token, lifetime) } })
  })
}

export async function auth(db, request, action) {
  if (['invite', 'invites', 'invite-cancel', 'accept'].includes(action)) {
    throw new ApiError(410, 'INVITES_DISABLED', '관리자에게 계정 생성을 요청해 주세요.')
  }
  if (request.method === 'GET' && action === 'session') {
    // 사용자가 없는 처음 설치에서만 최초 관리자 가입을 허용합니다.
    const [{ users }] = await query(db, 'SELECT COUNT(*) AS users FROM team_users')
    const teams = users === 0 ? await query(db, 'SELECT id,name FROM teams ORDER BY sort_order,id') : undefined
    // 가입 화면에서 이미 있는 대표·본부장을 고르지 못하게 표시하도록, 사용 중인 직급만 알려줍니다(이름은 알려주지 않음).
    const takenTitles = (await query(db, "SELECT DISTINCT title FROM team_users WHERE title IN (N'대표',N'본부장')")).map(row => row.title)
    return Response.json({ user: await currentUser(db, request), setupRequired: users === 0,
      // assistant: AI 비서 켜짐 여부(assistant-switch.mjs). false면 화면이 비서 버튼·페이지를 숨긴다.
      setupTokenRequired: users === 0 && setupTokenRequired(), teams, takenTitles, assistant: assistantEnabled() })
  }
  if (request.method !== 'POST') return
  if (action === 'profile') {
    const user = await requireUser(db, request)
    const { name } = await body(request, ['name'])
    await query(db, 'UPDATE team_users SET name=@name WHERE id=@id', { name: text(name, 'name', 80, true), id: user.id })
    invalidateWorkLists(db)
    return Response.json({ user: await userById(db, user.id) })
  }
  if (action === 'logout') {
    const token = sessionToken(request)
    if (token) {
      const [session] = await query(db, 'SELECT user_id AS userId FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(token) })
      await query(db, 'DELETE FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(token) })
      // 로그아웃하면 AI 비서가 보관한 직전 결과 집합도 모두 폐기한다(로드맵 3단계).
      if (session) await query(db, "IF OBJECT_ID(N'dbo.assistant_result_sets', N'U') IS NOT NULL DELETE FROM assistant_result_sets WHERE user_id=@user", { user: session.userId })
    }
    return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie('', 0) } })
  }
  if (action === 'login') {
    const input = await body(request, credentials)
    const email = loginIdOf(input.email)
    const password = passwordOf(input.password, 1)
    const address = clientAddress(request)
    loginAttempts.check(email, address)
    const [user] = await query(db, 'SELECT id,password_hash FROM team_users WHERE email=@email AND is_active=1', { email })
    const placeholder = '0'.repeat(32) + ':' + '0'.repeat(128)
    // 실패는 check에서 이미 세었다(동시 요청도 막히게). 성공하면 succeed가 돌려준다.
    if (!await verifyPassword(password, user?.password_hash ?? placeholder) || !user) throw invalidLogin()
    loginAttempts.succeed(email, address)
    return loginResponse(db, user, request, user.password_hash)
  }
  if (action === 'password') {
    const user = await requireUser(db, request)
    const input = await body(request, ['currentPassword', 'newPassword'])
    const currentPassword = passwordOf(input.currentPassword, 1)
    const newPassword = passwordOf(input.newPassword, PASSWORD_MIN)
    if (currentPassword === newPassword) validate('newPassword', '새 비밀번호는 기존 비밀번호와 달라야 합니다.')
    const [account] = await query(db, 'SELECT password_hash FROM team_users WHERE id=@id AND is_active=1', { id: user.id })
    if (!account || !await verifyPassword(currentPassword, account.password_hash)) throw invalidLogin()
    const passwordHash = await hashPassword(newPassword)
    await transaction(db, async tx => {
      const [changed] = await query(tx, `UPDATE team_users SET password_hash=@passwordHash OUTPUT inserted.id
        WHERE id=@id AND is_active=1 AND password_hash=@previous`, { id: user.id, passwordHash, previous: account.password_hash })
      if (!changed) throw invalidLogin()
      await query(tx, 'DELETE FROM team_sessions WHERE user_id=@id', { id: user.id })
    })
    return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie('', 0) } })
  }
  if (action !== 'setup') return
  const input = await body(request, [...credentials, 'name', 'setupToken'])
  checkSetupToken(input.setupToken)
  const name = text(input.name, 'name', 80, true)
  const email = loginIdOf(input.email)
  const passwordHash = await hashPassword(passwordOf(input.password, PASSWORD_MIN))
  const user = await transaction(db, async tx => {
    const [{ users }] = await query(tx, 'SELECT COUNT(*) AS users FROM team_users WITH (UPDLOCK,HOLDLOCK)')
    if (users > 0) throw new ApiError(409, 'SETUP_COMPLETE', '이미 처음 설정을 마쳤습니다.')
    const [created] = await query(tx, `INSERT INTO team_users (email,name,password_hash,role,team_id,is_admin,title,managed_team_id)
      OUTPUT inserted.id VALUES (@email,@name,@passwordHash,'MEMBER',NULL,1,NULL,NULL)`, { email, name, passwordHash })
    return created
  })
  return loginResponse(db, user, request, passwordHash)
}
