import { ChevronRight, Clock } from 'lucide-react'
import { CategoryBadges, OverdueBadge } from './SharedBadges'
import { overdueDays, type Task } from './smartwork-data'
import { categoryStyle } from './work-categories'

const shortName = (name: string) => name.replace(/\s*\(.*\)$/, '')
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(-2))}`

// 캘린더 날짜 창의 업무 카드. PC와 휴대폰이 같은 창(CalendarView)을 쓴다(2026-12-24 사용자 요청).
export default function DayTaskCard({ task, today, showOwner, open }: { task: Task; today: string; showOwner: boolean; open: () => void }) {
  const done = task.status === '완료', late = overdueDays(task, today)
  const period = task.start !== task.end ? `${shortDate(task.start)} ~ ${shortDate(task.end)}` : ''
  const time = task.time ? task.time + (task.endTime ? '–' + task.endTime : '') : ''
  return <button type="button" className={`sw-ds-task${done ? ' sw-ds-done' : ''}`} style={categoryStyle(task.category)} onClick={open}>
    <span className="sw-ds-main">
      <span className="sw-ds-top"><CategoryBadges categories={task.categories} />{time && <span className="sw-ds-time"><Clock size={12} aria-hidden="true" />{time}</span>}</span>
      <strong>{task.title || task.company}</strong>
      <small>{[task.title && task.company ? task.company : '', showOwner && task.assigneeName ? shortName(task.assigneeName) : '', period].filter(Boolean).join(' · ')}</small>
    </span>
    <span className="sw-ds-side">
      {late > 0 ? <OverdueBadge days={late} /> : <span className={`sw-status-pill sw-status-${done ? 'done' : task.status === '진행 중' ? 'progress' : 'waiting'}`}>{task.status}</span>}
      <ChevronRight size={16} aria-hidden="true" />
    </span>
  </button>
}
