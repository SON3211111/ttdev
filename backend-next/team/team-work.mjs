import { query } from '../db/db.mjs'
import { calendarEvents, calendarTransaction } from './calendar-events.mjs'
import { queryWorkList } from './work-list-queries.mjs'
import { notifyTrashed, notifyWork } from './team-notifications.mjs'
import { found } from '../lib/http.mjs'
import { workAttachments } from './team-work-files.mjs'
import { canManageTeam, canViewMeetings } from './team-auth.mjs'
import { registerCompany } from './companies.mjs'
import { assertCategories } from './work-categories.mjs'
import { ApiError, assertSameVersion, body, calendarMonth, choice, date, invalid, queryKeys, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'

// 업무 구분: 팀 유형과 상관없이 모두 같은 목록(work_categories 표, work-categories.mjs)에서 여러 개 고른다.
// category는 처음 고른 대표 구분(캘린더 색), categories는 고른 순서대로 전부(쉼표로 이음, 집계·검색은 전부 포함).
// 예전 행·직접 넣은 행은 categories가 비어 있을 수 있어 읽을 때 COALESCE(categories,category)로 본다.
const categoryList = 'COALESCE(w.categories,w.category)'
// 쉼표로 이은 구분 목록에 code가 들어 있는지(SQL 조건). code는 이 파일에 적은 기본 구분만 넣는다(요청 값은 매개변수로 넣는다).
const hasCategory = (column, code) => `CHARINDEX(',${code},',','+${column}+',')>0`
export const alertOptions = ['90일 전', '30일 전', '7일 전', '3일 전', '1일 전', '당일']
const statuses = ['WAITING', 'IN_PROGRESS', 'DONE']
const fields = ['title', 'company', 'category', 'categories', 'startDate', 'dueDate', 'notes', 'status', 'assigneeId', 'collaboratorIds', 'time', 'endTime', 'alerts', 'repeat']
const deliveryFields = ['title', 'startDate', 'dueDate', 'assigneeId', 'time', 'endTime', 'alerts', 'repeat']
const projection = `w.id,w.title,w.company,w.category,${categoryList} AS categoryList,w.notes,w.status,w.company_visible AS companyVisible,w.company_team_id AS companyTeamId,w.assignee_id AS assigneeId,
  w.created_by AS createdBy,creator.name AS createdByName,w.created_at AS createdAt,
  u.name AS assigneeName,(SELECT q.id FROM team_work q WHERE q.id=w.source_quote_id AND q.deleted_at IS NULL) AS sourceQuoteId,CONVERT(char(10),w.start_date,23) AS startDate,
  CONVERT(char(10),w.due_date,23) AS dueDate,CONVERT(char(10),w.completed_date,23) AS completedDate,
  CONVERT(char(5),w.work_time,108) AS time,CONVERT(char(5),w.end_time,108) AS endTime,
  w.reminder_offsets AS alertJson,w.reminder_repeat AS repeat,w.edit_version AS version,w.team_id AS workTeamId,
  (SELECT c.user_id AS id,cu.name,COALESCE(cu.managed_team_id,cu.team_id) AS teamId,ct.name AS teamName
    FROM team_work_collaborators c JOIN team_users cu ON cu.id=c.user_id LEFT JOIN teams ct ON ct.id=COALESCE(cu.managed_team_id,cu.team_id)
    WHERE c.work_id=w.id ORDER BY cu.name,c.user_id FOR JSON PATH) AS collaboratorJson`
// '팀원 업무 수정·삭제' 권한(2026-12-29): 담당자가 아니어도 자기 팀 업무를 고치고 지우고 담당자를 바꾼다. 전체 공개 업무는 등록한 팀 기준.
// 개인 업무는 팀이 없어 해당하지 않고, 멤버로만 걸친 다른 팀 업무도 빠진다. 공개 범위 옮기기는 담당자만 한다.
// 관리자는 모든 팀의 업무와 전체 공개 업무를 이렇게 관리한다(2026-12-29 사용자 결정, 개인 업무는 제외).
const owningTeam = work => (work.companyVisible ? work.companyTeamId : work.workTeamId) ?? null
export const managesTeamWork = (user, work) => user.isAdmin ? !!work.companyVisible || work.workTeamId != null
  : !!user.canManageTeamWork && user.teamId != null && owningTeam(work) === user.teamId
const forbidden = () => new ApiError(403, 'FORBIDDEN', '업무를 변경할 권한이 없습니다.')

export async function teamDashboard(db, scope) {
  const today = seoulToday()
  const weekEnd = shiftDay(today, (7 - new Date(today).getUTCDay()) % 7)
  const [, monthEnd] = calendarMonth(new URLSearchParams({ month: today.slice(0, 7) }))
  const end = weekEnd > monthEnd ? weekEnd : monthEnd
  const items = await readWork(db, "w.status<>'DONE' AND w.start_date<=@end", { end }, false, scope)
  const scheduled = items.filter(item => item.dueDate >= today)
  return Response.json({
    today: scheduled.filter(item => item.startDate <= today),
    overdue: items.filter(item => item.dueDate < today),
    week: scheduled.filter(item => item.startDate <= weekEnd),
    month: scheduled.filter(item => item.startDate <= monthEnd),
  })
}

export async function teamBriefing(db, user, today = seoulToday()) {
  const tomorrow = shiftDay(today, 1)
  const rows = await query(db, `WITH briefing AS (
    SELECT w.id,w.title,CONVERT(char(10),w.due_date,23) AS dueDate,
      CASE WHEN w.personal_owner_id IS NULL THEN CONCAT('work/',w.id,'?team=',w.team_id)
           ELSE CONCAT('personal-work/',w.id) END AS route,
      CASE WHEN w.due_date<@today THEN 'overdue' WHEN w.due_date=@today THEN 'dueToday' ELSE 'tomorrow' END AS groupName
    FROM team_work w
    WHERE w.status<>'DONE' AND w.deleted_at IS NULL
      AND (w.personal_owner_id=@owner OR (w.personal_owner_id IS NULL AND w.team_id=@team))
      AND (w.due_date<=@today OR w.start_date=@tomorrow OR w.due_date=@tomorrow)
  ), ranked AS (
    SELECT *, COUNT(*) OVER(PARTITION BY groupName) AS total,
      ROW_NUMBER() OVER(PARTITION BY groupName ORDER BY dueDate,id) AS position
    FROM briefing
  )
  SELECT groupName,total,title,route,dueDate FROM ranked WHERE position<=3 ORDER BY groupName,position`,
  { today, tomorrow, owner: user.id, team: user.teamId })
  const groups = { dueToday: { total: 0, items: [] }, overdue: { total: 0, items: [] }, tomorrow: { total: 0, items: [] } }
  for (const { groupName, total, ...item } of rows) {
    groups[groupName].total = total
    groups[groupName].items.push(item)
  }
  return Response.json({ date: today, ...groups })
}

// 이 공간(팀·개인·전체 공개)에서 볼 수 있는 업무만 고르는 조건. 목록·업체 집계가 같은 조건을 쓴다.
function scopeCondition(scope, parameters) {
  if (!scope?.team && !scope?.owner && !scope?.company) throw new Error('Work scope is required')
  // 전사 공개 업무는 팀 캘린더에 모두 함께 보인다. 관리자처럼 다른 팀을 골라 볼 때도 그 팀 직원이 보는 것과 같다
  // (2026-12-21 사용자 결정: 전에는 다른 팀 조회 때 그 팀이 등록한 공개 업무만 보여, 관리자가 만든 소속 없는 공개 업무가 어느 팀에서도 안 보였다).
  const sharedCondition = ' OR w.company_visible=1'
  // 협업(2026-12-21 사용자 결정): 업무는 1개이고, 협업자로 들어간 사람의 팀 캘린더·업무 목록에도 함께 보인다(사람 단위, 그 사람의 지금 팀).
  const collaboratorCondition = ` OR w.personal_owner_id IS NULL AND EXISTS (SELECT 1 FROM team_work_collaborators c JOIN team_users cu ON cu.id=c.user_id
      WHERE c.work_id=w.id AND COALESCE(cu.managed_team_id,cu.team_id)=@workspaceTeam)`
  // 다른 부서 캘린더(티앤테크 > 부서)는 그 부서의 전체 공개 업무만 보인다. 다만 내가 주담당자·멤버인 그 부서 업무는 함께 보인다(2026-12-21 사용자 요청).
  // 그 부서가 주담당 팀이거나 그 부서 사람이 멤버로 들어간 업무 중, 보는 사람이 주담당자·멤버인 것.
  const mine = `w.personal_owner_id IS NULL AND (w.assignee_id=@viewer OR EXISTS (SELECT 1 FROM team_work_collaborators c WHERE c.work_id=w.id AND c.user_id=@viewer))
    AND (w.team_id=@companyTeam OR EXISTS (SELECT 1 FROM team_work_collaborators c JOIN team_users cu ON cu.id=c.user_id WHERE c.work_id=w.id AND COALESCE(cu.managed_team_id,cu.team_id)=@companyTeam))`
  const condition = scope.companyTeam ? `(w.company_visible=1 AND w.company_team_id=@companyTeam${scope.viewer ? ' OR ' + mine : ''})`
    : scope.company ? 'w.company_visible=1' : scope.owner ? 'w.personal_owner_id=@workspaceOwner'
    : `(w.team_id=@workspaceTeam AND w.personal_owner_id IS NULL${collaboratorCondition}${scope.includeCompany ? sharedCondition : ''})`
  const bindings = scope.companyTeam ? { ...parameters, companyTeam: scope.companyTeam, ...(scope.viewer && { viewer: scope.viewer }) }
    : scope.company ? parameters : scope.owner ? { ...parameters, workspaceOwner: scope.owner } : { ...parameters, workspaceTeam: scope.team }
  return { condition, bindings }
}

export async function readWork(db, where, parameters, lock, scope, { share = false } = {}) {
  const { condition, bindings } = scopeCondition(scope, parameters)
  const statement = `SELECT ${projection} FROM team_work w ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
    JOIN team_users u ON u.id=w.assignee_id JOIN team_users creator ON creator.id=w.created_by
    WHERE (${where}) AND w.deleted_at IS NULL AND ${condition} ORDER BY w.due_date,w.id`
  const rows = await (share ? queryWorkList : query)(db, statement, bindings)
  const today = seoulToday()
  return rows.map(({ alertJson, categoryList, collaboratorJson, ...row }) => ({ ...row, categories: String(categoryList || row.category).split(',').filter(Boolean),
    collaborators: collaboratorJson ? JSON.parse(collaboratorJson) : [],
    alerts: JSON.parse(alertJson), overdue: row.status !== 'DONE' && row.dueDate < today }))
}

function workId(value) {
  if (!/^\d+$/.test(String(value)) || +value < 1 || +value > 2147483647) invalid()
  return +value
}

// 같은 팀 구성원 누구나 다른 팀원에게 배정할 수 있고(2026-12-11), 같은 팀 사람에게만 배정합니다. 개인 공간 업무의 담당자는 본인입니다.
async function assignee(db, user, value, fallback, scope) {
  if (value === undefined) return fallback
  const id = workId(value)
  if (id === fallback) return fallback
  if (!scope.managed && !canManageTeam(user, scope.team)) throw forbidden()
  const [member] = await query(db, 'SELECT id FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id=@id AND (team_id=@team OR managed_team_id=@team) AND is_active=1', { id, team: scope.team })
  if (!member) validate('assigneeId', '팀원을 선택해 주세요.')
  return id
}

// 협업자(2026-12-21 사용자 결정): 사람 단위로 회사의 누구나(같은 팀 동료 포함) 넣는다. 주담당자는 빼고 최대 20명.
// 개인 공간 업무에는 두지 않는다. 이미 들어 있는 사람은 그사이 비활성이 되어도 그대로 둘 수 있고, 새로 넣는 사람만 활성인지 본다.
async function collaboratorValues(db, value, assigneeId, scope, current = []) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 20) validate('collaboratorIds', '멤버는 20명까지 넣을 수 있어요.')
  const ids = [...new Set(value.map(workId))].filter(id => id !== assigneeId)
  if (ids.length && scope.owner) validate('collaboratorIds', '개인 업무에는 멤버를 넣을 수 없어요.')
  const added = ids.filter(id => !current.includes(id))
  if (added.length) {
    const rows = await query(db, 'SELECT id FROM team_users WHERE is_active=1 AND id IN (SELECT CAST(value AS int) FROM OPENJSON(@ids))', { ids: JSON.stringify(added) })
    if (rows.length !== added.length) validate('collaboratorIds', '멤버를 다시 골라 주세요.')
  }
  return ids
}

