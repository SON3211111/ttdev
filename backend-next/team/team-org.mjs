import { query, transaction } from '../db/db.mjs'
import { assertTitleAvailable, canViewAll, emailOf, hashPassword, loginAttempts, PASSWORD_MIN, passwordOf, requireAdmin, requireOrgManager } from './team-auth.mjs'
import { assertTitleExists, titleNameSql } from './job-titles.mjs'
import { ApiError, body, choice, invalid, seoulToday, text, validate } from '../lib/validation.mjs'

const kinds = ['SALES', 'DEV', 'TECH', 'SUPPORT']
const teamColumns = `t.id,t.name,t.kind,t.location,
  (SELECT name FROM team_users l WHERE l.managed_team_id=t.id AND l.is_active=1) AS leadName,
  (SELECT COUNT(*) FROM team_users m WHERE m.team_id=t.id AND m.is_active=1) AS memberCount,
  (SELECT COUNT(*) FROM team_work w WHERE w.team_id=t.id AND w.deleted_at IS NULL AND w.status<>'DONE' AND w.start_date<=@today AND w.due_date>=@today) AS todayCount,
  (SELECT COUNT(*) FROM team_work w WHERE w.team_id=t.id AND w.deleted_at IS NULL AND w.status<>'DONE' AND w.due_date<@today) AS overdueCount`

function idOf(value) {
  if (!/^\d+$/.test(String(value)) || +value < 1 || +value > 2147483647) invalid()
  return +value
}

async function teamList(db, where = '1=1', params = {}) {
  return query(db, `SELECT ${teamColumns} FROM teams t WHERE ${where} ORDER BY t.sort_order,t.id`, { ...params, today: seoulToday() })
}

// teamName이 없으면 조회 가능한 모든 부서를 돌려줍니다.
export function visibleTeamCounts(db, user, teamName, { directory = false, can = canViewAll } = {}) {
  const ownTeam = teamName === '우리팀' || teamName === '내팀'
  const match = teamName == null ? '1=1' : ownTeam ? 't.id=@team' : "REPLACE(t.name,N' ',N'')=@teamName"
  return teamList(db, `(@allTeams=1 OR t.id=@team) AND ${match}`,
    { team: user.teamId, teamName, allTeams: directory || can(user) ? 1 : 0 })
}

// '솔루션개발'처럼 이름 앞부분이 같은 부서 묶음(솔루션개발 1팀·2팀)을 공백 무시로 찾습니다.
export function visibleTeamGroup(db, user, stem, { directory = false } = {}) {
  return teamList(db, "(@allTeams=1 OR t.id=@team) AND LEFT(REPLACE(t.name,N' ',N''),LEN(@stem))=@stem",
    { team: user.teamId, stem, allTeams: directory || canViewAll(user) ? 1 : 0 })
}

// 조직 인원 집계에 포함되는 부서 미소속 활성 사용자 수.
export async function unassignedActiveCount(db) {
  const [{ count }] = await query(db, 'SELECT COUNT(*) AS count FROM team_users WHERE team_id IS NULL AND is_active=1')
  return count
}

function teamValues(input) {
  return {
    name: text(input.name, 'name', 60, true),
    kind: choice(input.kind, 'kind', kinds),
    location: text(input.location, 'location', 20, true),
  }
}

