import { date, invalid, queryKeys, shiftDay } from '../lib/validation.mjs'
import { canViewAll, canViewMeetings, canViewReports } from './team-auth.mjs'
import { subscribeChanges } from './change-events.mjs'

export function teamEvents(db, request, user, team, params) {
  queryKeys(params, ['view', 'kind', 'day', 'month'])
  const view = params.get('view')
  if (!['meeting', 'report', 'overview', 'company', 'links', 'portal', 'company-report'].includes(view)) invalid()
  const kind = params.get('kind')
  const month = params.get('month')
  const day = params.has('day') ? date(params.get('day'), 'day') : null
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) invalid()
  if ((day && month) || (view === 'meeting' && !['all', 'daily', 'weekly'].includes(kind))) invalid()

  // company-report: 팀별 현황·종합 보고 화면. 로그인한 사람 누구나 제출 여부를 본다.
  const canSee = view === 'meeting' || view === 'links' ? canViewMeetings : view === 'report' ? canViewReports : canViewAll
  const authorized = current => view === 'company-report' ? true : view === 'company' ? canViewAll(current)
    : view === 'portal' ? current.teamId === team : current.teamId === team || canSee(current)
  const matches = (event, current) => {
    if (view === 'company-report') return event.type === 'report' && (event.kind === 'company' || (event.kind === 'team' && event.submitted)) &&
      (!day || day === event.week) && (!month || shiftDay(event.week, 3).startsWith(month))
    if (view === 'portal') {
      if (event.type === 'work') return event.scope.owner === current.id || (!!team && event.scope.team === team)
      return event.type === 'meeting' && event.team === team
    }
    if (event.type === 'work') {
      // 멤버(2026-12-21): 다른 팀 업무라도 이 팀 사람이 멤버면 팀원별 숫자가 바뀌므로 대시보드를 갱신한다.
      if (view === 'overview' && !!team && !event.scope.owner &&
        (event.work?.workTeamId === team || !!event.work?.collaborators?.some(person => person.teamId === team))) return true
      if (!event.scope.team || (view !== 'company' && event.scope.team !== team)) return false
      if (view === 'report') return !!day && event.work.assigneeId === current.id && team === current.teamId
      return view === 'meeting' || view === 'overview' || view === 'company'
    }
    if (view !== 'company' && event.team !== team) return false
    if (event.type === 'meeting') {
      return view === 'links' || (view === 'meeting' && (kind === 'all' || kind === event.kind) && (!day || day === event.day) && (!month || event.day.startsWith(month)))
    }
    if (event.type !== 'report') return false
    if (view === 'overview' || view === 'company') return event.kind === 'personal' && event.submitted
    if (view !== 'report' || (day && day !== event.week) || (month && !shiftDay(event.week, 3).startsWith(month))) return false
    return event.submitted || (event.kind === 'team' ? current.teamId === team : event.userId === current.id)
  }
  return subscribeChanges(db, request, user, matches, authorized)
}
