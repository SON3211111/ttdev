import { useRef, type PointerEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import { categoryLabel, overdueDays, type Task } from './smartwork-data'

const weekdays = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일']
const shortName = (name: string) => name.replace(/\s*\(.*\)$/, '')
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(-2))}`
const CLOSE_DRAG = 90

// 휴대폰 캘린더에서 날짜를 누르면 올라오는 하루 일정(2026-12-23 사용자 요청: 카드·배지를 걷어 내고 시간순 일정표로).
// 왼쪽 시간, 가운데 구분 색 막대와 업무, 오른쪽 상태 한 마디. 완료는 아래에 따로 모은다. 머리를 끌어내리면 닫힌다. PC 창은 CalendarView에 있다.
export default function DayAgenda({ date, today, tasks, showOwner, step, close, open, create }: {
  date: string; today: string; tasks: Task[]; showOwner: boolean
  step: (direction: number) => void; close: () => void; open: (task: Task) => void; create?: () => void
}) {
  const drag = useRef<{ y: number; moved: boolean }>(undefined)
  const day = new Date(date + 'T00:00:00Z').getUTCDay()
  const byTime = (a: Task, b: Task) => (a.time || '99').localeCompare(b.time || '99') || a.end.localeCompare(b.end)
  const left = tasks.filter(task => task.status !== '완료').sort(byTime), done = tasks.filter(task => task.status === '완료').sort(byTime)

  function pull(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current, sheet = event.currentTarget.closest('dialog')
    if (!start || !sheet) return
    const distance = event.clientY - start.y
    if (!start.moved) {
      if (distance < 8) return
      // 여기서부터 끌기: 손을 떼도 아래 단추가 눌리지 않게 머리가 이벤트를 모두 받는다.
      start.moved = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    sheet.style.transform = `translateY(${Math.max(0, distance)}px)`
  }
  function release(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const start = drag.current, sheet = event.currentTarget.closest('dialog')
    drag.current = undefined
    if (!start?.moved || !sheet) return
    if (!cancelled && event.clientY - start.y > CLOSE_DRAG) return close()
    sheet.style.transform = ''
  }

  const row = (task: Task) => {
    const finished = task.status === '완료', late = overdueDays(task, today)
    const detail = [categoryLabel(task.category), task.title && task.company, showOwner && task.assigneeName && shortName(task.assigneeName),
      task.start !== task.end && `${shortDate(task.start)}~${shortDate(task.end)}`].filter(Boolean).join(' · ')
    return <li key={task.id}><button type="button" className={`sw-da-task sw-event-${task.category}${finished ? ' is-done' : ''}`} onClick={() => open(task)}>
      <span className="sw-da-time">{task.time ? <><b>{task.time}</b>{task.endTime && <small>{task.endTime}</small>}</> : <small>미정</small>}</span>
      <i aria-hidden="true" />
      <span className="sw-da-text"><strong>{task.title || task.company}</strong><small>{detail}</small></span>
      {finished ? <Check className="sw-da-check" size={17} aria-label="완료" />
        : <em className={late > 0 ? 'is-late' : task.status === '진행 중' ? 'is-progress' : undefined}>{late > 0 ? `${late}일 지남` : task.status}</em>}
    </button></li>
  }

  return <>
    <div className="sw-da-head" onPointerDown={event => { if (event.isPrimary) drag.current = { y: event.clientY, moved: false } }}
      onPointerMove={pull} onPointerUp={release} onPointerCancel={event => release(event, true)}>
      <i className="sw-sheet-grip" aria-hidden="true" />
      <div className="sw-da-title">
        <strong>{Number(date.slice(5, 7))}월 {Number(date.slice(-2))}일 <span className={day === 0 ? 'sw-sun' : day === 6 ? 'sw-sat' : undefined}>{weekdays[day]}</span>{date === today && <em>오늘</em>}</strong>
        <small>{tasks.length ? [left.length && `남은 업무 ${left.length}`, done.length && `완료 ${done.length}`].filter(Boolean).join(' · ') : '일정 없음'}</small>
      </div>
      <button type="button" onClick={() => step(-1)} aria-label="전날"><ChevronLeft size={20} /></button>
      <button type="button" onClick={() => step(1)} aria-label="다음날"><ChevronRight size={20} /></button>
      <button type="button" onClick={close} aria-label="닫기"><X size={19} /></button>
    </div>
    <div className="sw-da-body" key={date}>
      {!!left.length && <ul>{left.map(row)}</ul>}
      {!!done.length && <><h3>완료</h3><ul>{done.map(row)}</ul></>}
      {!tasks.length && <p>등록된 업무가 없어요</p>}
    </div>
    {create && <button type="button" className="sw-da-add" onClick={create}><Plus size={17} aria-hidden="true" />업무 등록</button>}
  </>
}
