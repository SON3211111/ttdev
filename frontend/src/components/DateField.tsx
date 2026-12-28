import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { PickSheet } from './PickMenu'
import { calendarGrid, calendarStep, seoulDate, shiftDate } from './smartwork-data'

const weekdays = ['일', '월', '화', '수', '목', '금', '토']
const dayLabel = (date: string) => `${date.slice(0, 4) === seoulDate().slice(0, 4) ? '' : date.slice(0, 4) + '년 '}${+date.slice(5, 7)}월 ${+date.slice(8)}일 (${weekdays[new Date(date).getUTCDay()]})`

// 칸이 좁아 다른 해는 '2027. 1. 5 (화)'처럼 줄여 쓴다.
const fieldLabel = (date: string) => date.slice(0, 4) === seoulDate().slice(0, 4) ? dayLabel(date) : `${date.slice(0, 4)}. ${+date.slice(5, 7)}. ${+date.slice(8)} (${weekdays[new Date(date).getUTCDay()]})`

type DateRange = { min?: string; max?: string; from?: string; to?: string }

/** 날짜 칸(2026-12-28): 브라우저 기본 달력 대신 쓰는 앱 모양 달력. 값은 숨은 칸(name)으로 양식에 실린다. */
export default function DateField({ label, name, ...rest }: DateRange & { label: string; name: string; value: string; onPick: (date: string) => void }) {
  return <div className="sw-scope-item"><span className="sw-field-label" aria-hidden="true">{label}</span>
    <input type="hidden" name={name} value={rest.value} />
    <DateButton label={label} {...rest} />
  </div>
}

/**
 * 누르면 달력이 열리는 버튼. children이 있으면 날짜 대신 그것을 보인다(보고서 머리의 날짜 글자).
 * from·to는 달력에 칠할 기간이고 min~max 밖의 날은 고를 수 없다. clearable이면 '지우기'로 비울 수 있다(빈 글자).
 */
export function DateButton({ label, value, disabled, className = 'sw-pick sw-field-pick sw-date-field', clearable, onPick, children, ...range }: DateRange & {
  label: string; value: string; disabled?: boolean; className?: string; clearable?: boolean; onPick: (date: string) => void; children?: ReactNode
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)
  return <>
    <button type="button" className={className} disabled={disabled} aria-haspopup="dialog" aria-expanded={!!anchor} onClick={event => setAnchor(event.currentTarget)}>
      <span className="sr-only">{label}: </span>
      {children ?? <><span className={'sw-pick-label' + (value ? '' : ' is-empty')}>{value ? fieldLabel(value) : '날짜 선택'}</span><CalendarDays size={16} aria-hidden="true" /></>}
    </button>
    {anchor && <PickSheet name={label + ' 선택'} anchor={anchor} close={close} height={380} back>
      <MonthPicker value={value} {...range} clearable={clearable} pick={date => { close(); if (date !== value) onPick(date) }} />
    </PickSheet>}
  </>
}

function MonthPicker({ value, min = '', max = '9999', from = value, to = value, clearable, pick }: DateRange & { value: string; clearable?: boolean; pick: (date: string) => void }) {
  // focus: 화살표로 옮겨 다니는 날. 보이는 달은 이 날의 달이다.
  const [focus, setFocus] = useState(() => value || from || to || seoulDate())
  const days = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  const today = seoulDate()
  const blocked = (day: string) => day < min || day > max
  const { year, month, firstKey } = calendarGrid(focus, 'month')
  useEffect(() => {
    if (byKey.current) days.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
    byKey.current = false
  }, [focus])
  const step = (direction: number) => setFocus(now => {
    const next = calendarStep(now, 'month', direction)
    return next.slice(0, 7) === value.slice(0, 7) ? value : next
  })
  const keys = (event: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const turn = { PageUp: -1, PageDown: 1 }[event.key]
    if (!move && !turn) return
    event.preventDefault()
    event.stopPropagation()
    byKey.current = true
    if (turn) step(turn)
    else setFocus(shiftDate(focus, move!))
  }
  return <div className="sw-date-pick">
    <div className="sw-date-head">
      <button type="button" aria-label="이전 달" onClick={() => step(-1)}><ChevronLeft size={18} /></button>
      <strong aria-live="polite">{year}년 {month}월</strong>
      <button type="button" aria-label="다음 달" onClick={() => step(1)}><ChevronRight size={18} /></button>
    </div>
    <div className="sw-date-week" aria-hidden="true">{weekdays.map(day => <span key={day}>{day}</span>)}</div>
    {/* 달마다 창 높이가 달라지지 않게 늘 여섯 주를 그린다. */}
    <div className="sw-date-days" ref={days} role="group" aria-label={`${year}년 ${month}월`} onKeyDown={keys}>{Array.from({ length: 42 }, (_, index) => {
      const day = shiftDate(firstKey, index)
      const state = [day.slice(0, 7) !== focus.slice(0, 7) && 'is-other', day === today && 'is-today', !!from && from < to && day >= from && day <= to && 'is-range', day === from && 'is-from', day === to && 'is-to']
      return <button key={day} type="button" className={state.filter(Boolean).join(' ')} tabIndex={day === focus ? 0 : -1} data-pick-first={day === focus ? '' : undefined}
        aria-label={dayLabel(day) + (day === today ? ' 오늘' : '')} aria-pressed={day === value} aria-disabled={blocked(day) || undefined} onClick={() => { if (!blocked(day)) pick(day) }}><span>{+day.slice(8)}</span></button>
    })}</div>
    <div className="sw-date-foot">
      {clearable && <button type="button" className="sw-date-today" disabled={!value} onClick={() => pick('')}>지우기</button>}
      <button type="button" className="sw-date-today" disabled={blocked(today)} onClick={() => pick(today)}>오늘</button>
    </div>
  </div>
}
