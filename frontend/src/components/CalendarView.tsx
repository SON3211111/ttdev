import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, CircleCheck, Clock, Plus, Users, X } from 'lucide-react'
import { CategoryBadges, OverdueBadge } from './SharedBadges'
import DayAgenda from './DayAgenda'
import { usePhone } from './use-phone'
import type { SaveTarget } from './TaskDrawer'
import { calendarGrid, calendarStep, categoryLabel, collabText, overdueDays, overlaps, shiftDate, type Task } from './smartwork-data'

export type CalendarMode = 'month' | 'week' | 'day'
const modes = { month: '월', week: '주', day: '일' }
const weekdays = ['일', '월', '화', '수', '목', '금', '토']
const monthLanes = 3
const monthLabel = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', timeZone: 'UTC' })

export type CalendarSpace = { current: SaveTarget; switchTo: (space: 'team' | 'personal') => void }
const shortName = (name: string) => name.replace(/\s*\(.*\)$/, '')

function weekLayout(tasks: Task[], dates: string[]) {
  const first = dates[0], last = dates[6]
  const laneEnds: number[] = []
  const bars = tasks.filter(task => overlaps(task, first, last))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map(task => {
      const start = task.start < first ? 0 : dates.indexOf(task.start)
      const end = task.end > last ? 6 : dates.indexOf(task.end)
      const freeLane = laneEnds.findIndex(laneEnd => laneEnd < start)
      const lane = freeLane === -1 ? laneEnds.length : freeLane
      laneEnds[lane] = end
      return { task, lane, style: { gridColumn: `${start + 1} / ${end + 2}`, gridRow: lane + 2 } }
    })
  return { bars, lanes: laneEnds.length }
}

