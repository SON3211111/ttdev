import { database, query } from '../../../db/db.mjs'
import { ApiError } from '../../../lib/validation.mjs'
import { auth, canViewAll, canViewMeetings, canViewReports, checkOrigin, requireUser } from '../../../team/team-auth.mjs'
import { companies } from '../../../team/companies.mjs'
import { companyReports } from '../../../team/company-reports.mjs'
import { teamBriefing, teamDashboard, teamWork } from '../../../team/team-work.mjs'
import { teamReports } from '../../../team/team-reports.mjs'
import { companyOverview, dashboardPeriod, teamOverview } from '../../../team/team-dashboard.mjs'
import { teamMeetings } from '../../../team/team-meetings.mjs'
import { teamNotifications } from '../../../team/team-notifications.mjs'
import { purgeExpiredWork, teamTrash } from '../../../team/team-trash.mjs'
import { teamEvents } from '../../../team/team-events.mjs'
import { teams, users as orgUsers } from '../../../team/team-org.mjs'
import { jobTitles, titleNameSql } from '../../../team/job-titles.mjs'
import { workCategories } from '../../../team/work-categories.mjs'
import { assistant, assistantConversationEnd, assistantFeedback, assistantOptions, assistantRun } from '../../../team/team-assistant.mjs'
import { nluStatus, warmNlu } from '../../../nlu/runtime/analyze.mjs'
import { assistantEnabled } from '../../../team/assistant-switch.mjs'

// 서버 시작(이 모듈 적재) 시 NLU를 미리 불러온다. 끝나기 전에는 헬스체크가 503이고 비서 요청은 처리하지 않는다.
// AI 비서를 끈 서버(TEAM_ASSISTANT=off)는 NLU를 불러오지 않고, 헬스체크도 NLU를 기다리지 않는다.
if (assistantEnabled()) warmNlu()
const NLU_WAIT_MS = 20000
async function nluReady() {
  if (nluStatus().ready) return true
  await Promise.race([warmNlu(), new Promise(resolve => setTimeout(resolve, NLU_WAIT_MS))])
  return nluStatus().ready
}

export const runtime = 'nodejs'

// 팀 데이터는 기본으로 요청한 사용자의 팀으로 범위를 제한합니다.
// 관리자와 조회 권한을 받은 직원은 다른 팀의 공간을 읽기 전용으로 열 수 있습니다. 권한은 업무·회의록·주간보고가 따로다(2026-12-30).
const viewRules = {
  work: [canViewAll, '다른 팀 업무 조회'], meetings: [canViewMeetings, '다른 팀 회의록 조회'], reports: [canViewReports, '다른 팀 주간보고 조회'],
  // 팀 구성원 이름은 세 화면이 모두 쓴다.
  members: [user => canViewAll(user) || canViewMeetings(user) || canViewReports(user), '다른 팀 조회'],
}
const viewOf = { members: 'members', meetings: 'meetings', reports: 'reports' }
const eventViewOf = { meeting: 'meetings', links: 'meetings', report: 'reports' }
// 회의 결재가 없어져(2026-12-11) 다른 팀에는 쓰기 예외가 없다.
async function teamScope(db, request, user, search, view, write = false) {
  const value = search.get('team')
  if (value === null) {
    if (!user.teamId) throw new ApiError(400, 'TEAM_REQUIRED', '조회할 팀을 지정해 주세요.')
    return user.teamId
  }
  if (user.teamId && value === String(user.teamId)) return user.teamId
  if (!/^\d+$/.test(value) || +value < 1 || +value > 2147483647) throw new ApiError(400, 'INVALID_REQUEST', '팀을 확인해 주세요.', 'team')
  const [allowed, name] = viewRules[view ?? 'work']
  if (!allowed(user)) throw new ApiError(403, 'FORBIDDEN', name + ' 권한이 필요합니다.')
  const [team] = await query(db, 'SELECT id FROM teams WHERE id=@id', { id: +value })
  if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '팀을 찾을 수 없습니다.')
  if (request.method !== 'GET' && !write) throw new ApiError(403, 'FORBIDDEN', '다른 팀의 업무·회의·보고서는 조회만 할 수 있습니다.')
  return +value
}