async function saveCollaborators(db, id, ids) {
  await query(db, `DELETE FROM team_work_collaborators WHERE work_id=@id;
    INSERT INTO team_work_collaborators(work_id,user_id) SELECT @id,CAST(value AS int) FROM OPENJSON(@ids)`, { id, ids: JSON.stringify(ids) })
}

// 이력에 메모 원문은 남기지 않고 고쳤다는 것만 남긴다.
const noteChange = { before: '이전 내용', after: '수정함' }
const sameIds = (a, b) => a.length === b.length && a.every(id => b.includes(id))

// 구분: categories(배열, 고른 순서) 또는 예전 방식의 category 하나. 둘 다 없으면 수정 때는 기존 값을 유지한다.
async function categoryValues(db, input, current) {
  // 대표 구분만 보내는 예전 요청이 대표를 그대로 두면 추가 구분도 지우지 않는다.
  const keep = current && (input.category === undefined || input.category === current.category)
  const picked = input.categories !== undefined ? input.categories
    : keep ? current.categories ?? [current.category] : input.category !== undefined ? [input.category] : undefined
  if (!Array.isArray(picked) || !picked.length || !await assertCategories(db, picked)) validate('categories', '업무 구분을 하나 이상 골라 주세요.')
  const list = [...new Set(picked)]
  return { category: list[0], categories: list.join(',') }
}

