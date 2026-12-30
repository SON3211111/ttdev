import { query } from '../db/db.mjs'
import { changeTransaction } from './change-events.mjs'
import { canViewReports } from './team-auth.mjs'
import { reportMonthWeeks } from './team-reports.mjs'
import { ApiError, assertSameVersion, body, date, text, validate } from '../lib/validation.mjs'

// 주간보고의 마지막 단계(2026-12-30 사용자 요청): 팀장이 낸 팀 보고를 모아 종합 보고 한 장을 쓰고 결재한다.
// 쓰고 결재하는 사람은 관리자가 권한 관리에서 '주간보고 결재'를 준 사람이다(직급으로 정하지 않음). 결재하면 그 주 팀 보고가 잠긴다.
const canApprove = user => !!(user.isAdmin || user.canApproveReports)
function requireApprover(user) {
  if (!canApprove(user)) throw new ApiError(403, 'FORBIDDEN', '주간보고 결재 권한이 필요합니다.')
}
const columns = `c.accomplishments,c.next_plan AS nextPlan,u.name,c.approved_at AS approvedAt,a.name AS approvedBy,c.edit_version AS version`
const activeTeams = 'EXISTS (SELECT 1 FROM team_users m WHERE (m.team_id=t.id OR m.managed_team_id=t.id) AND m.is_active=1)'

// 어느 팀이 냈는지는 누구나, 팀 보고 내용은 결재 권한·주간보고 조회 권한이 있거나 자기 팀일 때만 본다.
// 종합 보고는 결재 권한이 있으면 작성 중인 것도, 주간보고 조회 권한이 있으면 결재된 것만 본다.
async function readWeek(db, week, user) {
  const teams = await query(db, 'SELECT t.id,t.name FROM teams t WHERE ' + activeTeams + ' ORDER BY t.sort_order,t.id')
  const rows = await query(db, `SELECT r.team_id AS teamId,u.name,r.accomplishments,r.next_plan AS nextPlan,r.submitted_at AS submittedAt FROM team_reports r
    JOIN team_users u ON u.id=r.user_id WHERE r.kind='team' AND r.week_start=@week AND r.submitted_at IS NOT NULL ORDER BY r.submitted_at DESC,u.name,u.id`, { week })
  const [report] = await query(db, `SELECT ${columns} FROM company_reports c JOIN team_users u ON u.id=c.user_id LEFT JOIN team_users a ON a.id=c.approved_by
    WHERE c.week_start=@week`, { week })
  const readable = canApprove(user) || (canViewReports(user) && !!report?.approvedAt)
  return { canApprove: canApprove(user), canRead: canApprove(user) || canViewReports(user), approvedAt: report?.approvedAt ?? null, report: readable ? report ?? null : null,
    teams: teams.map(team => {
      const row = rows.find(item => item.teamId === team.id)
      const open = row && (canApprove(user) || canViewReports(user) || user.teamId === team.id)
      return { ...team, submittedAt: row?.submittedAt ?? null,
        report: open ? { name: row.name, accomplishments: row.accomplishments, nextPlan: row.nextPlan } : null }
    }) }
}

async function readMonth(db, month, user) {
  const weeks = reportMonthWeeks(month)
  if (!weeks.length) return []
  const teams = await query(db, 'SELECT t.id,t.name FROM teams t WHERE ' + activeTeams + ' ORDER BY t.sort_order,t.id')
  const range = { first: weeks.at(-1).week, last: weeks[0].week }
  const rows = await query(db, `SELECT DISTINCT CONVERT(char(10),week_start,23) AS week,team_id AS teamId FROM team_reports
    WHERE kind='team' AND submitted_at IS NOT NULL AND week_start BETWEEN @first AND @last`, range)
  const reports = await query(db, `SELECT CONVERT(char(10),week_start,23) AS week,approved_at AS approvedAt FROM company_reports WHERE week_start BETWEEN @first AND @last`, range)
  return weeks.map(item => {
    const submitted = new Set(rows.filter(row => row.week === item.week).map(row => row.teamId))
    const report = reports.find(row => row.week === item.week)
    return { ...item, submitted: teams.filter(team => submitted.has(team.id)).length, total: teams.length,
      missing: teams.filter(team => !submitted.has(team.id)).map(team => team.name),
      approved: !!report?.approvedAt, draft: canApprove(user) && !!report && !report.approvedAt }
  })
}

