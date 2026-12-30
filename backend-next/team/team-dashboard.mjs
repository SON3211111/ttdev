// 대시보드 집계(2026-12-11). 업무 목록을 내려보내지 않고 서버에서 센다.
// - 팀 대시보드(GET dashboard/overview[?team=][&month=YYYY-MM|all]): 팀 업무 현황, 팀원별 현황, 오래된 지연 업무,
//   주간보고 제출 현황(그 팀 구성원과 회사 관리자 모두).
// - 전사 대시보드(GET dashboard/company[?month=]): 팀마다 한 줄. 관리자와 업무 조회 권한자만.
// 기간(2026-12-21 사용자 결정: 대시보드는 월 기준, 기본 이번 달, 다른 달·전체도 골라 본다):
//   month=YYYY-MM  진행 중·대기 = 그 달과 기간이 겹치는 업무, 기한 초과 = 그 달과 겹치는 미완료 중 마감이 오늘 전인 것
//                  (이번 달이면 지난달 이전에 밀린 미완료도 함께 — 12-11 결정과 같게), 마감 = 그 달이 마감인 업무(상태 무관),
//                  완료 = 그 달에 완료한 업무. 주별 추이는 그 달이 들어간 주들이고 그 달 날짜만 센다(2026-12-30: 앞뒤 달 업무가 섞여 카드와 안 맞았다). 주간보고 제출은 이번 달일 때만(이번 주).
//   month=all      진행 중·대기·기한 초과 = 지금 전체, 마감 자리 = 전체 업무 수, 완료 = 완료한 업무 전부. 추이는 최근 12개월(월별).
//   month 없음     예전 주 기준(칸반 위 '이번 주 현황'): 이번 주 끝낼 업무·이번 주 완료, 최근 8주 추이.
// 팀 업무는 팀 캘린더와 같은 범위(team_id가 그 팀이고 개인 업무가 아닌 것)다. 개인 캘린더 업무는 세지 않는다.
// 멤버(2026-12-21 사용자 결정): 팀원별 숫자에는 그 사람이 멤버로 참여한 업무(다른 팀 업무 포함)도 더하고 memberOpen·memberOverdue로 따로 알린다.
//   팀 합계(totals)·추이·오래된 지연은 주담당 팀 기준(업무 1개가 여러 팀에서 세지지 않게).
//   shared: 이 팀과 다른 팀이 함께하는 안 끝난 업무 수. 전사 대시보드는 주담당 팀 기준 그대로(업무 1개 = 1건).
// 흐름 통계(insight, 2026-12-21 사용자 결정, 월·전체 보기에서만): 팀 업무(주담당 팀) 기준.
//   기한 준수율 = 기간 안에 완료한 업무 중 완료일이 마감일 이하인 비율, lateDays = 늦게 끝낸 업무의 평균 늦은 일수.
//   들어온 업무 = 기간 안에 등록한 업무(created_at, 서울 날짜), 끝낸 업무 = 기간 안에 완료한 업무.
//   달을 보면 바로 앞 달 같은 숫자(previous)도 함께 보내 비교한다.
import { query } from '../db/db.mjs'
import { ApiError, calendarMonth, invalid, seoulToday, shiftDay } from '../lib/validation.mjs'
import { canViewAll } from './team-auth.mjs'

// 이번 주: 월요일~일요일(주간보고의 주와 같음).
export function weekBounds(today = seoulToday()) {
  const day = new Date(today).getUTCDay()
  const weekStart = shiftDay(today, -((day + 6) % 7))
  return { today, weekStart, weekEnd: shiftDay(weekStart, 6) }
}

const weekCounts = `SUM(CASE WHEN w.status='IN_PROGRESS' THEN 1 ELSE 0 END) AS inProgress,
  SUM(CASE WHEN w.status='WAITING' THEN 1 ELSE 0 END) AS waiting,
  SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
  SUM(CASE WHEN w.status<>'DONE' AND w.due_date BETWEEN @today AND @weekEnd THEN 1 ELSE 0 END) AS dueThisWeek,
  SUM(CASE WHEN w.status='DONE' AND w.completed_date BETWEEN @weekStart AND @weekEnd THEN 1 ELSE 0 END) AS doneThisWeek`
