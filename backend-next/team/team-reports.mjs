import { query } from '../db/db.mjs'
import { changeTransaction } from './change-events.mjs'
import { canManageTeam } from './team-auth.mjs'
import { readWork } from './team-work.mjs'
import { ApiError, assertSameVersion, body, date, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'

const fields = ['accomplishments', 'issues', 'nextPlan']
const columns = `r.user_id AS userId,u.name,r.accomplishments,r.issues,r.next_plan AS nextPlan,
  r.snapshot,r.submitted_at AS submittedAt,r.edit_version AS version`

export async function publishedTeamReport(db, week, team) {
  const [report] = await query(db, `SELECT TOP (1) accomplishments,issues,next_plan AS nextPlan
    FROM team_reports WHERE kind='team' AND week_start=@week AND team_id=@team AND submitted_at IS NOT NULL
    ORDER BY submitted_at DESC,user_id`, { week, team })
  return report
}

function reportView(row) {
  if (!row) return null
  const { snapshot, ...report } = row
  return { ...report, work: snapshot ? JSON.parse(snapshot) : null }
}

async function weekWork(db, week, userId, team) {
  const scope = { team }
  const end = shiftDay(week, 6)
  const next = shiftDay(week, 7)
  const nextEnd = shiftDay(week, 13)
  const completed = await readWork(db, "w.assignee_id=@userId AND w.status='DONE' AND w.completed_date BETWEEN @week AND @end", { userId, week, end }, false, scope)
  const upcoming = await readWork(db, "w.assignee_id=@userId AND w.status<>'DONE' AND w.start_date<=@nextEnd AND w.due_date>=@next", { userId, next, nextEnd }, false, scope)
  const summary = ({ id, title, startDate, dueDate, status }) => ({ id, title, startDate, dueDate, status })
  return { completed: completed.map(summary), upcoming: upcoming.map(summary) }
}

// 보고서는 팀 단위입니다. 다른 팀을 조회(관리자·대표·본부장)할 때는 그 팀의 게시된 팀 보고만 읽습니다.
// 업무 비서(assistant-llm-v2-exec.mjs)도 같은 권한으로 내용을 읽도록 데이터만 돌려주는 함수를 export합니다.
export async function reportData(db, week, user, team) {
  const self = user.id
  const own = team === user.teamId
  // 같은 팀 구성원은 팀 보고(초안 포함)를 쓰고 읽고, 팀원 보고 내용도 읽는다. 관리자는 조회만 한다(2026-12-11).
  const lead = canManageTeam(user, team) ? 1 : 0
  const canReadSubmissions = lead || user.isAdmin ? 1 : 0
  const rows = await query(db, `SELECT ${columns},r.kind FROM team_reports r JOIN team_users u ON u.id=r.user_id
    WHERE r.week_start=@week AND r.team_id=@team AND (
      (r.kind='personal' AND ((r.user_id=@self AND @own=1) OR (@submissions=1 AND r.submitted_at IS NOT NULL)))
      OR (r.kind='team' AND (r.submitted_at IS NOT NULL OR @lead=1)))
    ORDER BY CASE WHEN r.kind='team' AND r.submitted_at IS NULL THEN 1 ELSE 0 END,CASE WHEN r.kind='team' THEN r.submitted_at END DESC,u.name,u.id`, { week, self, lead, team, own: own ? 1 : 0, submissions: canReadSubmissions })
  const personal = own ? reportView(rows.find(row => row.kind === 'personal' && row.userId === self)) : null
  const teamReport = reportView(rows.find(row => row.kind === 'team'))
  const submissions = canReadSubmissions ? rows.filter(row => row.kind === 'personal' && row.submittedAt).map(reportView) : []
  const submittedBy = await query(db, `SELECT r.user_id AS userId,u.name,r.submitted_at AS submittedAt FROM team_reports r JOIN team_users u ON u.id=r.user_id
    WHERE r.week_start=@week AND r.team_id=@team AND r.kind='personal' AND r.submitted_at IS NOT NULL ORDER BY u.name,u.id`, { week, team })
  const work = personal?.work ?? (own ? await weekWork(db, week, self, team) : { completed: [], upcoming: [] })
  return { personal, team: teamReport, submissions, submittedBy, ...work }
}

async function readReports(db, week, user, team) {
  return Response.json(await reportData(db, week, user, team))
}

async function saveReport(db, request, week, kind, user, team) {
  if (kind === 'team' && !canManageTeam(user, team)) throw new ApiError(403, 'FORBIDDEN', '팀 보고는 그 팀 구성원만 작성할 수 있습니다.')
  const input = await body(request, [...fields, 'submit', 'baseVersion'])
  if (typeof input.submit !== 'boolean') validate('submit')
  const [accomplishments, issues, nextPlan] = fields.map(field => text(input[field], field, 4000) ?? '')
  if (input.submit && ![accomplishments, issues, nextPlan].some(Boolean)) validate('accomplishments', '보고 내용을 입력해 주세요.')
  // 팀 보고는 팀·주마다 한 장을 같이 고친다(처음 쓴 사람이 작성자로 남는다). 개인 보고는 사람마다 한 장.
  const parameters = { week, userId: user.id, kind, team }
  return changeTransaction(db, async (tx, emit) => {
    // 예전 팀장별 팀 보고가 한 주에 여러 장이면 읽기(reportData)·목록(reportWeeks)과 같은 줄을 고른다: 게시된 최신 > 이름순 첫 초안.
    const [existing] = await query(tx, `SELECT TOP (1) r.submitted_at AS submittedAt,r.user_id AS userId,r.edit_version AS version FROM team_reports r WITH (UPDLOCK,HOLDLOCK)
      JOIN team_users u ON u.id=r.user_id
      WHERE r.team_id=@team AND r.week_start=@week AND r.kind=@kind AND (@kind='team' OR r.user_id=@userId)
      ORDER BY CASE WHEN r.submitted_at IS NULL THEN 1 ELSE 0 END,r.submitted_at DESC,u.name,u.id`, parameters)
    if (existing) parameters.userId = existing.userId
    if (kind === 'team' || input.baseVersion !== undefined) assertSameVersion(input.baseVersion, existing?.version)
    if (existing?.submittedAt) throw new ApiError(409, 'REPORT_SUBMITTED', '제출한 보고는 수정할 수 없습니다.')
    const work = kind === 'personal' ? await weekWork(tx, week, user.id, team) : { completed: [], upcoming: [] }
    const snapshot = input.submit && kind === 'personal' ? JSON.stringify(work) : null
    const values = { ...parameters, accomplishments, issues, nextPlan, snapshot, submit: input.submit ? 1 : 0 }
    if (existing) {
      await query(tx, `UPDATE team_reports SET accomplishments=@accomplishments,issues=@issues,next_plan=@nextPlan,
        snapshot=@snapshot,submitted_at=CASE WHEN @submit=1 THEN SYSUTCDATETIME() END,edit_version=NEWID()
        WHERE team_id=@team AND week_start=@week AND user_id=@userId AND kind=@kind`, values)
    } else {
      await query(tx, `INSERT INTO team_reports (week_start,user_id,kind,accomplishments,issues,next_plan,snapshot,submitted_at,team_id)
        VALUES (@week,@userId,@kind,@accomplishments,@issues,@nextPlan,@snapshot,CASE WHEN @submit=1 THEN SYSUTCDATETIME() END,@team)`, values)
    }
    const [row] = await query(tx, `SELECT ${columns} FROM team_reports r JOIN team_users u ON u.id=r.user_id
      WHERE r.team_id=@team AND r.week_start=@week AND r.user_id=@userId AND r.kind=@kind`, parameters)
    emit({ type: 'report', team, week, kind, userId: user.id, submitted: input.submit })
    return Response.json({ report: reportView(row), ...work })
  })
}

// 주간보고 주차 목록(GET reports?month=2026-12, 2026-12-11): 그달에 속한 주를 최근 주부터, 이번 주까지만.
// 내 보고는 내 팀일 때만, 제출 현황은 누구나, 팀 보고는 게시된 것(같은 팀은 초안도). 미제출은 지금 팀 구성원 기준.
export async function reportWeeks(db, month, user, team) {
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/u.test(month ?? '')) validate('month', '조회할 달을 YYYY-MM으로 보내 주세요.')
  const today = seoulToday()
  const current = shiftDay(today, -((new Date(today).getUTCDay() + 6) % 7))
  const weeks = []
  // 한 주는 목요일이 있는 달에 속한다(ISO 주차와 같음): 11/30~12/6 주는 12월.
  for (let day = month + '-01'; day.startsWith(month); day = shiftDay(day, 1)) {
    const monday = shiftDay(day, -3)
    if (new Date(day).getUTCDay() === 4 && monday <= current) weeks.unshift(monday)
  }
  if (!weeks.length) return []
  const own = team === user.teamId
  const lead = canManageTeam(user, team)
  const canReadSubmissions = true // 제출 현황은 누구나(2026-12-11)
  const rows = await query(db, `SELECT CONVERT(char(10),week_start,23) AS week,kind,user_id AS userId,submitted_at AS submittedAt
    FROM team_reports WHERE team_id=@team AND week_start BETWEEN @first AND @last`, { team, first: weeks.at(-1), last: weeks[0] })
  const members = canReadSubmissions ? await query(db, `SELECT id,name FROM team_users
    WHERE (team_id=@team OR managed_team_id=@team) AND is_active=1 ORDER BY name,id`, { team }) : []
  return weeks.map(week => {
    const of = rows.filter(row => row.week === week)
    const mine = own ? of.find(row => row.kind === 'personal' && row.userId === user.id) : undefined
    // 게시된 팀 보고가 있으면 그것, 없으면(같은 팀이면) 초안.
    const teamRow = of.find(row => row.kind === 'team' && row.submittedAt) ?? of.find(row => row.kind === 'team' && lead)
    const item = { week, current: week === current,
      mine: own ? (mine ? { submittedAt: mine.submittedAt } : null) : undefined,
      team: teamRow ? (teamRow.submittedAt ? 'PUBLISHED' : 'DRAFT') : null }
    if (!canReadSubmissions) return item
    const submitted = new Set(of.filter(row => row.kind === 'personal' && row.submittedAt).map(row => row.userId))
    const missing = members.filter(member => !submitted.has(member.id)).map(member => member.name)
    return { ...item, submitted: submitted.size, total: submitted.size + missing.length, missing }
  })
}

export async function teamReports(db, request, [value, kind, ...extra], user, team) {
  if (!value && !kind && request.method === 'GET') return Response.json(await reportWeeks(db, new URL(request.url).searchParams.get('month'), user, team))
  if (!value || extra.length) return
  const week = date(value, 'week')
  if (new Date(week).getUTCDay() !== 1) validate('week', '월요일을 선택해 주세요.')
  if (!kind && request.method === 'GET') return readReports(db, week, user, team)
  if (['personal', 'team'].includes(kind) && request.method === 'PUT') return saveReport(db, request, week, kind, user, team)
}