async function teamRequest(db, request, [resource, ...path], search) {
  if (resource === 'auth' && path.length === 1) return auth(db, request, path[0])
  const user = await requireUser(db, request)
  if (resource === 'assistant' && path.length === 1 && path[0] === 'briefing' && request.method === 'GET') return teamBriefing(db, user)
  // 아침 브리핑(위)은 AI가 아닌 업무 조회라 비서를 꺼도 그대로 둔다. 나머지 비서 요청은 꺼져 있으면 503.
  if (resource === 'assistant' && !assistantEnabled()) {
    return Response.json({ code: 'ASSISTANT_OFF', message: 'AI 비서는 지금 사용하지 않습니다.', fieldErrors: [] }, { status: 503 })
  }
  if (resource === 'assistant' && path.length === 1 && path[0] === 'options' && request.method === 'GET') return assistantOptions(db, user)
  // 비서 요청은 NLU 준비가 끝난 뒤에만 처리한다(준비 중이면 최대 20초 기다리고, 그래도 아니면 503).
  if (resource === 'assistant' && request.method === 'POST' && !(await nluReady())) {
    return Response.json({ code: 'ASSISTANT_WARMING', message: 'AI 비서를 준비하고 있습니다. 잠시 뒤 다시 시도해 주세요.', fieldErrors: [] }, { status: 503, headers: { 'Retry-After': '5' } })
  }
  if (resource === 'assistant' && !path.length && request.method === 'POST') return assistant(db, request, user)
  if (resource === 'assistant' && path.length === 1 && path[0] === 'feedback' && request.method === 'POST') return assistantFeedback(db, request, user)
  if (resource === 'assistant' && path.length === 1 && path[0] === 'run' && request.method === 'POST') return assistantRun(db, request, user)
  if (resource === 'assistant' && path.length === 1 && path[0] === 'conversation-end' && request.method === 'POST') return assistantConversationEnd(db, request, user)
  if (resource === 'personal') {
    const scope = { owner: user.id }
    if (path[0] === 'work') return teamWork(db, request, path.slice(1), search, user, scope)
    if (path.length === 1 && path[0] === 'dashboard' && request.method === 'GET') return teamDashboard(db, scope)
  }
  if (resource === 'company' && path[0] === 'work') {
    const value = search.get('team')
    if (value === null) return teamWork(db, request, path.slice(1), search, user, { company: true })
    if (request.method !== 'GET' || (path.length !== 1 && !(path.length === 2 && path[1] === 'events'))) throw new ApiError(403, 'FORBIDDEN', '다른 부서 캘린더는 조회만 할 수 있습니다.')
    if (!/^\d+$/.test(value) || +value < 1 || +value > 2147483647) throw new ApiError(400, 'INVALID_REQUEST', '팀을 확인해 주세요.', 'team')
    const params = new URLSearchParams(search)
    params.delete('team')
    return teamWork(db, request, path.slice(1), params, user, { company: true, companyTeam: +value, viewer: user.id })
  }
  // 전사 대시보드는 팀을 고르지 않는다(회사 관리자는 소속 팀이 없을 수 있음).
  if (resource === 'dashboard' && path.length === 1 && path[0] === 'company' && request.method === 'GET') {
    // 기간(month=YYYY-MM|all, 2026-12-21)만 받는다. 없으면 이번 주 기준.
    return companyOverview(db, user, undefined, dashboardPeriod(search))
  }
  // 알림 센터는 사람마다(팀과 무관). 팀을 고르는 질의는 받지 않는다.
  if (resource === 'notifications') {
    if ([...search.keys()].length) throw new ApiError(400, 'INVALID_REQUEST', '잘못된 요청입니다.')
    // 알림은 1분마다 읽으므로 이때 30일 지난 휴지통 업무도 정리한다(1분에 한 번만 돈다).
    await purgeExpiredWork(db).catch(() => {})
    return teamNotifications(db, request, path, user)
  }
  // 업무 휴지통(2026-12-22): 사람마다(내가 주담당자인 지운 업무). 팀을 고르는 질의는 받지 않는다.
  if (resource === 'trash') {
    if ([...search.keys()].length) throw new ApiError(400, 'INVALID_REQUEST', '잘못된 요청입니다.')
    return teamTrash(db, request, path, user)
  }
  // 협업자 고르기(2026-12-21): 로그인한 사람 누구나 회사의 활성 사용자 이름·팀을 본다(이메일 등은 내려보내지 않음).
  if (resource === 'people' && !path.length && request.method === 'GET') {
    if ([...search.keys()].length) throw new ApiError(400, 'INVALID_REQUEST', '잘못된 요청입니다.')
    return Response.json(await query(db, `SELECT u.id,u.name,u.title,${titleNameSql} AS titleName,COALESCE(u.managed_team_id,u.team_id) AS teamId,t.name AS teamName
      FROM team_users u LEFT JOIN teams t ON t.id=COALESCE(u.managed_team_id,u.team_id)
      WHERE u.is_active=1 ORDER BY CASE WHEN t.id IS NULL THEN 1 ELSE 0 END,t.id,u.name,u.id`))
  }
  if (resource === 'teams') return teams(db, request, path, user)
  if (resource === 'titles') return jobTitles(db, request, path, user)
  if (resource === 'categories') return workCategories(db, request, path, user)
  if (resource === 'users') return orgUsers(db, request, path, user)
  if (resource === 'companies') return companies(db, request, path, user)
  if (resource === 'company-reports') return companyReports(db, request, path, user)
  if (resource === 'events' && !path.length && request.method === 'GET') {
    if (search.get('view') === 'company-report') return teamEvents(db, request, user, null, search)
    if (search.get('view') === 'portal') return teamEvents(db, request, user, user.teamId, search)
    if (search.get('view') === 'company') {
      if (!canViewAll(user)) throw new ApiError(403, 'FORBIDDEN', '전사 현황을 보려면 다른 팀 업무 조회 권한이 필요합니다.')
      return teamEvents(db, request, user, null, search)
    }
    const team = await teamScope(db, request, user, search, eventViewOf[search.get('view')])
    const params = new URLSearchParams(search)
    params.delete('team')
    return teamEvents(db, request, user, team, params)
  }
  if (!['work', 'reports', 'meetings', 'dashboard', 'members'].includes(resource)) return
  // 관리자는 모든 팀의 있는 업무를 고치고 지운다(2026-12-29 사용자 결정). 새 업무 등록·납품 잇기는 그 팀 사람만 한다.
  const team = await teamScope(db, request, user, search, viewOf[resource], user.isAdmin && resource === 'work' && path.length > 0 && path[1] !== 'delivery')
  const params = new URLSearchParams(search)
  params.delete('team')
  if (resource === 'work') return teamWork(db, request, path, params, user, { team, otherTeam: team !== user.teamId })
  if (resource === 'reports') return teamReports(db, request, path, user, team)
  if (resource === 'meetings') return teamMeetings(db, request, path, user, team)
  if (resource === 'dashboard' && !path.length && request.method === 'GET') return teamDashboard(db, { team })
  if (resource === 'dashboard' && path.length === 1 && path[0] === 'overview' && request.method === 'GET') {
    return teamOverview(db, user, team, undefined, dashboardPeriod(params))
  }
  if (resource === 'members' && !path.length && request.method === 'GET') {
    return Response.json(await query(db, `SELECT id,name,email,title,${titleNameSql} AS titleName,is_admin AS isAdmin,
      CASE WHEN managed_team_id=@team THEN 'LEAD' ELSE 'MEMBER' END AS role
      FROM team_users u WHERE (team_id=@team OR managed_team_id=@team) AND is_active=1 ORDER BY name,id`, { team }))
  }
}

