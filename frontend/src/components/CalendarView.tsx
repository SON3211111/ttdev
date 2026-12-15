import { useContext, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Plus } from 'lucide-react'
import { CategoryBadge } from './SharedBadges'
import { KindContext } from './kind-context'
import type { SaveTarget } from './TaskDrawer'
import { calendarGrid, calendarStep, categoryLabel, overdueDays, overlaps, shiftDate, type Task } from './smartwork-data'

export type CalendarMode = 'month' | 'week' | 'day'
const modes = { month: '월', week: '주', day: '일' }
const weekdays = ['일', '월', '화', '수', '목', '금', '토']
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
      return { task, style: { gridColumn: `${start + 1} / ${end + 2}`, gridRow: lane + 2 } }
    })
  return { bars, lanes: laneEnds.length }
}

export default function CalendarView({ cursor, setCursor, mode, setMode, tasks, open, create, today, readOnly = false, space }: {
  cursor: string; setCursor: (date: string) => void; mode: CalendarMode; setMode: (mode: CalendarMode) => void
  tasks: Task[]; open: (task: Task) => void; create: (date: string) => void; today: string; readOnly?: boolean; space?: CalendarSpace
}) {
  const kind = useContext(KindContext)
  const { first, firstKey, count } = calendarGrid(cursor, mode)
  const showOwner = space?.current !== 'personal'
  const move = (direction: number) => setCursor(calendarStep(cursor, mode, direction))
  const selectedTasks = tasks.filter(task => overlaps(task, cursor))
  // 주말(2026-12-15): 일요일 빨강·토요일 파랑 글자와 옅은 바탕.
  const weekend = (date: string) => { const day = new Date(date + 'T00:00:00Z').getUTCDay(); return day === 0 ? ' sw-sun' : day === 6 ? ' sw-sat' : '' }
  const dayClass = (date: string) => `sw-day${weekend(date)}${date === cursor ? ' sw-day-selected' : ''}${date === today ? ' sw-day-today' : ''}${date.slice(0, 7) !== cursor.slice(0, 7) ? ' sw-other-month' : ''}`
  // 휴대폰 월 보기(2026-12-14): 날짜를 누르면 그날 업무가 아래에서 올라오는 목록으로 뜬다(페이지 아래 목록은 탭 바·안내 띠에 가려 끝까지 안 보일 수 있음).
  const [sheetDate, setSheetDate] = useState<string>()
  const sheetTasks = sheetDate ? tasks.filter(task => overlaps(task, sheetDate)) : []
  const pick = (date: string) => {
    setCursor(date)
    if (mode === 'month' && window.matchMedia('(max-width: 720px)').matches) setSheetDate(date)
  }
  const dateButton = (date: string, taskCount: number) => <button type="button" className="sw-date" aria-label={date + ' 업무 조회'} aria-pressed={date === cursor} onClick={() => pick(date)}>
    <span>{Number(date.slice(-2))}</span>{date === today && <small>오늘</small>}
    <span className="sw-mobile-count">{taskCount || ''}</span>
  </button>

  const eventButton = (task: Task, style?: CSSProperties) => {
    const late = overdueDays(task, today), done = task.status === '완료', label = categoryLabel(task.category, kind)
    return <button className={`sw-event sw-event-${done ? 'done' : task.category}${late > 0 ? ' sw-event-overdue' : ''}`} key={task.id} type="button" style={style}
      onClick={() => open(task)} title={`${label} · ${task.company || task.title}${showOwner && task.assigneeName ? ' · 담당자 ' + task.assigneeName : ''}${done ? ' · 완료' : ''}`}>
      <span className="sw-event-cat">{late > 0 ? <CircleAlert size={13} aria-hidden="true" /> : done ? <CircleCheck size={13} aria-hidden="true" /> : <i aria-hidden="true" />}{done ? '완료' : label}</span>
      <span className="sw-event-name">{task.company || task.title}{late > 0 && <b className="sw-event-late">D+{late}</b>}</span>
      {showOwner && task.assigneeName && <span className="sw-event-owner">담당자 {shortName(task.assigneeName)}</span>}
    </button>
  }

  // 보이는 기간 요약(2026-12-15): 상태별 건수를 한 줄 막대로. 색 옆에 늘 숫자를 적는다.
  const rangeEnd = shiftDate(firstKey, count - 1)
  const inRange = tasks.filter(task => overlaps(task, firstKey, rangeEnd))
  const lateCount = inRange.filter(task => overdueDays(task, today) > 0).length
  const parts = [
    { key: 'wait', label: '대기', count: inRange.filter(task => task.status === '대기').length },
    { key: 'doing', label: '진행 중', count: inRange.filter(task => task.status === '진행 중').length },
    { key: 'done', label: '완료', count: inRange.filter(task => task.status === '완료').length },
  ]
  const summary = inRange.length > 0 && <div className="sw-cal-summary">
    <p><b>{mode === 'week' ? '이 주' : `${first.getUTCMonth() + 1}월`} 업무 {inRange.length}건</b>
      {parts.map(part => <span key={part.key} className={'sw-cal-key is-' + part.key}><i aria-hidden="true" />{part.label} {part.count}</span>)}
      {lateCount > 0 && <span className="sw-cal-key is-late"><CircleAlert size={13} aria-hidden="true" />지연 {lateCount}</span>}</p>
    <div className="sw-cal-stack" role="img" aria-label={parts.map(part => `${part.label} ${part.count}건`).join(', ')}>
      {parts.filter(part => part.count).map(part => <i key={part.key} className={'is-' + part.key} style={{ flexGrow: part.count }} />)}</div>
  </div>

  return <section className="sw-card sw-calendar" aria-label="영업 캘린더">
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
    {mode !== 'day' && summary}
    <div className={`sw-days sw-days-${mode}`}>
      {(mode === 'day' ? [weekdays[new Date(cursor).getUTCDay()]] : weekdays).map(day => <div className={'sw-weekday' + (day === '일' ? ' sw-sun' : day === '토' ? ' sw-sat' : '')} key={day}>{day}</div>)}
      {mode === 'day' ? <div className={dayClass(cursor)}>
        {dateButton(cursor, selectedTasks.length)}
        <div className="sw-events">{selectedTasks.map(task => eventButton(task))}</div>
      </div> : Array.from({ length: count / 7 }, (_, week) => {
        const dates = Array.from({ length: 7 }, (_, day) => shiftDate(firstKey, week * 7 + day))
        const { bars, lanes } = weekLayout(tasks, dates)
        return <div className="sw-week-row" key={dates[0]}
          style={{ gridTemplateRows: `var(--sw-week-date-height) ${lanes ? `repeat(${lanes}, auto) ` : ''}1fr` }}>
          {dates.map((date, column) => <div className={dayClass(date)} key={date} style={{ gridColumn: column + 1, gridRow: '1 / -1' }}>
            {dateButton(date, bars.filter(({ task }) => overlaps(task, date)).length)}
          </div>)}
          {bars.map(({ task, style }) => eventButton(task, style))}
        </div>
      })}
    </div>
    <div className="sw-date-list">
      <strong>{cursor} 업무</strong>
      {selectedTasks.map(task => <button key={task.id} type="button" onClick={() => open(task)}><CategoryBadge category={task.category} /> {task.company || task.title}{showOwner && task.assigneeName && <small> · {shortName(task.assigneeName)}</small>}</button>)}
      {!selectedTasks.length && <p>등록된 업무가 없습니다.</p>}
    </div>
    {sheetDate && <div className="sw-sheet-backdrop" onClick={() => setSheetDate(undefined)}>
      <div className="sw-sheet sw-day-sheet" role="dialog" aria-modal="true" aria-label={sheetDate + ' 업무'} onClick={event => event.stopPropagation()}>
        <i className="sw-sheet-grip" aria-hidden="true" />
        <p className="sw-sheet-title"><strong>{Number(sheetDate.slice(5, 7))}월 {Number(sheetDate.slice(-2))}일</strong><small>업무 {sheetTasks.length}건</small></p>
        <div className="sw-day-sheet-list">
          {sheetTasks.map(task => {
            const late = overdueDays(task, today), done = task.status === '완료'
            return <button key={task.id} type="button" className="sw-sheet-task" onClick={() => { setSheetDate(undefined); open(task) }}>
              <CategoryBadge category={task.category} />
              <span><strong>{task.title || task.company}</strong><small>{[task.company, showOwner && task.assigneeName ? shortName(task.assigneeName) : '', done ? '완료' : task.status].filter(Boolean).join(' · ')}</small></span>
              {late > 0 && <b className="sw-overdue-badge">D+{late}</b>}
            </button>
          })}
          {!sheetTasks.length && <p className="sw-empty">등록된 업무가 없습니다.</p>}
        </div>
        {!readOnly && <button type="button" className="sw-primary sw-sheet-add" onClick={() => { const date = sheetDate; setSheetDate(undefined); create(date) }}><Plus size={16} />이 날짜에 업무 등록</button>}
        <button type="button" className="sw-sheet-cancel" onClick={() => setSheetDate(undefined)}>닫기</button>
      </div>
    </div>}
  </section>
}
