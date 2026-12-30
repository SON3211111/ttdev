import { CircleCheck } from 'lucide-react'
import { CategoryBadge, CategoryBadges, OverdueBadge } from './SharedBadges'
import { overdueDays, plainMemo, todayOpenLabel, type Task, type View } from './smartwork-data'

export function WorkList({ tasks, open, toggle, kind, canEdit, pendingId, full = false }: {
  tasks: Task[]; open: (task: Task) => void; toggle: (task: Task) => void; kind: 'today' | 'notifications' | 'overdue' | 'completed'
  canEdit: (task: Task) => boolean; pendingId?: string; full?: boolean
}) {
  if (!tasks.length) return <p className={'sw-empty' + (full ? ' sw-empty-full' : '')}>표시할 업무가 없습니다.</p>
  return <ul className={'sw-work-list' + (full ? ' sw-work-list-full sw-work-list-' + kind : '')}>{tasks.map(task => <li key={task.id} className={task.status === '완료' ? 'is-done' : undefined}>
    <button type="button" className="sw-work-row" onClick={() => open(task)}>
      {full && kind !== 'overdue' && <time>{task.time ?? '—'}</time>}
      {full && <CategoryBadges categories={task.categories} />}
      <span className="sw-work-copy">
        <strong>{task.company || task.title}</strong>
        <span className="sw-work-subline">
          {!full && <CategoryBadge category={task.category} plain />}
          {/* 업무 번호(TSK-…)는 보이지 않는다(2026-12-21 사용자 요청). */}
          <small>{kind === 'notifications' ? task.alerts.join(' · ') : task.title || plainMemo(task.notes) || task.end}</small>
        </span>
        {full && <small className="sw-work-meta">{period(task)}{task.assigneeName && ' · 담당 ' + task.assigneeName} · {kind === 'completed' && task.completedDate ? task.completedDate + ' 완료' : task.status}</small>}
      </span>
      {!full && kind !== 'overdue' && task.time && <time>{task.time}</time>}
      {kind === 'overdue' && <OverdueBadge days={overdueDays(task)} />}
    </button>
    {/* 포털 브리핑(full이 아닐 때)에서는 완료 체크 버튼을 두지 않는다(2026-12-21 사용자 요청). */}
    {kind === 'today' && full && canEdit(task) && <button type="button" className="sw-icon-button" aria-label={`${task.company || task.title} 완료 상태 전환`} disabled={pendingId === task.id} aria-pressed={task.status === '완료'} onClick={() => toggle(task)}><CircleCheck size={full ? 20 : 17} /></button>}
  </li>)}</ul>
}

function period(task: Task) {
  return task.start === task.end ? task.start : task.start + ' ~ ' + task.end
}

export default function BottomWidgets({ today, notifications, overdue, open, toggle, navigate, canEdit, pendingId }: {
  today: Task[]; notifications: Task[]; overdue: Task[]; open: (task: Task) => void; toggle: (task: Task) => void; navigate: (view: View) => void
  canEdit: (task: Task) => boolean; pendingId?: string
}) {
  const widgets = [['today', todayOpenLabel, today], ['overdue', '기한 초과 업무', overdue], ['notifications', '알림', notifications]] as const
  // 홈의 업무 판(PortalHome.css)에 바로 놓이는 칸들. 자리는 is-… 이름으로 정한다.
  return <div className="sw-home-lists">{widgets.map(([id, name, tasks]) => <section className={'is-' + id} key={id}>
    <header><h2>{name}<span className={id === 'overdue' && tasks.length ? 'is-late' : undefined}>{tasks.length}</span></h2>
      <button type="button" onClick={() => navigate(id)} aria-label={name + ' 전체 보기'}>전체 보기</button></header>
    <WorkList tasks={tasks} open={open} toggle={toggle} kind={id} canEdit={canEdit} pendingId={pendingId} />
  </section>)}</div>
}