// 팀 목록은 로그인한 모든 사용자가 봅니다(화면의 팀 이름·관리자 팀 선택용). 팀 생성·수정은 조직관리 권한이 있어야 합니다.
export async function teams(db, request, path, user) {
  if (path.length === 1 && path[0] === 'calendars' && request.method === 'GET') {
    return Response.json(await query(db, 'SELECT id,name,kind FROM teams ORDER BY sort_order,id'))
  }
  if (!path.length && request.method === 'GET') {
    return Response.json(await (canViewAll(user) ? teamList(db) : teamList(db, 't.id=@team', { team: user.teamId })))
  }
  requireOrgManager(user)
  // 조직관리 화면의 팀 목록: 권한을 받은 직원에게도 전 팀을 주되, 다른 팀의 업무 건수는 뺀다.
  if (path.length === 1 && path[0] === 'manage' && request.method === 'GET') {
    return Response.json((await teamList(db)).map(({ id, name, kind, location, leadName, memberCount }) => ({ id, name, kind, location, leadName, memberCount })))
  }
  if (!path.length && request.method === 'POST') {
    const value = teamValues(await body(request, ['name', 'kind', 'location']))
    return transaction(db, async tx => {
      await uniqueName(tx, value.name)
      const [{ id }] = await query(tx, `INSERT INTO teams (name,kind,location,sort_order) OUTPUT inserted.id
        VALUES (@name,@kind,@location,(SELECT COALESCE(MAX(sort_order),0)+10 FROM teams))`, value)
      return Response.json((await teamList(tx, 't.id=@id', { id }))[0], { status: 201 })
    })
  }
  // 팀 삭제(2026-12-29): 직원이 있거나 업무(휴지통 포함)·회의록·보고서가 남은 팀은 지우지 않는다.
  if (path.length === 1 && request.method === 'DELETE') {
    const id = idOf(path[0])
    return transaction(db, async tx => {
      const [team] = await query(tx, 'SELECT id FROM teams WITH (XLOCK,HOLDLOCK) WHERE id=@id', { id })
      if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '팀을 찾을 수 없습니다.')
      const [used] = await query(tx, `SELECT
        (SELECT COUNT(*) FROM team_users WHERE is_active=1 AND (team_id=@id OR managed_team_id=@id)) AS members,
        (SELECT COUNT(*) FROM team_work WHERE team_id=@id OR company_team_id=@id) AS works,
        (SELECT COUNT(*) FROM team_meetings WHERE team_id=@id) AS meetings,
        (SELECT COUNT(*) FROM team_reports WHERE team_id=@id) AS reports,
        (SELECT COUNT(*) FROM team_invites WHERE team_id=@id) AS invites`, { id })
      const left = [['직원', used.members, '명'], ['업무(휴지통 포함)', used.works, '건'], ['회의록', used.meetings, '건'], ['보고서', used.reports, '건'], ['예전 초대', used.invites, '건']]
        .filter(([, count]) => count).map(([label, count, unit]) => `${label} ${count}${unit}`)
      if (left.length) throw new ApiError(409, 'TEAM_IN_USE', `이 팀에 ${left.join(', ')}이 있어 삭제할 수 없습니다.`)
      // 삭제한 계정(로그인 불가)의 소속만 비운다.
      await query(tx, 'UPDATE team_users SET team_id=NULL WHERE is_active=0 AND team_id=@id', { id })
      await query(tx, 'DELETE FROM teams WHERE id=@id', { id })
      return new Response(null, { status: 204 })
    })
  }
  if (path.length === 1 && request.method === 'PUT') {
    const id = idOf(path[0])
    const value = teamValues(await body(request, ['name', 'kind', 'location']))
    return transaction(db, async tx => {
      await uniqueName(tx, value.name, id)
      const [updated] = await query(tx, 'UPDATE teams SET name=@name,kind=@kind,location=@location OUTPUT inserted.id WHERE id=@id', { ...value, id })
      if (!updated) throw new ApiError(404, 'TEAM_NOT_FOUND', '팀을 찾을 수 없습니다.')
      return Response.json((await teamList(tx, 't.id=@id', { id }))[0])
    })
  }
}

async function uniqueName(tx, name, id = 0) {
  const [same] = await query(tx, 'SELECT id FROM teams WITH (UPDLOCK,HOLDLOCK) WHERE name=@name AND id<>@id', { name, id })
  if (same) validate('name', '같은 이름의 팀이 있습니다.')
}

const accountColumns = `u.id,u.name,u.email,u.is_admin AS isAdmin,u.is_active AS isActive,u.title,${titleNameSql} AS titleName,
  u.can_manage_org AS canManageOrg,u.can_manage_work AS canManageWork,u.can_manage_team_work AS canManageTeamWork,u.can_view_all_teams AS canViewAllTeams,u.can_view_all_meetings AS canViewAllMeetings,u.can_view_all_reports AS canViewAllReports,u.can_approve_reports AS canApproveReports,
  u.team_id AS teamId,COALESCE(t.name,CASE WHEN u.title IS NULL OR u.title IN (N'대표',N'본부장') THEN N'회사' ELSE N'소속 없음' END) AS teamName,u.managed_team_id AS managedTeamId`