export default function CalendarView({ cursor, setCursor, mode, setMode, tasks, open, create, today, readOnly = false, space }: {
  cursor: string; setCursor: (date: string) => void; mode: CalendarMode; setMode: (mode: CalendarMode) => void
  tasks: Task[]; open: (task: Task) => void; create: (date: string) => void; today: string; readOnly?: boolean; space?: CalendarSpace
}) {
  const { first, firstKey, count } = calendarGrid(cursor, mode)
  const showOwner = space?.current !== 'personal'
  const move = (direction: number) => setCursor(calendarStep(cursor, mode, direction))
  const selectedTasks = tasks.filter(task => overlaps(task, cursor))
  // 주말(2026-12-15): 일요일 빨강·토요일 파랑 글자와 옅은 바탕.
  const weekend = (date: string) => { const day = new Date(date + 'T00:00:00Z').getUTCDay(); return day === 0 ? ' sw-sun' : day === 6 ? ' sw-sat' : '' }
  const dayClass = (date: string) => `sw-day${weekend(date)}${date === cursor ? ' sw-day-selected' : ''}${date === today ? ' sw-day-today' : ''}${date.slice(0, 7) !== cursor.slice(0, 7) ? ' sw-other-month' : ''}`
  // 월 보기에서는 날짜와 더 보기 버튼으로 그날의 전체 업무를 연다.
  const [sheetDate, setSheetDate] = useState<string>()
  const phone = usePhone()
  const daySheet = useRef<HTMLDialogElement>(null)
  const sheetOpener = useRef<HTMLButtonElement>(null)
  // 날짜 창(2026-12-17): 안 끝난 업무 먼저, 그다음 시간·시작일 순.
  const statusRank = { '진행 중': 0, '대기': 1, '완료': 2 }
  const sheetTasks = sheetDate ? tasks.filter(task => overlaps(task, sheetDate)).sort((a, b) =>
    statusRank[a.status] - statusRank[b.status] || (a.time || '99').localeCompare(b.time || '99') || a.start.localeCompare(b.start)) : []
  const sheetCounts = { open: sheetTasks.filter(task => task.status !== '완료').length, done: sheetTasks.filter(task => task.status === '완료').length }
  const sheetOpen = Boolean(sheetDate)
  useEffect(() => {
    const dialog = daySheet.current
    if (!sheetOpen || !dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [sheetOpen])
  const stepSheet = (direction: number) => {
    if (!sheetDate) return
    const next = shiftDate(sheetDate, direction)
    setSheetDate(next)
    if (next.slice(0, 7) === cursor.slice(0, 7)) setCursor(next)
  }
  const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(-2))}`
  const pick = (date: string, opener: HTMLButtonElement) => {
    if (mode !== 'month' || date.slice(0, 7) === cursor.slice(0, 7)) setCursor(date)
    if (mode === 'month') {
      sheetOpener.current = opener
      setSheetDate(date)
    }
  }
  const dismissSheet = () => {
    setSheetDate(undefined)
    requestAnimationFrame(() => sheetOpener.current?.focus({ preventScroll: true }))
  }
  const dateButton = (date: string, taskCount: number) => <button type="button" className="sw-date" aria-label={date + ' 업무 조회'} aria-pressed={date === cursor} onClick={event => pick(date, event.currentTarget)}>
    <span>{Number(date.slice(-2))}</span>{date === today && <small>오늘</small>}
    <span className="sw-mobile-count">{taskCount || ''}</span>
  </button>

  const eventButton = (task: Task, style?: CSSProperties) => {
    const done = task.status === '완료', label = task.categories.map(categoryLabel).join('·')
    return <button className={`sw-event sw-event-${done ? 'done' : task.category}`} key={task.id} type="button" style={style}
      onClick={() => open(task)} title={`${label} · ${task.company || task.title}${showOwner && task.assigneeName ? ' · 담당자 ' + task.assigneeName : ''}${done ? ' · 완료' : ''}${task.collaborators?.length ? ' · ' + collabText(task) : ''}`}>
      <span className="sw-event-cat">{done ? <CircleCheck size={13} aria-hidden="true" /> : <i aria-hidden="true" />}{done ? '완료' : label}</span>
      <span className="sw-event-name">{!!task.collaborators?.length && <Users className="sw-collab-mark" size={12} aria-label="멤버가 있는 업무" />}{task.company || task.title}</span>
      {showOwner && task.assigneeName && <span className="sw-event-owner"><span className="sw-event-owner-label">담당자 </span>{shortName(task.assigneeName)}</span>}
    </button>
  }

  return <section className="sw-card sw-calendar" aria-label="캘린더">
    <header className="sw-calendar-tools">
      <div className="sw-toolbar">
        <button className="sw-secondary" type="button" onClick={() => setCursor(today)}>오늘</button>
        <div className="sw-period-nav">
          <button type="button" onClick={() => move(-1)} aria-label="이전 기간"><ChevronLeft size={18} /></button>
          <button type="button" onClick={() => move(1)} aria-label="다음 기간"><ChevronRight size={18} /></button>
        </div>
        <h2>{mode === 'day' ? cursor : monthLabel.format(first)}</h2>
      </div>
      <div className="sw-toolbar">
        {space && <div className="sw-mode sw-space-mode" role="group" aria-label="캘린더 전환">
          <button type="button" aria-pressed={space.current === 'team'} onClick={() => space.switchTo('team')}>팀</button>
          <button type="button" aria-pressed={space.current === 'personal'} onClick={() => space.switchTo('personal')}>개인</button>
        </div>}
        <div className="sw-mode" aria-label="캘린더 보기">{(Object.keys(modes) as CalendarMode[]).map(value =>
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{modes[value]}</button>)}</div>
        {!readOnly && <button className="sw-primary sw-create" type="button" onClick={() => create(cursor)}><Plus size={16} /><span>새 업무 등록</span></button>}
      </div>
    </header>
    <div className={`sw-days sw-days-${mode}`}>
      {(mode === 'day' ? [weekdays[new Date(cursor).getUTCDay()]] : weekdays).map(day => <div className={'sw-weekday' + (day === '일' ? ' sw-sun' : day === '토' ? ' sw-sat' : '')} key={day}>{day}</div>)}
      {mode === 'day' ? <div className={dayClass(cursor)}>
        {dateButton(cursor, selectedTasks.length)}
        <div className="sw-events">{selectedTasks.map(task => eventButton(task))}</div>
      </div> : Array.from({ length: count / 7 }, (_, week) => {
        const dates = Array.from({ length: 7 }, (_, day) => shiftDate(firstKey, week * 7 + day))
        const { bars, lanes } = weekLayout(tasks, dates)
        const monthly = mode === 'month'
        const shown = monthly ? bars.filter(bar => bar.lane < monthLanes) : bars
        const rows = monthly ? `repeat(${monthLanes}, var(--sw-month-event-height)) minmax(0, 1fr)` : lanes ? `repeat(${lanes}, auto) 1fr` : '1fr'
        return <div className="sw-week-row" key={dates[0]}
          style={{ gridTemplateRows: `var(--sw-week-date-height) ${rows}` }}>
          {dates.map((date, column) => {
            const daily = bars.filter(({ task }) => overlaps(task, date))
            const hidden = monthly ? daily.filter(bar => bar.lane >= monthLanes).length : 0
            return <div className={dayClass(date)} key={date} style={{ gridColumn: column + 1, gridRow: '1 / -1' }}>
              {dateButton(date, daily.length)}
              {hidden > 0 && <button className="sw-month-more" type="button" onClick={event => pick(date, event.currentTarget)}
                aria-label={`${date} 업무 ${daily.length}건 전체 보기, ${hidden}건 더 있음`}>+{hidden}건</button>}
            </div>
          })}
          {shown.map(({ task, style }) => eventButton(task, style))}
        </div>
      })}
    </div>
    {sheetDate && <dialog ref={daySheet} className={'sw-sheet sw-day-sheet' + (phone ? ' sw-day-agenda' : '')} aria-label={sheetDate + ' 업무'}
      onCancel={event => { event.preventDefault(); dismissSheet() }} onClick={event => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dismissSheet()
      }}>
        {phone ? <DayAgenda date={sheetDate} today={today} tasks={sheetTasks} showOwner={showOwner} step={stepSheet} close={dismissSheet}
          open={task => { setSheetDate(undefined); open(task) }} create={readOnly ? undefined : () => { const date = sheetDate; setSheetDate(undefined); create(date) }} /> : <>
        <header className="sw-ds-head">
          <button type="button" className="sw-ds-step" onClick={() => stepSheet(-1)} aria-label="전날"><ChevronLeft size={18} /></button>
          <div className="sw-ds-title">
            <strong className={weekend(sheetDate).trim()}>{Number(sheetDate.slice(5, 7))}월 {Number(sheetDate.slice(-2))}일
              <span>({weekdays[new Date(sheetDate + 'T00:00:00Z').getUTCDay()]})</span>
              {sheetDate === today && <em>오늘</em>}</strong>
            <small>{sheetTasks.length ? <>업무 {sheetTasks.length}건{sheetCounts.open > 0 && <> · 남은 업무 <b>{sheetCounts.open}</b></>}{sheetCounts.done > 0 && <> · 완료 {sheetCounts.done}</>}</> : '일정 없음'}</small>
          </div>
          <button type="button" className="sw-ds-step" onClick={() => stepSheet(1)} aria-label="다음날"><ChevronRight size={18} /></button>
          <button type="button" className="sw-ds-close" onClick={dismissSheet} aria-label="닫기"><X size={18} /></button>
        </header>
        <ul className="sw-day-sheet-list">
          {sheetTasks.map(task => {
            const done = task.status === '완료', late = overdueDays(task, today)
            const period = task.start !== task.end ? `${shortDate(task.start)} ~ ${shortDate(task.end)}` : ''
            const time = task.time ? task.time + (task.endTime ? '–' + task.endTime : '') : ''
            return <li key={task.id}>
              <button type="button" className={`sw-ds-task sw-event-${task.category}${done ? ' sw-ds-done' : ''}`} onClick={() => { setSheetDate(undefined); open(task) }}>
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
            </li>
          })}
          {!sheetTasks.length && <li className="sw-ds-empty"><CalendarDays size={28} aria-hidden="true" /><strong>이 날은 등록된 업무가 없어요</strong>{!readOnly && <small>아래 버튼으로 바로 등록할 수 있어요.</small>}</li>}
        </ul>
        {!readOnly && <footer className="sw-ds-foot"><button type="button" className="sw-primary sw-sheet-add" onClick={() => { const date = sheetDate; setSheetDate(undefined); create(date) }}><Plus size={16} />이 날짜에 업무 등록</button></footer>}
        </>}
    </dialog>}
  </section>
}