const weekKeys = ['inProgress', 'waiting', 'overdue', 'dueThisWeek', 'doneThisWeek']
const periodKeys = ['inProgress', 'waiting', 'overdue', 'due', 'done']
export const TREND_WEEKS = 8
const TREND_MONTHS = 12
// 주 시작(월요일) 계산은 SQL 설정(DATEFIRST)과 상관없게 1900-01-01(월요일)부터 지난 날 수로 한다.
const mondayOf = column => `CONVERT(char(10),DATEADD(day,-(DATEDIFF(day,'19000101',${column})%7),${column}),23)`
const monthOf = column => `CONVERT(char(7),${column},23)+'-01'`
export function trendWeeks(weekStart) {
  return Array.from({ length: TREND_WEEKS }, (_, index) => shiftDay(weekStart, (index - TREND_WEEKS + 1) * 7))
}
const addMonths = (month, count) => {
  const date = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + count, 1))
  return date.toISOString().slice(0, 7)
}

// 기간 값(month=)을 읽는다. 없으면 주 기준(undefined).
export function dashboardPeriod(params) {
  const keys = [...params.keys()]
  if (keys.some(key => key !== 'month') || params.getAll('month').length > 1) invalid()
  if (!params.has('month')) return undefined
  const value = params.get('month')
  if (value === 'all') return { all: true }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(value) || +value.slice(0, 4) < 2000 || +value.slice(0, 4) > 2100) invalid()
  return { month: value }
}

// 기간마다 세는 식·바인딩·추이 칸·기한 초과 조건.
function periodPlan(period, today) {
  const week = weekBounds(today)
  if (!period) {
    const weeks = trendWeeks(week.weekStart)
    return { keys: weekKeys, counts: weekCounts, params: { ...week, trendStart: weeks[0], trendEnd: week.weekEnd },
      overdue: "w.status<>'DONE' AND w.due_date<@today", unit: 'week', buckets: weeks, bucketOf: mondayOf, reports: true }
  }
  if (period.all) {
    const thisMonth = today.slice(0, 7)
    const months = Array.from({ length: TREND_MONTHS }, (_, index) => addMonths(thisMonth, index - TREND_MONTHS + 1) + '-01')
    return { keys: periodKeys, params: { ...week, trendStart: months[0], trendEnd: today },
      counts: `SUM(CASE WHEN w.status='IN_PROGRESS' THEN 1 ELSE 0 END) AS inProgress,
        SUM(CASE WHEN w.status='WAITING' THEN 1 ELSE 0 END) AS waiting,
        SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
        COUNT(*) AS due,
        SUM(CASE WHEN w.status='DONE' THEN 1 ELSE 0 END) AS done`,
      overdue: "w.status<>'DONE' AND w.due_date<@today", unit: 'month', buckets: months, bucketOf: monthOf, reports: false }
  }
  const [periodStart, periodEnd] = calendarMonth(new URLSearchParams({ month: period.month }))
  const current = period.month === today.slice(0, 7) ? 1 : 0
  const overlap = 'w.start_date<=@periodEnd AND w.due_date>=@periodStart'
  const overdue = `w.status<>'DONE' AND w.due_date<@today AND (${overlap} OR @currentMonth=1 AND w.due_date<@periodStart)`
  const weeks = []
  for (let start = weekBounds(periodStart).weekStart; start <= periodEnd; start = shiftDay(start, 7)) weeks.push(start)
  return { keys: periodKeys, params: { ...week, periodStart, periodEnd, currentMonth: current, trendStart: periodStart, trendEnd: periodEnd },
    counts: `SUM(CASE WHEN w.status='IN_PROGRESS' AND ${overlap} THEN 1 ELSE 0 END) AS inProgress,
      SUM(CASE WHEN w.status='WAITING' AND ${overlap} THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN ${overdue} THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN w.due_date BETWEEN @periodStart AND @periodEnd THEN 1 ELSE 0 END) AS due,
      SUM(CASE WHEN w.status='DONE' AND w.completed_date BETWEEN @periodStart AND @periodEnd THEN 1 ELSE 0 END) AS done`,
    overdue, unit: 'week', buckets: weeks, bucketOf: mondayOf, reports: !!current, periodStart, periodEnd }
}

// 흐름 통계 열. start가 비면 전체 기간.
const createdDay = 'CONVERT(date,DATEADD(hour,9,w.created_at))'
function insightColumns(start, end, prefix) {
  const inRange = column => start ? `${column} BETWEEN ${start} AND ${end}` : `${column} IS NOT NULL`
  const done = `w.status='DONE' AND ${inRange('w.completed_date')}`
  return `SUM(CASE WHEN ${done} THEN 1 ELSE 0 END) AS ${prefix}done,
    SUM(CASE WHEN ${done} AND w.completed_date<=w.due_date THEN 1 ELSE 0 END) AS ${prefix}onTime,
    AVG(CASE WHEN ${done} AND w.completed_date>w.due_date THEN CAST(DATEDIFF(day,w.due_date,w.completed_date) AS float) END) AS ${prefix}lateDays,
    SUM(CASE WHEN ${inRange(createdDay)} THEN 1 ELSE 0 END) AS ${prefix}created`
}
function previousMonth(plan) {
  if (!plan.periodStart) return {}
  const month = addMonths(plan.periodStart.slice(0, 7), -1)
  const [prevStart, prevEnd] = calendarMonth(new URLSearchParams({ month }))
  return { prevStart, prevEnd }
}
function insightOf(row, prefix) {
  const done = Number(row?.[prefix + 'done'] ?? 0), onTime = Number(row?.[prefix + 'onTime'] ?? 0)
  const late = row?.[prefix + 'lateDays']
  return { done, onTime, onTimeRate: done ? Math.round(onTime / done * 100) : null,
    lateDays: late == null ? null : Math.round(Number(late) * 10) / 10, created: Number(row?.[prefix + 'created'] ?? 0) }
}

export async function teamOverview(db, user, team, today = seoulToday(), period) {
  const plan = periodPlan(period, today)
  const { counts, keys } = plan
  const zero = Object.fromEntries(keys.map(key => [key, 0]))
  const numbers = row => Object.fromEntries(keys.map(key => [key, Number(row?.[key] ?? 0)]))
  const params = { team, ...plan.params }
  const [members, perAssignee, oldest, submitted, trendRows, perCollaborator, [flow], [shared], [late]] = await Promise.all([
    query(db, `SELECT id,name,CASE WHEN managed_team_id=@team THEN 1 ELSE 0 END AS lead FROM team_users
      WHERE is_active=1 AND (team_id=@team OR managed_team_id=@team) ORDER BY lead DESC,name,id`, params),
    query(db, `SELECT w.assignee_id AS userId,u.name,${counts} FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL GROUP BY w.assignee_id,u.name`, params),
    query(db, `SELECT TOP (5) w.id,w.title,w.company,CONVERT(char(10),w.due_date,23) AS dueDate,u.name AS assigneeName,
        DATEDIFF(day,w.due_date,@today) AS days
      FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND ${plan.overdue}
      ORDER BY w.due_date,w.id`, params),
    plan.reports ? query(db, `SELECT user_id AS userId FROM team_reports
      WHERE kind='personal' AND week_start=@weekStart AND team_id=@team AND submitted_at IS NOT NULL`, params) : [],
    query(db, `SELECT k.kind,${plan.bucketOf('k.day')} AS week,COUNT(*) AS n
      FROM team_work w CROSS APPLY (VALUES ('due',w.due_date),('done',CASE WHEN w.status='DONE' THEN w.completed_date END),
          ('overdue',CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN w.due_date END)) k(kind,day)
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND k.day BETWEEN @trendStart AND @trendEnd
      GROUP BY k.kind,${plan.bucketOf('k.day')}`, params),
    query(db, `SELECT c.user_id AS userId,${counts},SUM(CASE WHEN w.status<>'DONE' THEN 1 ELSE 0 END) AS memberOpen
      FROM team_work w JOIN team_work_collaborators c ON c.work_id=w.id JOIN team_users cu ON cu.id=c.user_id
      WHERE w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND cu.is_active=1 AND (cu.team_id=@team OR cu.managed_team_id=@team) GROUP BY c.user_id`, params),
    period ? query(db, `SELECT ${insightColumns(period.all ? '' : '@periodStart', '@periodEnd', '')}${period.all ? '' : ',' + insightColumns('@prevStart', '@prevEnd', 'prev')}
      FROM team_work w WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL`, { ...params, ...previousMonth(plan) }) : [],
    query(db, `SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND w.status<>'DONE' AND (
        w.team_id=@team AND EXISTS (SELECT 1 FROM team_work_collaborators c JOIN team_users cu ON cu.id=c.user_id
          WHERE c.work_id=w.id AND ISNULL(COALESCE(cu.managed_team_id,cu.team_id),0)<>@team)
        OR ISNULL(w.team_id,0)<>@team AND EXISTS (SELECT 1 FROM team_work_collaborators c JOIN team_users cu ON cu.id=c.user_id
          WHERE c.work_id=w.id AND COALESCE(cu.managed_team_id,cu.team_id)=@team))`, params),
    // 다른 달을 볼 때 기한 초과 카드에 함께 적는 '지금' 건수(2026-12-30).
    period?.month && !plan.reports ? query(db, `SELECT COUNT(*) AS lateNow FROM team_work w
      WHERE w.team_id=@team AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND w.status<>'DONE' AND w.due_date<@today`, params) : [],
  ])
  const trendCount = (kind, start) => Number(trendRows.find(row => row.kind === kind && row.week === start)?.n ?? 0)
  const byUser = new Map(perAssignee.map(row => [row.userId, numbers(row)]))
  const byCollaborator = new Map(perCollaborator.map(row => [row.userId, row]))
  const memberRows = members.map(member => {
    const own = byUser.get(member.id) ?? zero, joined = byCollaborator.get(member.id), extra = numbers(joined)
    return { id: member.id, name: member.name, lead: !!member.lead,
      ...Object.fromEntries(keys.map(key => [key, own[key] + extra[key]])),
      memberOpen: Number(joined?.memberOpen ?? 0), memberOverdue: extra.overdue }
  })
  // 팀을 떠났거나 비활성인 사람이 맡은 팀 업무도 팀 숫자에는 들어가므로 따로 한 줄로 보인다.
  const memberIds = new Set(members.map(member => member.id))
  const former = perAssignee.filter(row => !memberIds.has(row.userId)).map(row => ({ id: row.userId, name: row.name, former: true, ...numbers(row) }))
  const totals = Object.fromEntries(keys.map(key => [key, perAssignee.reduce((sum, row) => sum + Number(row[key] ?? 0), 0)]))
  const submittedIds = new Set(submitted.map(row => row.userId))
  const week = weekBounds(today)
  return Response.json({
    ...week,
    ...(period && { period: period.all ? 'all' : period.month, periodStart: plan.periodStart ?? null, periodEnd: plan.periodEnd ?? null }),
    totals,
    shared: Number(shared?.n ?? 0),
    ...(late && { overdueNow: Number(late.lateNow ?? 0) }),
    insight: period ? { current: insightOf(flow, ''), previous: period.all ? null : insightOf(flow, 'prev') } : null,
    members: [...memberRows, ...former],
    oldestOverdue: oldest,
    trendUnit: plan.unit,
    trend: plan.buckets.map(start => ({ weekStart: start, due: trendCount('due', start), done: trendCount('done', start), overdue: trendCount('overdue', start) })),
    // 주간보고 제출·미제출은 팀원 누구나 본다(2026-12-11 사용자 결정). 지난달·전체 보기에서는 이번 주 보고와 맞지 않아 보내지 않는다.
    reports: plan.reports ? {
      submitted: members.filter(member => submittedIds.has(member.id)).map(member => member.name),
      missing: members.filter(member => !submittedIds.has(member.id)).map(member => member.name),
    } : null,
  })
}

export async function companyOverview(db, user, today = seoulToday(), period) {
  if (!canViewAll(user)) throw new ApiError(403, 'FORBIDDEN', '전사 현황을 보려면 다른 팀 업무 조회 권한이 필요합니다.')
  const plan = periodPlan(period, today)
  const numbers = row => Object.fromEntries(plan.keys.map(key => [key, Number(row?.[key] ?? 0)]))
  const rows = await query(db, `SELECT t.id,t.name,t.kind,
      (SELECT name FROM team_users l WHERE l.managed_team_id=t.id AND l.is_active=1) AS leadName,
      (SELECT COUNT(*) FROM team_users m WHERE m.is_active=1 AND (m.team_id=t.id OR m.managed_team_id=t.id)) AS memberCount,
      (SELECT COUNT(*) FROM team_reports r JOIN team_users ru ON ru.id=r.user_id
        WHERE r.team_id=t.id AND r.kind='personal' AND r.week_start=@weekStart AND r.submitted_at IS NOT NULL
          AND ru.is_active=1 AND (ru.team_id=t.id OR ru.managed_team_id=t.id)) AS reportsSubmitted,
      ${plan.keys.map(key => 's.' + key).join(',')}
    FROM teams t OUTER APPLY (SELECT ${plan.counts} FROM team_work w WHERE w.team_id=t.id AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL) s
    ORDER BY t.sort_order,t.id`, plan.params)
  const week = weekBounds(today)
  return Response.json({ ...week, ...(period && { period: period.all ? 'all' : period.month }), reports: plan.reports,
    teams: rows.map(row => ({ id: row.id, name: row.name, kind: row.kind, leadName: row.leadName,
      memberCount: row.memberCount, reportsSubmitted: row.reportsSubmitted, ...numbers(row) })) })
}