const lockRow = (tx, week) => query(tx, 'SELECT approved_at AS approvedAt,edit_version AS version FROM company_reports WITH (UPDLOCK,HOLDLOCK) WHERE week_start=@week', { week })

async function save(db, request, week, user) {
  requireApprover(user)
  const input = await body(request, ['accomplishments', 'nextPlan', 'approve', 'baseVersion'])
  if (typeof input.approve !== 'boolean') validate('approve')
  const [accomplishments, nextPlan] = ['accomplishments', 'nextPlan'].map(field => text(input[field], field, 20000) ?? '')
  if (input.approve && !accomplishments && !nextPlan) validate('accomplishments', '보고 내용을 입력해 주세요.')
  return changeTransaction(db, async (tx, emit) => {
    const [existing] = await lockRow(tx, week)
    assertSameVersion(input.baseVersion, existing?.version)
    if (existing?.approvedAt) throw new ApiError(409, 'REPORT_APPROVED', '이미 결재한 보고입니다. 고치려면 결재를 취소해 주세요.')
    const values = { week, userId: user.id, accomplishments, nextPlan, approve: input.approve ? 1 : 0 }
    const approval = 'CASE WHEN @approve=1 THEN @userId END'
    const at = 'CASE WHEN @approve=1 THEN SYSUTCDATETIME() END'
    await query(tx, existing
      ? `UPDATE company_reports SET accomplishments=@accomplishments,next_plan=@nextPlan,approved_by=${approval},approved_at=${at},edit_version=NEWID() WHERE week_start=@week`
      : `INSERT INTO company_reports (week_start,user_id,accomplishments,next_plan,approved_by,approved_at) VALUES (@week,@userId,@accomplishments,@nextPlan,${approval},${at})`, values)
    emit({ type: 'report', team: null, week, kind: 'company', userId: user.id, submitted: input.approve })
    return new Response(null, { status: 204 })
  })
}

// 결재 취소: 글은 그대로 두고 작성 중으로 돌린다. 팀장이 다시 팀 보고를 내거나 고칠 수 있다.
async function cancelApproval(db, request, week, user) {
  requireApprover(user)
  const input = await body(request, ['baseVersion'])
  return changeTransaction(db, async (tx, emit) => {
    const [existing] = await lockRow(tx, week)
    if (!existing?.approvedAt) throw new ApiError(404, 'NOT_FOUND', '결재한 보고가 없습니다.')
    assertSameVersion(input.baseVersion, existing.version)
    await query(tx, 'UPDATE company_reports SET approved_by=NULL,approved_at=NULL,edit_version=NEWID() WHERE week_start=@week', { week })
    emit({ type: 'report', team: null, week, kind: 'company', userId: user.id, submitted: false })
    return new Response(null, { status: 204 })
  })
}

export async function companyReports(db, request, [value, action, ...extra], user) {
  if (extra.length) return
  if (!value) return request.method === 'GET' ? Response.json(await readMonth(db, new URL(request.url).searchParams.get('month'), user)) : undefined
  const week = date(value, 'week')
  if (new Date(week).getUTCDay() !== 1) validate('week', '월요일을 선택해 주세요.')
  if (action === 'approval') return request.method === 'DELETE' ? cancelApproval(db, request, week, user) : undefined
  if (action) return
  if (request.method === 'GET') return Response.json(await readWeek(db, week, user))
  if (request.method === 'PUT') return save(db, request, week, user)
}