async function workValues(db, input, current) {
  const startDate = date(input.startDate, 'startDate')
  const dueDate = date(input.dueDate, 'dueDate')
  if (dueDate < startDate) validate('dueDate', '마감일은 시작일보다 빠를 수 없습니다.')
  const time = input.time === undefined ? current?.time ?? null : text(input.time, 'time', 5)
  const endTime = input.endTime === undefined ? current?.endTime ?? null : text(input.endTime, 'endTime', 5)
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) validate('time', '시간을 확인해 주세요.')
  if (endTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime)) validate('endTime', '종료 시각을 확인해 주세요.')
  if (startDate === dueDate && time && endTime && endTime < time) validate('endTime', '종료 시각은 시작 시각보다 빠를 수 없습니다.')
  const alerts = input.alerts === undefined ? current?.alerts ?? [] : input.alerts
  if (!Array.isArray(alerts) || alerts.length > alertOptions.length || alerts.some(value => !alertOptions.includes(value))) {
    validate('alerts', '알림 시점을 확인해 주세요.')
  }
  const repeat = choice(input.repeat ?? current?.repeat ?? '없음', 'repeat', ['없음', '매일', '매주'])
  return {
    title: text(input.title, 'title', 100, true),
    company: text(input.company, 'company', 160),
    notes: text(input.notes, 'notes', 2000),
    startDate, dueDate,
    ...await categoryValues(db, input, current),
    status: choice(input.status, 'status', statuses),
    today: seoulToday(),
    time, endTime, alertJson: JSON.stringify([...new Set(alerts)]), repeat: alerts.length ? repeat : '없음',
  }
}