async function handle(request, { params }) {
  const { path: [resource, ...path] } = await params
  const search = new URL(request.url).searchParams
  try {
    if (resource === 'team') {
      checkOrigin(request)
      const response = await teamRequest(await database(), request, path, search)
      if (response) {
        if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store')
        return response
      }
    }
    if (resource === 'health' && path.length === 0 && request.method === 'GET') {
      await query(await database(), 'SELECT 1')
      const nlu = nluStatus()
      // NLU 준비 전에는 준비 완료로 표시하지 않는다(컨테이너 헬스체크가 통과하지 않는다).
      if (!assistantEnabled()) return Response.json({ status: 'ok', assistant: 'off' })
      if (!nlu.ready) return Response.json({ status: 'warming', nlu }, { status: 503 })
      return Response.json({ status: 'ok', nlu })
    }
    return Response.json({ code: 'NOT_FOUND', message: '요청한 API가 없습니다.', fieldErrors: [] }, { status: 404 })
  } catch (error) {
    if (error instanceof ApiError) {
      const { code, message, field, status } = error
      return Response.json({ code, message, fieldErrors: field ? [{ field, message }] : [] }, { status })
    }
    const unavailable = ['ConnectionError', 'TransactionError'].includes(error.name)
    const code = unavailable ? 'STORAGE_UNAVAILABLE' : 'INTERNAL_ERROR'
    const message = unavailable ? 'DB에 연결할 수 없습니다.' : '서버 내부 오류가 발생했습니다.'
    console.error('API error', error.code ?? error.name, error.number ?? '')
    return Response.json({ code, message, fieldErrors: [] }, { status: unavailable ? 503 : 500 })
  }
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE }
