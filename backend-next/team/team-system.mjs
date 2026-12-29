// 관리 > 시스템관리(2026-12-29 사용자 요청): 직원 로그인 상태(로그아웃시키기·잠금 풀기·비밀번호 재설정)와 백업 상태.
// '로그인·백업 관리' 권한으로 쓰되, 비밀번호 재설정은 남의 계정으로 들어갈 수 있게 하는 일이라 관리자만 한다.
import { query, transaction } from '../db/db.mjs'
import { ApiError, body, invalid } from '../lib/validation.mjs'
import { backupStatus } from './backup-alert.mjs'
import { PASSWORD_MIN, hashPassword, loginAttempts, passwordOf, requireAdmin, requireSystemManager } from './team-auth.mjs'

export async function teamSystem(db, request, path, user) {
  requireSystemManager(user)
  if (request.method === 'GET' && path.length === 1 && path[0] === 'backup') return Response.json(await backupStatus(process.env.BACKUP_ALERT_DIR))
  if (path[0] !== 'accounts') return
  if (request.method === 'GET' && path.length === 1) {
    const rows = await query(db, `SELECT u.id,u.name,u.email,u.is_admin AS isAdmin,COALESCE((SELECT j.name FROM job_titles j WHERE j.code=u.title),u.title) AS titleName,t.name AS teamName,
        u.last_login_at AS lastLoginAt,(SELECT COUNT(*) FROM team_sessions s WHERE s.user_id=u.id AND s.expires_at>SYSUTCDATETIME()) AS sessions
      FROM team_users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.is_active=1
      ORDER BY u.is_admin DESC,CASE WHEN t.id IS NULL THEN 0 ELSE 1 END,t.sort_order,u.name,u.id`)
    const locks = loginAttempts.locked()
    return Response.json(rows.map(({ email, ...row }) => ({ ...row, lockedUntil: locks.has(email) ? new Date(locks.get(email)).toISOString() : null })))
  }
  if (path.length !== 3 || !/^[1-9]\d{0,8}$/.test(path[1])) return
  const id = +path[1], action = `${request.method} ${path[2]}`
  if (!['DELETE sessions', 'DELETE lock', 'PUT password'].includes(action)) return
  if (action === 'PUT password') requireAdmin(user)
  if (id === user.id) throw new ApiError(403, 'SELF_MANAGEMENT', '본인 계정은 설정과 이름 메뉴에서 바꿔 주세요.')
  const input = action === 'PUT password' ? await body(request, ['password']) : null
  if (input && !Object.keys(input).length) invalid()
  const passwordHash = input && await hashPassword(passwordOf(input.password, PASSWORD_MIN))
  const email = await transaction(db, async tx => {
    const [target] = await query(tx, 'SELECT email,is_admin AS isAdmin FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id AND is_active=1', { id })
    if (!target) throw new ApiError(404, 'USER_NOT_FOUND', '사용자를 찾을 수 없습니다.')
    if (target.isAdmin) throw new ApiError(403, 'INITIAL_ADMIN_PROTECTED', '관리자 계정은 여기서 바꿀 수 없습니다.')
    if (passwordHash) await query(tx, 'UPDATE team_users SET password_hash=@passwordHash WHERE id=@id', { id, passwordHash })
    if (action !== 'DELETE lock') await query(tx, 'DELETE FROM team_sessions WHERE user_id=@id', { id })
    // 비밀번호 값은 어디에도 남기지 않는다. 누가 했는지만 조직 변경 이력에 남긴다.
    const changes = passwordHash ? { password: { before: '이전 비밀번호', after: '재설정' } }
      : action === 'DELETE lock' ? { loginLock: { before: '잠김', after: '풀림' } } : { sessions: { before: '로그인됨', after: '로그아웃' } }
    await query(tx, 'INSERT INTO team_org_history(actor_id,target_id,changes) VALUES (@actor,@id,@changes)', { actor: user.id, id, changes: JSON.stringify(changes) })
    return target.email
  })
  if (action !== 'DELETE sessions') loginAttempts.unlock(email)
  return new Response(null, { status: 204 })
}
