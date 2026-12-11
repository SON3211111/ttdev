// 대시보드 집계(2026-12-11). 업무 목록을 내려보내지 않고 서버에서 센다.
// - 팀 대시보드(GET dashboard/overview[?team=]): 팀 업무 현황, 팀원별 현황, 오래된 지연 업무, 결재 대기 회의록,
//   이번 주 주간보고 제출 현황(팀장·회사 관리자만: 주간보고 제출 내역을 볼 수 있는 사람과 같음).
// - 전사 대시보드(GET dashboard/company): 팀마다 한 줄. 회사 관리자만.
// 팀 업무는 팀 캘린더와 같은 범위(team_id가 그 팀이고 개인 업무가 아닌 것)다. 개인 캘린더 업무는 세지 않는다.
import { query } from '../db/db.mjs'
import { ApiError, seoulToday, shiftDay } from '../lib/validation.mjs'
import { canManageTeam, canViewAll } from './team-auth.mjs'

// 이번 주: 월요일~일요일(주간보고의 주와 같음).
export function weekBounds(today = seoulToday()) {
  const day = new Date(today).getUTCDay()
  const weekStart = shiftDay(today, -((day + 6) % 7))
  return { today, weekStart, weekEnd: shiftDay(weekStart, 6) }
}

const counts = `SUM(CASE WHEN w.status='IN_PROGRESS' THEN 1 ELSE 0 END) AS inProgress,
  SUM(CASE WHEN w.status='WAITING' THEN 1 ELSE 0 END) AS waiting,
  SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
  SUM(CASE WHEN w.status<>'DONE' AND w.due_date BETWEEN @today AND @weekEnd THEN 1 ELSE 0 END) AS dueThisWeek,
  SUM(CASE WHEN w.status='DONE' AND w.completed_date BETWEEN @weekStart AND @weekEnd THEN 1 ELSE 0 END) AS doneThisWeek`
const zero = { inProgress: 0, waiting: 0, overdue: 0, dueThisWeek: 0, doneThisWeek: 0 }
const numbers = row => Object.fromEntries(Object.keys(zero).map(key => [key, Number(row?.[key] ?? 0)]))

export async function teamOverview(db, user, team, today = seoulToday()) {
  const week = weekBounds(today)
  const params = { team, ...week }
  const [members, perAssignee, oldest, [meetings], submitted] = await Promise.all([
    query(db, `SELECT id,name,CASE WHEN managed_team_id=@team THEN 1 ELSE 0 END AS lead FROM team_users
      WHERE is_active=1 AND (team_id=@team OR managed_team_id=@team) ORDER BY lead DESC,name,id`, params),
    query(db, `SELECT w.assignee_id AS userId,u.name,${counts} FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL GROUP BY w.assignee_id,u.name`, params),
    query(db, `SELECT TOP (5) w.id,w.title,w.company,CONVERT(char(10),w.due_date,23) AS dueDate,u.name AS assigneeName,
        DATEDIFF(day,w.due_date,@today) AS days
      FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.status<>'DONE' AND w.due_date<@today
      ORDER BY w.due_date,w.id`, params),
    query(db, `SELECT COUNT(*) AS pending FROM team_meetings WHERE team_id=@team AND approval_status='PENDING'`, params),
    query(db, `SELECT user_id AS userId FROM team_reports
      WHERE kind='personal' AND week_start=@weekStart AND team_id=@team AND submitted_at IS NOT NULL`, params),
  ])
  const byUser = new Map(perAssignee.map(row => [row.userId, numbers(row)]))
  const memberRows = members.map(member => ({ id: member.id, name: member.name, lead: !!member.lead, ...(byUser.get(member.id) ?? zero) }))
  // 팀을 떠났거나 비활성인 사람이 맡은 팀 업무도 팀 숫자에는 들어가므로 따로 한 줄로 보인다.
  const memberIds = new Set(members.map(member => member.id))
  const former = perAssignee.filter(row => !memberIds.has(row.userId)).map(row => ({ id: row.userId, name: row.name, former: true, ...numbers(row) }))
  const totals = Object.fromEntries(Object.keys(zero).map(key => [key, perAssignee.reduce((sum, row) => sum + Number(row[key] ?? 0), 0)]))
  const showReports = canManageTeam(user, team) || canViewAll(user)
  const submittedIds = new Set(submitted.map(row => row.userId))
  return Response.json({
    ...week,
    totals,
    members: [...memberRows, ...former],
    oldestOverdue: oldest,
    pendingMeetings: Number(meetings?.pending ?? 0),
    reports: showReports ? {
      submitted: members.filter(member => submittedIds.has(member.id)).map(member => member.name),
      missing: members.filter(member => !submittedIds.has(member.id)).map(member => member.name),
    } : null,
  })
}

export async function companyOverview(db, user, today = seoulToday()) {
  if (!canViewAll(user)) throw new ApiError(403, 'FORBIDDEN', '전사 현황은 회사 관리자만 볼 수 있습니다.')
  const week = weekBounds(today)
  const rows = await query(db, `SELECT t.id,t.name,t.kind,
      (SELECT name FROM team_users l WHERE l.managed_team_id=t.id AND l.is_active=1) AS leadName,
      (SELECT COUNT(*) FROM team_users m WHERE m.is_active=1 AND (m.team_id=t.id OR m.managed_team_id=t.id)) AS memberCount,
      (SELECT COUNT(*) FROM team_meetings mt WHERE mt.team_id=t.id AND mt.approval_status='PENDING') AS pendingMeetings,
      (SELECT COUNT(*) FROM team_reports r JOIN team_users ru ON ru.id=r.user_id
        WHERE r.team_id=t.id AND r.kind='personal' AND r.week_start=@weekStart AND r.submitted_at IS NOT NULL
          AND ru.is_active=1 AND (ru.team_id=t.id OR ru.managed_team_id=t.id)) AS reportsSubmitted,
      s.inProgress,s.waiting,s.overdue,s.dueThisWeek,s.doneThisWeek
    FROM teams t OUTER APPLY (SELECT ${counts} FROM team_work w WHERE w.team_id=t.id AND w.personal_owner_id IS NULL) s
    ORDER BY t.sort_order,t.id`, week)
  return Response.json({ ...week, teams: rows.map(row => ({ id: row.id, name: row.name, kind: row.kind, leadName: row.leadName,
    memberCount: row.memberCount, pendingMeetings: row.pendingMeetings, reportsSubmitted: row.reportsSubmitted, ...numbers(row) })) })
}
