import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, CircleCheck, Plus, Users, X } from 'lucide-react'
import DayTaskCard from './DayTaskCard'
import type { SaveTarget } from './TaskDrawer'
import { useBackClose } from './use-back-close'
import { useMonthLanes } from './use-month-lanes'
import { categoryLabel, categoryStyle, isLightCategory } from './work-categories'
import { calendarGrid, calendarStep, collabText, overlaps, shiftDate, type Task } from './smartwork-data'

export type CalendarMode = 'month' | 'week' | 'day'
const modes = { month: '월', week: '주', day: '일' }
const weekdays = ['일', '월', '화', '수', '목', '금', '토']
const monthLabel = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', timeZone: 'UTC' })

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

export default function CalendarView({ cursor, setCursor, mode, setMode, tasks, open, create, today, readOnly = false, space, tools }: {
  cursor: string; setCursor: (date: string) => void; mode: CalendarMode; setMode: (mode: CalendarMode) => void
  tasks: Task[]; open: (task: Task) => void; create: (date: string) => void; today: string; readOnly?: boolean; space?: SaveTarget
  /** 도구 줄 오른쪽 앞에 놓을 것(누구의 일정·상세 검색) */
  tools?: ReactNode
}) {
  const { first, firstKey, count } = calendarGrid(cursor, mode)
  const monthly = mode === 'month'
  const weeks = mode === 'day' ? [] : Array.from({ length: count / 7 }, (_, week) => {
    const dates = Array.from({ length: 7 }, (_, day) => shiftDate(firstKey, week * 7 + day))
    return { dates, ...weekLayout(tasks, dates) }
  })
  const { days, shape, height, cap, weekRows } = useMonthLanes(weeks.map(week => week.lanes), monthly)
  const showOwner = space !== 'personal'
  const move = (direction: number) => setCursor(calendarStep(cursor, mode, direction))
  const selectedTasks = tasks.filter(task => overlaps(task, cursor))
  // 주말(2026-12-15): 일요일 빨강·토요일 파랑 글자와 옅은 바탕.
  const weekend = (date: string) => { const day = new Date(date + 'T00:00:00Z').getUTCDay(); return day === 0 ? ' sw-sun' : day === 6 ? ' sw-sat' : '' }
  const dayClass = (date: string) => `sw-day${weekend(date)}${date === cursor ? ' sw-day-selected' : ''}${date === today ? ' sw-day-today' : ''}${date.slice(0, 7) !== cursor.slice(0, 7) ? ' sw-other-month' : ''}`
  // 월 보기에서는 날짜와 더 보기 버튼으로 그날의 전체 업무를 연다.
  const [sheetDate, setSheetDate] = useState<string>()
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
  useBackClose(sheetOpen, dismissSheet)
  // 월 보기의 앞뒤 달 칸과, 보는 달에 하루도 걸치지 않는 업무.
  const outside = (date: string) => monthly && date.slice(0, 7) !== cursor.slice(0, 7)
  const outsideTask = (task: Task) => monthly && (task.end.slice(0, 7) < cursor.slice(0, 7) || task.start.slice(0, 7) > cursor.slice(0, 7))
  const dateButton = (date: string, taskCount: number) => <button type="button" className="sw-date" aria-label={date + ' 업무 조회'} aria-pressed={date === cursor} onClick={event => pick(date, event.currentTarget)}>
    <span>{outside(date) ? `${Number(date.slice(5, 7))}/${Number(date.slice(-2))}` : Number(date.slice(-2))}</span>{date === today && <small>오늘</small>}
    <span className="sw-mobile-count">{taskCount || ''}</span>
  </button>

  const eventButton = (task: Task, style?: CSSProperties) => {
    const done = task.status === '완료', label = task.categories.map(categoryLabel).join('·')
    // 막대에는 제목, 업체명, 담당자를 보인다(2026-12-29 사용자 요청). 제목이 없는 예전 업무는 업체명이 제목 자리에 온다.
    const firm = task.title ? task.company : '', who = showOwner && task.assigneeName ? shortName(task.assigneeName) : ''
    // 세 줄 막대는 업무구분이 맨 윗줄에 따로 나온다. 낮은 월 막대는 아랫줄 앞에 붙이고, 여러 개면 첫 구분과 나머지 개수만(전체는 title).
    const low = monthly && shape !== 'full' && shape !== 'tight'
    const kind = low && task.categories.length ? categoryLabel(task.categories[0]) + (task.categories.length > 1 ? ` +${task.categories.length - 1}` : '') : ''
    return <button className={'sw-event' + (done ? ' sw-event-done' : isLightCategory(task.category) ? ' sw-event-light' : '') + (outsideTask(task) ? ' sw-event-outside' : '')} key={task.id} type="button" style={done ? style : { ...categoryStyle(task.category), ...style }}
      onClick={() => open(task)} title={`${label} · ${task.title || task.company}${firm ? ' · ' + firm : ''}${showOwner && task.assigneeName ? ' · 담당자 ' + task.assigneeName : ''}${done ? ' · 완료' : ''}${task.collaborators?.length ? ' · ' + collabText(task) : ''}`}>
      {!low && <span className="sw-event-cat">{done ? <CircleCheck size={13} aria-hidden="true" /> : <i aria-hidden="true" />}<span>{done ? '완료 · ' + label : label}</span></span>}
      <span className="sw-event-name"><span className="sw-event-title">{task.title || task.company}</span>{!!task.collaborators?.length && <Users className="sw-collab-mark" size={12} aria-label="멤버가 있는 업무" />}</span>
      {(kind || firm || who) && <span className="sw-event-owner">{kind && <span className="sw-event-kind">{kind}</span>}{firm && <span className="sw-event-firm">{firm}</span>}{who && <span className="sw-event-who">{who}</span>}</span>}
    </button>
  }

  return <section className="sw-card sw-calendar" aria-label="캘린더">
    <header className="sw-calendar-tools">
      <div className="sw-toolbar">
        <div className="sw-period-nav">
          <button type="button" onClick={() => move(-1)} aria-label="이전 기간" title="이전"><ChevronLeft size={20} /></button>
          <h2>{mode === 'day' ? cursor : monthLabel.format(first)}</h2>
          <button type="button" onClick={() => move(1)} aria-label="다음 기간" title="다음"><ChevronRight size={20} /></button>
        </div>
      </div>
      <div className="sw-toolbar">
        {tools}
        <div className="sw-mode" aria-label="캘린더 보기">{(Object.keys(modes) as CalendarMode[]).map(value =>
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{modes[value]}</button>)}</div>
        {!readOnly && <button className="sw-primary sw-create" type="button" aria-label="새 업무 등록" title="새 업무 등록" onClick={() => create(cursor)}><Plus size={20} aria-hidden="true" /></button>}
      </div>
    </header>
    <div className={`sw-days sw-days-${mode}${monthly ? ' sw-bar-' + shape : ''}`} ref={days} style={monthly ? { gridTemplateRows: 'max-content ' + weekRows } : undefined}>
      {(mode === 'day' ? [weekdays[new Date(cursor).getUTCDay()]] : weekdays).map(day => <div className={'sw-weekday' + (day === '일' ? ' sw-sun' : day === '토' ? ' sw-sat' : '')} key={day}>{day}</div>)}
      {mode === 'day' ? <div className={dayClass(cursor)}>
        {dateButton(cursor, selectedTasks.length)}
        <div className="sw-events">{selectedTasks.map(task => eventButton(task))}</div>
      </div> : Array.from(weeks, ({ dates, bars, lanes }) => {
        const shown = monthly ? bars.filter(bar => bar.lane < cap) : bars
        const rows = !lanes ? '1fr' : monthly ? `repeat(${Math.min(lanes, cap)}, ${height}px) minmax(0, 1fr)` : `repeat(${lanes}, auto) 1fr`
        return <div className="sw-week-row" key={dates[0]}
          style={{ gridTemplateRows: `var(--sw-week-date-height) ${rows}` }}>
          {dates.map((date, column) => {
            const daily = bars.filter(({ task }) => overlaps(task, date))
            const hidden = monthly ? daily.filter(bar => bar.lane >= cap).length : 0
            return <div className={dayClass(date)} key={date} style={{ gridColumn: column + 1, gridRow: '1 / -1' }}>
              {dateButton(date, daily.length)}
              {hidden > 0 && <button className="sw-month-more" type="button" onClick={event => pick(date, event.currentTarget)}
                aria-label={`${date} 업무 ${daily.length}건 전체 보기, ${hidden}건 더 있음`}>+{hidden}<span>건</span></button>}
            </div>
          })}
          {shown.map(({ task, style }) => eventButton(task, style))}
        </div>
      })}
    </div>
    {sheetDate && <dialog ref={daySheet} className="sw-sheet sw-day-sheet" aria-label={sheetDate + ' 업무'}
      onCancel={event => { event.preventDefault(); dismissSheet() }} onClick={event => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dismissSheet()
      }}>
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
          {sheetTasks.map(task => <li key={task.id}><DayTaskCard task={task} today={today} showOwner={showOwner} open={() => { setSheetDate(undefined); open(task) }} /></li>)}
          {!sheetTasks.length && <li className="sw-ds-empty"><CalendarDays size={28} aria-hidden="true" /><strong>이 날은 등록된 업무가 없어요</strong>{!readOnly && <small>아래 버튼으로 바로 등록할 수 있어요.</small>}</li>}
        </ul>
        {!readOnly && <footer className="sw-ds-foot"><button type="button" className="sw-primary sw-sheet-add" title="이 날짜에 업무 추가" onClick={() => { const date = sheetDate; setSheetDate(undefined); create(date) }}><Plus size={20} aria-hidden="true" />업무 추가</button></footer>}
    </dialog>}
  </section>
}