const organizationState = 'id,title,team_id AS teamId,managed_team_id AS managedTeamId,is_admin AS isAdmin,is_active AS isActive,can_manage_org AS canManageOrg,can_manage_work AS canManageWork,can_manage_team_work AS canManageTeamWork,can_view_all_teams AS canViewAllTeams,can_view_all_meetings AS canViewAllMeetings,can_view_all_reports AS canViewAllReports,can_approve_reports AS canApproveReports'
// 직원별 권한: 요청·응답 이름 → team_users 칸. 관리자만 바꾼다.
const permissionColumns = { canManageOrg: 'can_manage_org', canManageWork: 'can_manage_work', canManageTeamWork: 'can_manage_team_work', canViewAllTeams: 'can_view_all_teams', canViewAllMeetings: 'can_view_all_meetings', canViewAllReports: 'can_view_all_reports', canApproveReports: 'can_approve_reports' }

async function recordChange(tx, actor, before, after) {
  const changes = Object.fromEntries(Object.keys(after).filter(key => after[key] !== before[key])
    .map(key => [key, { before: before[key], after: after[key] }]))
  if (!Object.keys(changes).length) return
  // 이력에는 그때의 직급 이름을 남긴다(나중에 이름을 바꾸거나 직급을 지워도 읽을 수 있게).
  if (changes.title) {
    const names = new Map((await query(tx, 'SELECT code,name FROM job_titles')).map(row => [row.code, row.name]))
    for (const side of ['before', 'after']) changes.title[side] = names.get(changes.title[side]) ?? changes.title[side]
  }
  await query(tx, 'INSERT INTO team_org_history(actor_id,target_id,changes) VALUES (@actor,@target,@changes)',
    { actor, target: before.id, changes: JSON.stringify(changes) })
}

async function organizationTarget(tx, actor, id) {
  const [manager] = await query(tx, 'SELECT title,is_admin AS isAdmin,can_manage_org AS canManageOrg FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id AND is_active=1', { id: actor })
  requireOrgManager(manager ?? {})
  const [target] = await query(tx, `SELECT ${organizationState} FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id`, { id })
  if (!target) throw new ApiError(404, 'USER_NOT_FOUND', '사용자를 찾을 수 없습니다.')
  if (target.isAdmin) throw new ApiError(403, 'INITIAL_ADMIN_PROTECTED', '관리자 계정의 직급과 상태는 변경할 수 없습니다.')
  return target
}

async function assertTeamExists(tx, teamId) {
  if (!teamId) return
  const [team] = await query(tx, 'SELECT id FROM teams WHERE id=@id', { id: teamId })
  if (!team) validate('teamId', '팀을 선택해 주세요.')
}

function accountPlacement(input) {
  // 직급이 표에 있는지는 저장하는 트랜잭션 안에서 assertTitleExists로 확인한다.
  const title = text(input.title, 'title', 10, true)
  if (input.teamId != null && !Number.isSafeInteger(input.teamId)) validate('teamId', '소속 팀을 선택해 주세요.')
  const teamId = input.teamId == null ? null : idOf(input.teamId)
  if (title === '팀장' && !teamId) validate('teamId', '팀장의 소속 팀을 선택해 주세요.')
  const role = title === '팀장' ? 'LEAD' : 'MEMBER'
  return { title, teamId, role }
}

async function createAccount(db, request, user) {
  const input = await body(request, ['name', 'email', 'password', 'title', 'teamId'])
  const placement = accountPlacement(input)
  const { title, teamId, role } = placement
  const name = text(input.name, 'name', 80, true)
  const email = emailOf(input.email)
  const passwordHash = await hashPassword(passwordOf(input.password, PASSWORD_MIN))
  const managedTeamId = role === 'LEAD' ? teamId : null
  return transaction(db, async tx => {
    const [admin] = await query(tx, 'SELECT is_admin AS isAdmin,can_manage_org AS canManageOrg FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id AND is_active=1', { id: user.id })
    requireOrgManager(admin ?? {})
    await assertTeamExists(tx, teamId)
    const [existing] = await query(tx, 'SELECT id FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE email=@email', { email })
    if (existing) throw new ApiError(409, 'ALREADY_MEMBER', '이미 사용 중이거나 삭제한 계정이 쓰던 이메일입니다.', 'email')
    await assertTitleExists(tx, title)
    await assertTitleAvailable(tx, title)
    if (managedTeamId) {
      const [lead] = await query(tx, 'SELECT id FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE managed_team_id=@teamId', { teamId })
      if (lead) throw new ApiError(409, 'LEAD_EXISTS', '이 팀에는 이미 팀장이 있습니다.', 'teamId')
    }
    const [{ id }] = await query(tx, `INSERT INTO team_users (email,name,password_hash,role,team_id,is_admin,title,managed_team_id)
      OUTPUT inserted.id VALUES (@email,@name,@passwordHash,@role,@teamId,0,@title,@managedTeamId)`,
    { ...placement, email, name, passwordHash, managedTeamId })
    await recordChange(tx, user.id, { id, title: null, teamId: null, managedTeamId: null, isActive: false }, { title, teamId, managedTeamId, isActive: true })
    const [created] = await query(tx, `SELECT ${accountColumns} FROM team_users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.id=@id`, { id })
    return Response.json(created, { status: 201 })
  })
}

export async function users(db, request, path, user) {
  requireOrgManager(user)
  if (!path.length && request.method === 'POST') return createAccount(db, request, user)
  if (!path.length && request.method === 'GET') {
    return Response.json(await query(db, `SELECT ${accountColumns}
      FROM team_users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.is_active=1 ORDER BY CASE WHEN u.team_id IS NULL THEN 0 ELSE 1 END,t.sort_order,
        (SELECT j.sort_order FROM job_titles j WHERE j.code=u.title),
        CASE WHEN u.role='LEAD' THEN 0 ELSE 1 END,u.name,u.id`))
  }
  if (path.length === 1 && path[0] === 'history' && request.method === 'GET') {
    const rows = await query(db, `SELECT TOP (100) h.id,a.name AS actor,b.name AS target,h.changed_at AS changedAt,h.changes
      FROM team_org_history h JOIN team_users a ON a.id=h.actor_id JOIN team_users b ON b.id=h.target_id ORDER BY h.id DESC`)
    return Response.json(rows.map(row => ({ ...row, changes: JSON.parse(row.changes) })))
  }
  // 계정 삭제(2026-12-21): 업무·보고서·변경 이력이 이 사용자를 가리키므로 행은 지우지 않는다.
  // 로그인을 막고(is_active=0, 세션 삭제) 목록에서 숨긴다. 대표·본부장·팀장 자리는 다른 사람이 맡을 수 있게
  // 직급을 '프로'로 내리고 담당 팀을 비운다(관리자 아닌 계정은 직급이 꼭 있어야 하는 DB 제약 team_users_membership_by_title).
  if (path.length === 1 && request.method === 'DELETE') {
    const id = idOf(path[0])
    if (id === user.id) throw new ApiError(403, 'SELF_MANAGEMENT', '본인 계정은 삭제할 수 없습니다.')
    return transaction(db, async tx => {
      const target = await organizationTarget(tx, user.id, id)
      if (!target.isActive) throw new ApiError(404, 'USER_NOT_FOUND', '이미 삭제한 계정입니다.')
      await query(tx, `UPDATE team_users SET is_active=0,title=N'프로',managed_team_id=NULL,role='MEMBER',${Object.values(permissionColumns).map(column => column + '=0').join(',')} WHERE id=@id`, { id })
      await query(tx, 'DELETE FROM team_sessions WHERE user_id=@id', { id })
      await recordChange(tx, user.id, target, { isActive: false, title: '프로', managedTeamId: null,
        ...Object.fromEntries(Object.keys(permissionColumns).map(key => [key, false])) })
      return new Response(null, { status: 204 })
    })
  }
  if (request.method !== 'PUT' || !(path.length === 1 || (path.length === 2 && ['access', 'permissions', 'password'].includes(path[1])))) return
  const id = idOf(path[0])
  if (id === user.id) throw new ApiError(403, 'SELF_MANAGEMENT', '본인의 소속·권한·직급이나 계정 상태는 변경할 수 없습니다.')
  // 권한을 주고 빼는 것은 관리자만 한다. 보낸 권한만 바꾼다. 조직관리 권한을 받은 직원은 권한을 다시 나눠 줄 수 없다.
  if (path[1] === 'permissions') {
    requireAdmin(user)
    const input = await body(request, Object.keys(permissionColumns))
    const keys = Object.keys(input)
    if (!keys.length) invalid()
    for (const key of keys) if (typeof input[key] !== 'boolean') validate(key)
    return transaction(db, async tx => {
      const target = await organizationTarget(tx, user.id, id)
      if (!target.isActive) throw new ApiError(404, 'USER_NOT_FOUND', '사용자를 찾을 수 없습니다.')
      await query(tx, `UPDATE team_users SET ${keys.map(key => `${permissionColumns[key]}=@${key}`).join(',')} WHERE id=@id`,
        { ...Object.fromEntries(keys.map(key => [key, input[key] ? 1 : 0])), id })
      await recordChange(tx, user.id, target, input)
      return new Response(null, { status: 204 })
    })
  }
  // 비밀번호 재설정(2026-12-29): 남의 계정으로 들어갈 수 있게 하는 일이라 관리자만 한다. 모든 기기에서 로그아웃되고 로그인 잠금도 풀린다.
  // 변경 이력에는 재설정했다는 것만 남기고 비밀번호 값은 남기지 않는다.
  if (path[1] === 'password') {
    requireAdmin(user)
    const input = await body(request, ['password'])
    const passwordHash = await hashPassword(passwordOf(input.password, PASSWORD_MIN))
    const email = await transaction(db, async tx => {
      const target = await organizationTarget(tx, user.id, id)
      if (!target.isActive) throw new ApiError(404, 'USER_NOT_FOUND', '사용자를 찾을 수 없습니다.')
      const [account] = await query(tx, 'UPDATE team_users SET password_hash=@passwordHash OUTPUT inserted.email WHERE id=@id', { id, passwordHash })
      await query(tx, 'DELETE FROM team_sessions WHERE user_id=@id', { id })
      await recordChange(tx, user.id, { id, password: '이전 비밀번호' }, { password: '재설정' })
      return account.email
    })
    loginAttempts.unlock(email)
    return new Response(null, { status: 204 })
  }
  if (path[1] === 'access') {
    const { active } = await body(request, ['active'])
    if (typeof active !== 'boolean') validate('active')
    return transaction(db, async tx => {
      const target = await organizationTarget(tx, user.id, id)
      await query(tx, 'UPDATE team_users SET is_active=@active WHERE id=@id', { active: active ? 1 : 0, id })
      if (!active) await query(tx, 'DELETE FROM team_sessions WHERE user_id=@id', { id })
      await recordChange(tx, user.id, target, { isActive: active })
      return new Response(null, { status: 204 })
    })
  }
  const input = await body(request, ['teamId', 'title', 'managedTeamId', 'replaceLead'])
  const { title, teamId, role } = accountPlacement(input)
  if (input.managedTeamId != null && (title !== '본부장' || !Number.isSafeInteger(input.managedTeamId))) validate('managedTeamId')
  const managedTeamId = role === 'LEAD' ? teamId : input.managedTeamId == null ? null : idOf(input.managedTeamId)
  return transaction(db, async tx => {
    const target = await organizationTarget(tx, user.id, id)
    if (!target.isActive && managedTeamId) validate('title', '활성 계정에만 담당 팀을 지정할 수 있습니다.')
    await assertTeamExists(tx, teamId)
    if (managedTeamId && managedTeamId !== teamId) {
      const [team] = await query(tx, 'SELECT id FROM teams WHERE id=@id', { id: managedTeamId })
      if (!team) validate('managedTeamId', '담당 팀을 선택해 주세요.')
    }
    if (managedTeamId) {
      const [previous] = await query(tx, `SELECT ${organizationState} FROM team_users WITH (UPDLOCK,HOLDLOCK)
        WHERE managed_team_id=@managedTeamId AND id<>@id`, { managedTeamId, id })
      if (previous) {
        if (previous.id === user.id) throw new ApiError(403, 'SELF_MANAGEMENT', '다른 회사 관리자가 팀장을 교체해야 합니다.')
        if (input.replaceLead !== true) throw new ApiError(409, 'LEAD_EXISTS', '팀장 교체를 확인해 주세요.')
        const replacementTitle = previous.title === '팀장' ? '프로' : previous.title
        await query(tx, "UPDATE team_users SET managed_team_id=NULL,role='MEMBER',title=@title WHERE id=@id",
          { title: replacementTitle, id: previous.id })
        await recordChange(tx, user.id, previous, { title: replacementTitle, managedTeamId: null })
      }
    }
    await assertTitleExists(tx, title)
    await assertTitleAvailable(tx, title, id)
    await query(tx, 'UPDATE team_users SET team_id=@teamId,managed_team_id=@managedTeamId,role=@role,title=@title WHERE id=@id',
      { teamId, managedTeamId, role, id, title })
    await recordChange(tx, user.id, target, { title, teamId, managedTeamId })
    const [updated] = await query(tx, `SELECT ${accountColumns} FROM team_users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.id=@id`, { id })
    return Response.json(updated)
  })
}
