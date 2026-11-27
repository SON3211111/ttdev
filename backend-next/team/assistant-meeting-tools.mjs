// Phase 1A: structured read-only meeting/approval tools. No natural-language parsing.
// query and canViewAll MUST be supplied by trusted server code, never by request/model input.
import { validateQueryPlan } from './assistant-query-plan.mjs'

export const MEETING_TOOLS = Object.freeze([
  Object.freeze({ name: 'get_meetings', domain: 'meeting', intent: 'list', description: '회의록 목록: 팀, 회의일, 회의 유형, 결재 상태. 최대 100건.' }),
  Object.freeze({ name: 'count_meetings', domain: 'meeting', intent: 'count', description: '동일 조건의 전체 회의록 건수. 목록 제한과 독립.' }),
  Object.freeze({ name: 'get_approvals', domain: 'approval', intent: 'list', description: '명시된 결재 상태의 회의록 목록. 최대 100건.' }),
  Object.freeze({ name: 'count_approvals', domain: 'approval', intent: 'count', description: '명시된 결재 상태의 전체 회의록 건수.' }),
])
export class MeetingToolError extends Error {
  constructor(code, message) { super(message); this.name = 'MeetingToolError'; this.code = code }
}
const fail = (code, message) => { throw new MeetingToolError(code, message) }
const validId = v => Number.isSafeInteger(v) && v > 0 && v <= 2147483647
const dbStatus = Object.freeze({ draft: 'DRAFT', pending: 'PENDING', approved: 'APPROVED' })
const pageSize = 100

export function validateMeetingToolPlan(name, input) {
  const tool = MEETING_TOOLS.find(t => t.name === name)
  if (!tool) fail('UNKNOWN_TOOL', '지원하지 않는 도구입니다.')
  const plan = validateQueryPlan(input)
  if (plan.domain !== tool.domain || plan.intent !== tool.intent) fail('PLAN_MISMATCH', '도구와 조회 계획이 일치하지 않습니다.')
  const f = plan.filters
  if (plan.scope === 'self') fail('UNSUPPORTED_SCOPE', '개인 회의록 범위는 아직 지원하지 않습니다.')
  if (f.keyword || f.recordId || plan.groupBy) fail('UNSUPPORTED_FILTER', '검색어, 기록 ID, 그룹 조회는 아직 지원하지 않습니다.')
  if (plan.sort && (tool.intent !== 'list' || plan.sort.field !== 'meeting')) fail('UNSUPPORTED_SORT', '회의일 목록 정렬만 지원합니다.')
  if (tool.domain === 'approval' && !f.approvalStatus) fail('REQUIRED_STATUS', '결재 상태를 지정해야 합니다.')
  return plan
}

// SQL schema follows assistant-insights.mjs: team_meetings JOIN teams.
// No implicit team prefix matching. Alias/group resolution belongs to later entity layer.
const columns = `m.team_id AS teamId, t.name AS teamName, m.kind AS meetingKind,
  CONVERT(char(10),m.meeting_date,23) AS meetingDate, m.approval_status AS approvalStatus,
  CONCAT('team-reports?kind=',m.kind,'&date=',CONVERT(char(10),m.meeting_date,23),'&team=',m.team_id) AS route,
  CONCAT(CONVERT(char(10),m.meeting_date,23),CASE m.kind WHEN 'daily' THEN N' 일일회의' ELSE N' 주간회의' END) AS title`

export function createMeetingTools({ query, canViewAll } = {}) {
  if (typeof query !== 'function' || typeof canViewAll !== 'function') throw new TypeError('Trusted query and canViewAll functions required')
  return async function executeMeetingTool(db, user, name, input) {
    const plan = validateMeetingToolPlan(name, input)
    if (!user || !validId(user.id) || (user.teamId != null && !validId(user.teamId))) fail('INVALID_VIEWER', '인증된 사용자 정보가 필요합니다.')
    const all = canViewAll(user) === true
    if (plan.scope === 'company' && !all) fail('FORBIDDEN_SCOPE', '전사 조회 권한이 없습니다.')
    const f = plan.filters
    let selectedTeam = null
    if (plan.scope === 'team') {
      const key = f.team.replace(/\s/gu, '')
      if (key === '우리팀') {
        if (!validId(user.teamId)) fail('TEAM_UNRESOLVED', '소속 팀을 확인할 수 없습니다.')
        selectedTeam = user.teamId
      } else {
        // Search only visible teams, never disclose whether an inaccessible team exists.
        const matches = await query(db, `SELECT t.id FROM teams t WHERE (@allTeams=1 OR t.id=@viewerTeam) AND REPLACE(t.name,N' ',N'')=@teamKey`,
          { allTeams: all ? 1 : 0, viewerTeam: user.teamId ?? null, teamKey: key })
        if (!Array.isArray(matches) || matches.length !== 1 || !validId(matches[0].id)) fail('TEAM_UNRESOLVED', '열람 가능한 범위에서 팀을 유일하게 확인하지 못했습니다.')
        selectedTeam = matches[0].id
        if (!all && selectedTeam !== user.teamId) fail('FORBIDDEN_SCOPE', '팀 조회 권한이 없습니다.')
      }
    }
    const where = ['(@allTeams=1 OR m.team_id=@viewerTeam)']
    const params = { allTeams: all ? 1 : 0, viewerTeam: user.teamId ?? null }
    if (selectedTeam !== null) { where.push('m.team_id=@selectedTeam'); params.selectedTeam = selectedTeam }
    if (f.meetingKind) { where.push('m.kind=@kind'); params.kind = f.meetingKind }
    if (f.approvalStatus) { where.push('m.approval_status=@approval'); params.approval = dbStatus[f.approvalStatus] }
    if (f.period?.start) { where.push('m.meeting_date>=@from'); params.from = f.period.start }
    if (f.period?.end) { where.push('m.meeting_date<=@to'); params.to = f.period.end }
    const from = `FROM team_meetings m JOIN teams t ON t.id=m.team_id WHERE ${where.join(' AND ')}`
    const criteria = { scope: plan.scope, teamId: selectedTeam, period: f.period, meetingKind: f.meetingKind, approvalStatus: f.approvalStatus }
    if (plan.intent === 'count') {
      const rows = await query(db, `SELECT COUNT(*) AS total ${from}`, params)
      if (!Array.isArray(rows) || rows.length !== 1 || !Number.isSafeInteger(rows[0].total) || rows[0].total < 0) fail('INVALID_RESULT', '유효한 집계 결과를 얻지 못했습니다.')
      return { tool: name, kind: 'count', criteria, total: rows[0].total }
    }
    const direction = plan.sort?.direction === 'asc' ? 'ASC' : 'DESC'
    const rows = await query(db, `SELECT TOP (${pageSize + 1}) ${columns} ${from} ORDER BY m.meeting_date ${direction},t.id,m.kind`, params)
    if (!Array.isArray(rows) || rows.length > pageSize + 1) fail('INVALID_RESULT', '유효한 목록 결과를 얻지 못했습니다.')
    const seen = new Set()
    for (const row of rows) {
      if (!row || !validId(row.teamId) || typeof row.teamName !== 'string' || typeof row.title !== 'string' ||
        !['daily','weekly'].includes(row.meetingKind) || !Object.values(dbStatus).includes(row.approvalStatus) ||
        typeof row.meetingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(row.meetingDate) ||
        row.route !== `team-reports?kind=${row.meetingKind}&date=${row.meetingDate}&team=${row.teamId}` || seen.has(row.route) ||
        (!all && row.teamId !== user.teamId) || (selectedTeam !== null && row.teamId !== selectedTeam) ||
        (f.meetingKind && row.meetingKind !== f.meetingKind) || (f.approvalStatus && row.approvalStatus !== dbStatus[f.approvalStatus]) ||
        (f.period?.start && row.meetingDate < f.period.start) || (f.period?.end && row.meetingDate > f.period.end)) fail('INVALID_RESULT', '목록이 조회 조건 또는 열람 범위와 일치하지 않습니다.')
      seen.add(row.route)
    }
    const items = rows.slice(0,pageSize).map(({teamId,teamName,meetingKind,meetingDate,approvalStatus,route,title}) => ({teamId,teamName,meetingKind,meetingDate,approvalStatus,route,title}))
    return { tool: name, kind: 'list', criteria, items, returned: items.length, truncated: rows.length > pageSize }
  }
}