// 회의 후속 업무 등록(team-meetings.mjs)도 같은 검증·권한(같은 팀 누구에게나 맡길 수 있음)으로 업무를 만든다.
export async function create(db, input, user, scope, changed, sourceQuoteId = null) {
  const value = await workValues(db, input, null)
  if (!scope.owner) value.company = await registerCompany(db, value.company, user.id)
  const assigneeId = await assignee(db, user, input.assigneeId, user.id, scope)
  const collaboratorIds = await collaboratorValues(db, input.collaboratorIds, assigneeId, scope) ?? []
  const [{ id }] = await query(db, `INSERT INTO team_work(title,company,notes,category,categories,start_date,due_date,status,assignee_id,created_by,source_quote_id,completed_date,personal_owner_id,team_id,work_time,end_time,reminder_offsets,reminder_repeat,company_visible,company_team_id)
    OUTPUT inserted.id VALUES (@title,@company,@notes,@category,@categories,@startDate,@dueDate,@status,@assigneeId,@createdBy,@sourceQuoteId,
    CASE WHEN @status='DONE' THEN CONVERT(date,@today) END,@owner,@team,@time,@endTime,@alertJson,@repeat,@companyVisible,@companyTeam)`,
  { ...value, assigneeId, createdBy: user.id, sourceQuoteId, owner: scope.owner ?? null, team: scope.team ?? null,
    companyVisible: scope.company ? 1 : 0, companyTeam: scope.company ? user.teamId ?? null : null })
  if (collaboratorIds.length) await saveCollaborators(db, id, collaboratorIds)
  const [saved] = await readWork(db, 'w.id=@id', { id }, false, scope)
  await notifyWork(db, user, null, saved)
  changed(scope, saved)
  return Response.json(saved, { status: 201 })
}

// 목록 범위(한 가지만): scope=all 전체(업체 관리), scope=summary 이번 달 현황(KPI·오늘·알림·지연·이번 달 완료),
// from·to 기간과 겹치는 업무(캘린더에 보이는 범위), completed=YYYY-MM|all 그 달(또는 전체)에 완료한 업무, month(기본 이번 달).
function rangeCondition(params, bindings) {
  const range = params.get('scope'), keys = ['scope', 'month', 'from', 'to', 'completed'].filter(key => params.has(key))
  if (keys.length > (params.has('from') ? 2 : 1) || (range && !['all', 'summary'].includes(range))) invalid()
  if (range === 'all') return '1=1'
  if (range === 'summary') {
    // 사용자 결정(2026-11-24): 캘린더 화면의 현황 숫자와 목록(오늘·이번 주·완료·알림)은 이번 달 업무만 셉니다.
    // 이번 달과 기간이 겹치는 업무와 이번 달에 완료한 업무를 읽습니다.
    // 사용자 결정(2026-12-11): 기한 초과(지연)만은 달과 상관없이 안 끝난 것을 모두 읽는다. 지난달 마감한 미완료 업무가
    // 1일이 되면 지연 목록에서 사라지던 문제. 다른 목록은 이번 달과 겹치는 업무만 보므로 영향이 없다.
    // 사용자 결정(2026-12-30): 다음 달에 시작해도 이번 주 안에 시작하거나 알림을 켠 업무는 읽는다(월말에 '이번 주 예정'과 '오늘 알림 업무'에서 빠지던 문제).
    const today = seoulToday()
    const [start, end] = calendarMonth(new URLSearchParams({ month: today.slice(0, 7) }))
    Object.assign(bindings, { start, end, weekEnd: shiftDay(today, (7 - new Date(today).getUTCDay()) % 7) })
    return "(w.start_date<=@end AND w.due_date>=@start OR w.completed_date BETWEEN @start AND @end OR w.status<>'DONE' AND (w.due_date<@start OR w.start_date>@end AND (w.start_date<=@weekEnd OR w.reminder_offsets<>N'[]')))"
  }
  if (params.has('completed')) {
    const month = params.get('completed')
    if (month === 'all') return "w.status='DONE'"
    const [start, end] = calendarMonth(new URLSearchParams({ month }))
    Object.assign(bindings, { start, end })
    return "w.status='DONE' AND w.completed_date BETWEEN @start AND @end"
  }
  if (params.has('from') || params.has('to')) {
    const start = date(params.get('from'), 'from'), end = date(params.get('to'), 'to')
    // 업무 목록 화면이 1년치를 한 번에 읽는다(2026-12-29, 전에는 62일).
    if (end < start || Date.parse(end) - Date.parse(start) > 366 * 86_400_000) invalid()
    Object.assign(bindings, { start, end })
    // 기간 안에 완료한 업무도 함께 읽어, 캘린더에서 본 달의 완료 건수를 셀 수 있게 합니다.
    return '(w.start_date<=@end AND w.due_date>=@start OR w.completed_date BETWEEN @start AND @end)'
  }
  const [start, end] = calendarMonth(new URLSearchParams({ month: params.get('month') ?? seoulToday().slice(0, 7) }))
  Object.assign(bindings, { start, end })
  return 'w.start_date<=@end AND w.due_date>=@start'
}

// 업체 관리 목록: 업체마다 한 줄(업무 전체를 내려보내지 않고 서버에서 센다).
// 담당자는 가장 최근에 시작한 업무의 담당자, 최근 미팅일은 오늘까지의 업무협의(MEETING) 중 가장 늦은 날, 다음 미팅은 내일부터 가장 이른 날,
// 진행 업무 구분은 아직 안 끝난 업무의 구분이다. 업체의 업무 이력은 열 때 work?scope=all&company=로 따로 읽는다.
// 업체 대시보드(2026-12-15): 상태별 건수, 기한 초과(미완료인데 마감일이 오늘 전), 마지막 활동일(오늘까지 시작한 업무의 시작일·완료일 중 늦은 날),
// 업무 구분별 건수, 완료한 견적과 그중 납품으로 이어진 견적 수(source_quote_id)도 함께 센다.
async function companies(db, scope, today = seoulToday()) {
  const { condition, bindings } = scopeCondition(scope, {})
  bindings.companyToday = today
  const rows = await query(db, `WITH s AS (
      SELECT w.company,w.status,${categoryList} AS cats,w.start_date,w.due_date,w.completed_date,u.name AS assigneeName,
        CASE WHEN ${hasCategory(categoryList, 'QUOTE')} AND w.status='DONE' AND EXISTS(SELECT 1 FROM team_work d WHERE d.source_quote_id=w.id AND d.deleted_at IS NULL) THEN 1 ELSE 0 END AS delivered,
        ROW_NUMBER() OVER(PARTITION BY w.company ORDER BY w.start_date DESC,w.id DESC) AS position
      FROM team_work w JOIN team_users u ON u.id=w.assignee_id
      WHERE LEN(LTRIM(RTRIM(ISNULL(w.company,N''))))>0 AND w.deleted_at IS NULL AND ${condition})
    SELECT s.company AS name,COUNT(*) AS total,SUM(CASE WHEN s.status<>'DONE' THEN 1 ELSE 0 END) AS openCount,
      SUM(CASE WHEN s.status='WAITING' THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN s.status='IN_PROGRESS' THEN 1 ELSE 0 END) AS inProgress,
      SUM(CASE WHEN s.status='DONE' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN s.status<>'DONE' AND s.due_date<@companyToday THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN ${hasCategory('s.cats', 'QUOTE')} AND s.status='DONE' THEN 1 ELSE 0 END) AS quotesDone,
      SUM(s.delivered) AS quotesDelivered,
      CONVERT(char(10),MAX(CASE WHEN ${hasCategory('s.cats', 'MEETING')} AND s.start_date<=@companyToday THEN s.start_date END),23) AS recentMeeting,
      CONVERT(char(10),MIN(CASE WHEN ${hasCategory('s.cats', 'MEETING')} AND s.start_date>@companyToday THEN s.start_date END),23) AS nextMeeting,
      CONVERT(char(10),MAX(CASE WHEN s.start_date<=@companyToday THEN s.start_date END),23) AS lastStart,
      CONVERT(char(10),MAX(s.completed_date),23) AS lastDone,
      MAX(CASE WHEN s.position=1 THEN s.assigneeName END) AS ownerName,
      (SELECT STRING_AGG(d.value,',') FROM (SELECT DISTINCT x.value FROM s o CROSS APPLY STRING_SPLIT(o.cats,',') x WHERE o.company=s.company AND o.status<>'DONE') d) AS openCategories,
      (SELECT STRING_AGG(c.value+':'+CAST(c.n AS varchar(10)),',') FROM (SELECT x.value,COUNT(*) AS n FROM s o CROSS APPLY STRING_SPLIT(o.cats,',') x WHERE o.company=s.company GROUP BY x.value) c) AS categoryCounts
    FROM s GROUP BY s.company ORDER BY s.company`, bindings)
  return Response.json(rows.map(({ openCategories, categoryCounts, lastStart, lastDone, ...row }) => ({
    ...row,
    openCategories: openCategories ? openCategories.split(',') : [],
    categories: Object.fromEntries((categoryCounts ? categoryCounts.split(',') : []).map(pair => { const [key, count] = pair.split(':'); return [key, Number(count)] })),
    lastActivity: [lastStart, lastDone].filter(Boolean).sort().at(-1) ?? null,
  })))
}

async function list(db, params, scope) {
  queryKeys(params, ['month', 'from', 'to', 'completed', 'assignee', 'category', 'status', 'search', 'scope', 'includeCompany', 'company'])
  const bindings = {}
  const conditions = [rangeCondition(params, bindings)]
  if (params.has('company')) {
    bindings.company = text(params.get('company'), 'company', 160)
    if (!bindings.company) invalid()
    conditions.push('w.company=@company')
  }
  if (params.has('assignee')) {
    bindings.assignee = workId(params.get('assignee'))
    conditions.push('w.assignee_id=@assignee')
  }
  if (params.has('category')) {
    // 고른 구분 중 하나라도 맞으면 포함(대표 구분만 보지 않음).
    bindings.category = text(params.get('category'), 'category', 12, true)
    conditions.push(`CHARINDEX(','+@category+',',','+${categoryList}+',')>0`)
  }
  if (params.has('status')) {
    bindings.status = choice(params.get('status'), 'status', statuses)
    conditions.push('w.status=@status')
  }
  const search = text(params.get('search'), 'search', 100)
  if (search) {
    bindings.search = search
    conditions.push('(CHARINDEX(@search,w.title)>0 OR CHARINDEX(@search,w.company)>0)')
  }
  const includeCompany = params.has('includeCompany')
  if (includeCompany && (!scope.team || params.get('includeCompany') !== '1' || !params.has('from') || !params.has('to'))) invalid()
  return Response.json(await readWork(db, conditions.join(' AND '), bindings, false, { ...scope, includeCompany }, { share: true }))
}

export async function teamWork(db, request, path, params, user, scope) {
  if (!path.length && request.method === 'GET') return list(db, params, scope)
  if (path.length === 1 && path[0] === 'events' && request.method === 'GET') {
    queryKeys(params, ['from', 'to', 'overdue'])
    if (!params.has('from') || !params.has('to') || params.has('overdue') && params.get('overdue') !== '1') invalid()
    const overdue = params.has('overdue')
    params.delete('overdue')
    const range = {}
    rangeCondition(params, range)
    return calendarEvents(db, request, user, scope, range, overdue)
  }
  if (path.length === 1 && path[0] === 'companies' && request.method === 'GET') {
    queryKeys(params, [])
    return companies(db, scope)
  }
  if (!path.length && request.method === 'POST') {
    const input = await body(request, fields)
    return calendarTransaction(db, (tx, changed) => create(tx, input, user, scope, changed))
  }
  if (![1, 2, 3].includes(path.length)) return
  const id = workId(path[0])
  const read = async (source, lock) => found((await readWork(source, 'w.id=@id', { id }, lock, scope))[0], 'WORK')
  // 2026-12-17: 팀 업무도 담당자 본인만 고친다. 같은 팀 동료는 조회만.
  // 2026-12-29: '팀원 업무 수정·삭제' 권한을 받은 직원은 자기 팀 업무를 담당자처럼 관리한다.
  // 2026-12-21 협업: 협업자도 내용·상태·메모·첨부를 고친다. 삭제·공개 범위 옮기기·주담당자/협업자 바꾸기·납품 잇기는 주담당자만.
  const canManage = work => work.assigneeId === user.id || managesTeamWork(user, work)
  const canEdit = work => canManage(work) || work.collaborators.some(person => person.id === user.id)
  // 담당자도 멤버도 아닌 사람(팀원 업무 수정·삭제 권한)이 고치면 내용까지 이력에 남긴다.
  const outsider = work => work.assigneeId !== user.id && !work.collaborators.some(person => person.id === user.id)
  if (path[1] === 'attachments') {
    return workAttachments(db, request, params, id, path[2] ? workId(path[2]) : undefined, user.id, read, canEdit)
  }
  if (path.length === 1 && request.method === 'GET') return Response.json(await read(db))
  if (path.length === 2 && path[1] === 'meetings' && request.method === 'GET') {
    await read(db)
    if (!scope.team || (scope.team !== user.teamId && !canViewMeetings(user))) return Response.json([])
    return Response.json(await query(db, `SELECT m.kind,CONVERT(char(10),m.meeting_date,23) AS day,m.title
      FROM team_meetings m WHERE m.team_id=@team
        AND EXISTS (SELECT 1 FROM OPENJSON(m.work_ids) w WHERE w.type=2 AND TRY_CONVERT(int,w.value)=@id)
      ORDER BY m.meeting_date DESC,m.kind`, { team: scope.team, id }))
  }
  if (path.length === 2 && path[1] === 'history' && request.method === 'GET') {
    await read(db)
    const rows = await query(db, `SELECT TOP (100) h.id,u.name AS actorName,h.changed_at AS changedAt,h.changes
      FROM team_work_history h JOIN team_users u ON u.id=h.actor_id
      WHERE h.work_id=@id ORDER BY h.id DESC`, { id })
    return Response.json(rows.map(row => ({ ...row, changes: JSON.parse(row.changes) })))
  }
  // 메모 자동 저장: 메모만 바꾼다(아직 저장하지 않은 다른 칸은 건드리지 않음). 변경 이력에는 남기지 않는다.
  if (path.length === 2 && path[1] === 'notes' && request.method === 'PUT') {
    const input = await body(request, ['notes', 'baseVersion'])
    const notes = text(input.notes, 'notes', 2000)
    return calendarTransaction(db, async (tx, changed) => {
      const current = await read(tx, true)
      if (!canEdit(current)) throw forbidden()
      assertSameVersion(input.baseVersion, current.version)
      if (current.notes === notes) return Response.json({ notes, version: current.version })
      const [{ version }] = await query(tx, `UPDATE team_work SET notes=@notes,edit_version=NEWID()
        OUTPUT inserted.edit_version AS version WHERE id=@id`, { id, notes })
      // 자동 저장이라 같은 사람의 메모 수정은 한 시간에 한 번만 남긴다.
      if (outsider(current)) {
        await query(tx, `IF NOT EXISTS (SELECT 1 FROM team_work_history WHERE work_id=@id AND actor_id=@actor AND changes=@changes AND changed_at>DATEADD(hour,-1,SYSUTCDATETIME()))
          INSERT INTO team_work_history(work_id,actor_id,changes) VALUES (@id,@actor,@changes)`, { id, actor: user.id, changes: JSON.stringify({ notes: noteChange }) })
      }
      changed(scope, current)
      return Response.json({ notes, version })
    })
  }
  if (path.length === 2 && path[1] === 'delivery' && request.method === 'POST') {
    const input = await body(request, deliveryFields)
    return calendarTransaction(db, async (tx, changed) => {
      const source = await read(tx, true)
      if (!canManage(source) || user.isAdmin && source.assigneeId !== user.id) throw forbidden()
      if (!source.categories.includes('QUOTE') || source.status !== 'DONE') validate('sourceQuoteId', '완료된 견적만 납품으로 이을 수 있습니다.')
      return create(tx, { ...input, company: source.company, notes: source.notes, category: 'DELIVERY', status: 'WAITING' }, user, scope, changed, id)
    })
  }
  // 상태만 바꾸기(칸반 이동·완료 체크, 2026-12-11): 다른 칸은 서버에 있는 값 그대로 둔다.
  // 예전에는 화면에 들고 있던 업무 전체를 다시 보내, 그사이 동료가 바꾼 마감일·메모를 되돌릴 수 있었다.
  if (path.length === 2 && path[1] === 'status' && request.method === 'PUT') {
    const input = await body(request, ['status'])
    const status = choice(input.status, 'status', statuses)
    return calendarTransaction(db, async (tx, changed) => {
      const current = await read(tx, true)
      if (!canEdit(current)) throw forbidden()
      if (current.status === status) return Response.json(current)
      await query(tx, `UPDATE team_work SET status=@status,edit_version=NEWID(),
        completed_date=CASE WHEN @status='DONE' THEN COALESCE(completed_date,CONVERT(date,@today)) END WHERE id=@id`, { id, status, today: seoulToday() })
      const saved = await read(tx)
      await query(tx, 'INSERT INTO team_work_history(work_id,actor_id,changes) VALUES (@id,@actor,@changes)',
        { id, actor: user.id, changes: JSON.stringify({ status: { before: current.status, after: saved.status } }) })
      await notifyWork(tx, user, current, saved)
      changed(scope, current)
      changed(scope, saved)
      return Response.json(saved)
    })
  }
  if (path.length !== 1 || !['DELETE', 'PUT'].includes(request.method)) return
  const input = request.method === 'PUT' ? await body(request, [...fields, 'visibility', 'baseVersion']) : null
  return calendarTransaction(db, async (tx, changed) => {
    const current = await read(tx, true)
    if (!canEdit(current)) throw forbidden()
    if (!input && !canManage(current)) throw forbidden()
    if (!input) {
      // 휴지통(2026-12-22): 바로 지우지 않고 표시만 한다. 30일 뒤 완전 삭제·복원은 team-trash.mjs.
      await query(tx, `UPDATE team_work SET deleted_at=SYSUTCDATETIME(),deleted_by=@actor,edit_version=NEWID() WHERE id=@id;
        INSERT INTO team_work_history(work_id,actor_id,changes) VALUES (@id,@actor,@changes);`,
      { id, actor: user.id, changes: JSON.stringify({ trash: { before: '업무 목록', after: '휴지통' } }) })
      await notifyTrashed(tx, user, current)
      changed(scope, current)
      return new Response(null, { status: 204 })
    }
    assertSameVersion(input.baseVersion, current.version)
    const previousVisibility = scope.owner ? 'personal' : scope.company ? 'company' : 'team'
    const visibility = input.visibility === undefined ? previousVisibility
      : choice(input.visibility, 'visibility', ['personal', 'team', 'company'])
    const moving = visibility !== previousVisibility
    if (moving && current.assigneeId !== user.id) throw forbidden()
    if (moving && visibility === 'team' && !user.teamId) validate('visibility', '소속 팀이 있어야 팀원에게 공개할 수 있습니다.')
    const destination = !moving ? scope : visibility === 'personal' ? { owner: user.id }
      : visibility === 'company' ? { company: true } : { team: user.teamId }
    if (!canManage(current) && input.assigneeId !== undefined && workId(input.assigneeId) !== current.assigneeId) throw forbidden()
    const assigneeId = await assignee(tx, user, input.assigneeId, current.assigneeId,
      // 전체 공개 업무도 팀원 업무 수정·삭제 권한이 있으면 그 업무 팀의 사람에게 넘길 수 있다.
      !moving && managesTeamWork(user, current) ? { team: owningTeam(current), managed: true } : destination)
    const before = current.collaborators.map(person => person.id)
    const collaboratorIds = destination.owner ? []
      : await collaboratorValues(tx, input.collaboratorIds, assigneeId, destination, before) ?? before.filter(id => id !== assigneeId)
    const collaboratorsChanged = !sameIds(before, collaboratorIds)
    if (collaboratorsChanged && !canManage(current) && input.collaboratorIds !== undefined) throw forbidden()
    const value = await workValues(tx, input, current)
    if (!destination.owner) value.company = await registerCompany(tx, value.company, user.id)
    const scopeUpdate = moving ? ',personal_owner_id=@owner,team_id=@team,company_visible=@companyVisible,company_team_id=@companyTeam' : ''
    const scopeParams = moving ? { owner: destination.owner ?? null, team: destination.team ?? null,
      companyVisible: destination.company ? 1 : 0, companyTeam: destination.company ? scope.team ?? user.teamId ?? null : null } : {}
    await query(tx, `UPDATE team_work SET title=@title,company=@company,notes=@notes,category=@category,categories=@categories,
      start_date=@startDate,due_date=@dueDate,status=@status,assignee_id=@assigneeId,work_time=@time,end_time=@endTime,reminder_offsets=@alertJson,reminder_repeat=@repeat,edit_version=NEWID(),
      completed_date=CASE WHEN @status='DONE' THEN COALESCE(completed_date,CONVERT(date,@today)) END${scopeUpdate} WHERE id=@id`,
    { ...value, id, assigneeId, ...scopeParams })
    if (collaboratorsChanged) await saveCollaborators(tx, id, collaboratorIds)
    const [saved] = await readWork(tx, 'w.id=@id', { id }, false, destination)
    const changes = moving ? { visibility: { before: previousVisibility, after: visibility } } : {}
    for (const field of ['startDate', 'dueDate', 'time', 'endTime', 'status', 'assigneeId']) {
      if (current[field] !== saved[field]) {
        const displayField = field === 'assigneeId' ? 'assigneeName' : field
        changes[field] = { before: current[displayField], after: saved[displayField] }
      }
    }
    if (outsider(current)) {
      for (const field of ['title', 'company']) if ((current[field] ?? '') !== (saved[field] ?? '')) changes[field] = { before: current[field] || null, after: saved[field] || null }
      if (current.categories.join() !== saved.categories.join()) changes.categories = { before: current.categories.join(), after: saved.categories.join() }
      if ((current.notes ?? '') !== (saved.notes ?? '')) changes.notes = noteChange
    }
    if (collaboratorsChanged) {
      const names = work => work.collaborators.map(person => person.name).join(', ') || '없음'
      changes.collaborators = { before: names(current), after: names(saved) }
    }
    if (Object.keys(changes).length) {
      await query(tx, 'INSERT INTO team_work_history(work_id,actor_id,changes) VALUES (@id,@actor,@changes)',
        { id, actor: user.id, changes: JSON.stringify(changes) })
      await notifyWork(tx, user, current, saved)
    }
    changed(scope, current)
    changed(destination, saved)
    return Response.json(saved)
  })
}
