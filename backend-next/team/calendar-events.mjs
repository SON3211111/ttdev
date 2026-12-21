import { canViewAll } from './team-auth.mjs'
import { changeTransaction, subscribeChanges } from './change-events.mjs'

// overdue(2026-12-21): 칸반은 이번 달을 볼 때 지난달 이전에 밀린 미완료 업무도 보여 주므로, 기간 밖이라도
// 마감이 기간 시작 전인 미완료 업무의 변경을 함께 알린다(완료 처리는 이전 상태가 미완료라 이전 위치로 잡힌다).
// 이것으로 칸반의 1분 주기 조회를 없앴다.
export function matches(scope, from, to, { type, scope: changed, work }, overdue = false) {
  if (type !== 'work') return false
  const inRange = work.startDate <= to && work.dueDate >= from ||
    work.completedDate && work.completedDate >= from && work.completedDate <= to ||
    overdue && work.status !== 'DONE' && work.dueDate < from
  if (!inRange) return false
  if (scope.owner) return scope.owner === changed.owner
  // 다른 부서 캘린더를 보는 사람이 주담당자·멤버인 그 부서 업무도 그 화면에 보이므로 알린다.
  if (scope.companyTeam && scope.viewer && !changed.owner &&
    (work.workTeamId === scope.companyTeam || !!work.collaborators?.some(person => person.teamId === scope.companyTeam)) &&
    (work.assigneeId === scope.viewer || !!work.collaborators?.some(person => person.id === scope.viewer))) return true
  if (scope.company) return !!changed.company && (!scope.companyTeam || scope.companyTeam === work.companyTeamId)
  // 협업(2026-12-21): 협업자가 자기 팀 경로로 고쳐도 주담당자 팀과 협업자 팀 화면이 모두 갱신되게, 업무의 팀과 협업자 팀도 본다.
  return changed.company || scope.team === changed.team ||
    !changed.owner && (work.workTeamId === scope.team || !!work.collaborators?.some(person => person.teamId === scope.team))
}

// 공개 범위와 날짜를 옮긴 업무는 이전 위치와 새 위치를 모두 갱신한다.
export const calendarTransaction = (db, mutate) =>
  changeTransaction(db, (tx, emit) => mutate(tx, (scope, work) => emit({ type: 'work', scope, work })))

export function calendarEvents(db, request, user, scope, { start, end }, overdue = false) {
  return subscribeChanges(db, request, user, change => matches(scope, start, end, change, overdue),
    current => !scope.team || current.teamId === scope.team || canViewAll(current), 'work-changed')
}
