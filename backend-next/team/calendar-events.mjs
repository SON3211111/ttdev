import { canViewAll } from './team-auth.mjs'
import { changeTransaction, subscribeChanges } from './change-events.mjs'

function matches(scope, from, to, { type, scope: changed, work }) {
  if (type !== 'work') return false
  const inRange = work.startDate <= to && work.dueDate >= from ||
    work.completedDate && work.completedDate >= from && work.completedDate <= to
  if (!inRange) return false
  if (scope.owner) return scope.owner === changed.owner
  if (scope.company) return changed.company && (!scope.companyTeam || scope.companyTeam === work.companyTeamId)
  return changed.company || scope.team === changed.team
}

// 공개 범위와 날짜를 옮긴 업무는 이전 위치와 새 위치를 모두 갱신한다.
export const calendarTransaction = (db, mutate) =>
  changeTransaction(db, (tx, emit) => mutate(tx, (scope, work) => emit({ type: 'work', scope, work })))

export function calendarEvents(db, request, user, scope, { start, end }) {
  return subscribeChanges(db, request, user, change => matches(scope, start, end, change),
    current => !scope.team || current.teamId === scope.team || canViewAll(current), 'work-changed')
}
