// 대시보드 집계(2026-12-11). 업무 목록을 내려보내지 않고 서버에서 센다.
// - 팀 대시보드(GET dashboard/overview[?team=]): 팀 업무 현황, 팀원별 현황, 오래된 지연 업무, 결재 대기 회의록,
//   이번 주 주간보고 제출 현황(그 팀 구성원과 회사 관리자 모두).
//   주별 추이(2026-12-14): 이번 주 포함 최근 8주, 주마다 '그 주가 마감인 업무'와 '그 주에 완료한 업무' 수.
//   업무에 만든 날짜가 없어 새로 생긴 업무 대신 마감 기준으로 센다. 마감 수는 상태와 상관없이 그 주가 마감인 업무 모두.
// - 전사 대시보드(GET dashboard/company): 팀마다 한 줄. 회사 관리자만.
// 팀 업무는 팀 캘린더와 같은 범위(team_id가 그 팀이고 개인 업무가 아닌 것)다. 개인 캘린더 업무는 세지 않는다.
import { query } from '../db/db.mjs'
import { ApiError, seoulToday, shiftDay } from '../lib/validation.mjs'
import { canViewAll } from './team-auth.mjs'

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
export const TREND_WEEKS = 8
// 주 시작(월요일) 계산은 SQL 설정(DATEFIRST)과 상관없게 1900-01-01(월요일)부터 지난 날 수로 한다.
const mondayOf = column => `CONVERT(char(10),DATEADD(day,-(DATEDIFF(day,'19000101',${column})%7),${column}),23)`
export function trendWeeks(weekStart) {
  return Array.from({ length: TREND_WEEKS }, (_, index) => shiftDay(weekStart, (index - TREND_WEEKS + 1) * 7))
}
const zero = { inProgress: 0, waiting: 0, overdue: 0, dueThisWeek: 0, doneThisWeek: 0 }
const numbers = row => Object.fromEntries(Object.keys(zero).map(key => [key, Number(row?.[key] ?? 0)]))

export async function teamOverview(db, user, team, today = seoulToday()) {
  const week = weekBounds(today)
  const weeks = trendWeeks(week.weekStart)
  const params = { team, ...week, trendStart: weeks[0] }
  const [members, perAssignee, oldest, submitted, trendRows] = await Promise.all([
    query(db, `SELECT id,name,CASE WHEN managed_team_id=@team THEN 1 ELSE 0 END AS lead FROM team_users
      WHERE is_active=1 AND (team_id=@team OR managed_team_id=@team) ORDER BY lead DESC,name,id`, params),
    query(db, `SELECT w.assignee_id AS userId,u.name,${counts} FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL GROUP BY w.assignee_id,u.name`, params),
    query(db, `SELECT TOP (5) w.id,w.title,w.company,CONVERT(char(10),w.due_date,23) AS dueDate,u.name AS assigneeName,
        DATEDIFF(day,w.due_date,@today) AS days
      FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.status<>'DONE' AND w.due_date<@today
      ORDER BY w.due_date,w.id`, params),
    query(db, `SELECT user_id AS userId FROM team_reports
      WHERE kind='personal' AND week_start=@weekStart AND team_id=@team AND submitted_at IS NOT NULL`, params),
    query(db, `SELECT k.kind,${mondayOf('k.day')} AS week,COUNT(*) AS n
      FROM team_work w CROSS APPLY (VALUES ('due',w.due_date),('done',CASE WHEN w.status='DONE' THEN w.completed_date END)) k(kind,day)
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND k.day BETWEEN @trendStart AND @weekEnd
      GROUP BY k.kind,${mondayOf('k.day')}`, params),
  ])
  const trendCount = (kind, weekStart) => Number(trendRows.find(row => row.kind === kind && row.week === weekStart)?.n ?? 0)
  const byUser = new Map(perAssignee.map(row => [row.userId, numbers(row)]))
  const memberRows = members.map(member => ({ id: member.id, name: member.name, lead: !!member.lead, ...(byUser.get(member.id) ?? zero) }))
  // 팀을 떠났거나 비활성인 사람이 맡은 팀 업무도 팀 숫자에는 들어가므로 따로 한 줄로 보인다.
  const memberIds = new Set(members.map(member => member.id))
  const former = perAssignee.filter(row => !memberIds.has(row.userId)).map(row => ({ id: row.userId, name: row.name, former: true, ...numbers(row) }))
  const totals = Object.fromEntries(Object.keys(zero).map(key => [key, perAssignee.reduce((sum, row) => sum + Number(row[key] ?? 0), 0)]))
  const submittedIds = new Set(submitted.map(row => row.userId))
  return Response.json({
    ...week,
    totals,
    members: [...memberRows, ...former],
    oldestOverdue: oldest,
    trend: weeks.map(weekStart => ({ weekStart, due: trendCount('due', weekStart), done: trendCount('done', weekStart) })),
    // 주간보고 제출·미제출은 팀원 누구나 본다(2026-12-11 사용자 결정). 보고 내용은 같은 팀과 관리자(조회)가 본다(team-reports.mjs).
    reports: {
      submitted: members.filter(member => submittedIds.has(member.id)).map(member => member.name),
      missing: members.filter(member => !submittedIds.has(member.id)).map(member => member.name),
    },
  })
}

export async function companyOverview(db, user, today = seoulToday()) {
  if (!canViewAll(user)) throw new ApiError(403, 'FORBIDDEN', '전사 현황은 회사 관리자만 볼 수 있습니다.')
  const week = weekBounds(today)
  const rows = await query(db, `SELECT t.id,t.name,t.kind,
      (SELECT name FROM team_users l WHERE l.managed_team_id=t.id AND l.is_active=1) AS leadName,
      (SELECT COUNT(*) FROM team_users m WHERE m.is_active=1 AND (m.team_id=t.id OR m.managed_team_id=t.id)) AS memberCount,
      (SELECT COUNT(*) FROM team_reports r JOIN team_users ru ON ru.id=r.user_id
        WHERE r.team_id=t.id AND r.kind='personal' AND r.week_start=@weekStart AND r.submitted_at IS NOT NULL
          AND ru.is_active=1 AND (ru.team_id=t.id OR ru.managed_team_id=t.id)) AS reportsSubmitted,
      s.inProgress,s.waiting,s.overdue,s.dueThisWeek,s.doneThisWeek
    FROM teams t OUTER APPLY (SELECT ${counts} FROM team_work w WHERE w.team_id=t.id AND w.personal_owner_id IS NULL) s
    ORDER BY t.sort_order,t.id`, week)
  return Response.json({ ...week, teams: rows.map(row => ({ id: row.id, name: row.name, kind: row.kind, leadName: row.leadName,
    memberCount: row.memberCount, reportsSubmitted: row.reportsSubmitted, ...numbers(row) })) })
}
