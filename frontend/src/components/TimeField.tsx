import { useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import { Clock } from 'lucide-react'
import { PickSheet } from './PickMenu'

const two = (value: number) => String(value).padStart(2, '0')
const timeLabel = (time: string) => `${+time.slice(0, 2) < 12 ? '오전' : '오후'} ${+time.slice(0, 2) % 12 || 12}:${time.slice(3)}`

/**
 * 시각 고르기(2026-12-28): 둥근 시계판에서 시를 누르면 분(5분 단위)으로 넘어가고, 분을 누르면 닫힌다. 바늘을 끌어 돌려도 된다.
 * 값은 'HH:MM' 또는 빈 글자(정하지 않음)이고 숨은 칸(name)으로 양식에 실린다. min보다 이른 시각은 고를 수 없다.
 */
export default function TimeField({ label, name, value, min = '', form, className = 'sw-field-pick', onPick }: {
  label: string; name: string; value: string; min?: string; form?: string; className?: string; onPick: (time: string) => void
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)
  return <>
    <input type="hidden" name={name} form={form} value={value} />
    <button type="button" className={'sw-pick sw-date-field ' + className} aria-haspopup="dialog" aria-expanded={!!anchor} onClick={event => setAnchor(event.currentTarget)}>
      <span className="sr-only">{label}: </span><span className={'sw-pick-label' + (value ? '' : ' is-empty')}>{value ? timeLabel(value) : '선택 안 함'}</span><Clock size={16} aria-hidden="true" />
    </button>
    {anchor && <PickSheet name={label + ' 선택'} anchor={anchor} close={close} height={350} back>
      <TimePicker value={value} min={min} pick={onPick} close={close} />
    </PickSheet>}
  </>
}

function TimePicker({ value, min, pick, close }: { value: string; min: string; pick: (time: string) => void; close: () => void }) {
  const [afternoon, setAfternoon] = useState(() => (value || min) >= '12:00')
  const [part, setPart] = useState<'hour' | 'minute'>('hour')
  // 바늘을 끌어 돌리는 중인지. 끌고 난 뒤 따라오는 click은 무시한다.
  const drag = useRef<{ x: number; y: number; state: 'down' | 'moved' | 'done' }>(undefined)
  const hour = value ? +value.slice(0, 2) : undefined
  const minute = value ? +value.slice(3) : undefined
  const hourOf = (index: number) => index + (afternoon ? 12 : 0)
  const allowed = (index: number) => part === 'hour' ? two(hourOf(index)) + ':59' >= min : `${two(hour!)}:${two(index * 5)}` >= min
  const choose = (nextHour: number, nextMinute: number) => {
    const next = `${two(nextHour)}:${two(nextMinute)}`
    pick(next < min ? min : next)
  }
  const point = (index: number) => {
    if (!allowed(index)) return false
    if (part === 'hour') choose(hourOf(index), minute ?? 0)
    else choose(hour!, index * 5)
    return true
  }
  // 시를 고르면 분으로 넘어가고, 분을 고르면 닫는다.
  const finish = (index: number) => {
    if (!point(index)) return
    if (part === 'hour') setPart('minute')
    else close()
  }
  const turn = (next: boolean) => {
    setAfternoon(next)
    if (hour !== undefined) choose(hour % 12 + (next ? 12 : 0), minute!)
  }
  // 시계판 가운데에서 누른 곳까지의 방향을 12칸 중 하나로 바꾼다.
  const indexAt = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const angle = Math.atan2(event.clientX - box.left - box.width / 2, box.top + box.height / 2 - event.clientY)
    return (Math.round(angle / (Math.PI / 6)) + 12) % 12
  }
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
    if (!step) return
    event.preventDefault()
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button')]
    buttons[(buttons.indexOf(document.activeElement as HTMLElement) + step + 12) % 12]?.focus()
  }
  const angle = part === 'hour' ? hour === undefined ? undefined : hour % 12 * 30 : minute! * 6
  const first = hour === undefined ? 9 : hour % 12
  return <div className="sw-date-pick sw-time-pick">
    <div className="sw-time-head">
      <div className="sw-time-half" role="group" aria-label="오전·오후">
        <button type="button" aria-pressed={!afternoon} disabled={min >= '12:00'} onClick={() => turn(false)}>오전</button>
        <button type="button" aria-pressed={afternoon} onClick={() => turn(true)}>오후</button>
      </div>
      <div className="sw-time-now" role="group" aria-label="고칠 곳">
        <button type="button" aria-label="시 고르기" aria-pressed={part === 'hour'} onClick={() => setPart('hour')}>{hour === undefined ? '--' : hour % 12 || 12}</button>:
        <button type="button" aria-label="분 고르기" aria-pressed={part === 'minute'} disabled={hour === undefined} onClick={() => setPart('minute')}>{minute === undefined ? '--' : two(minute)}</button>
      </div>
    </div>
    <div className="sw-clock" role="group" aria-label={part === 'hour' ? '시' : '분'} onKeyDown={keys}
      onPointerDown={event => { drag.current = { x: event.clientX, y: event.clientY, state: 'down' } }}
      onPointerMove={event => {
        const start = drag.current
        if (!start || start.state === 'done' || !event.buttons) return
        if (start.state === 'down') {
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) return
          start.state = 'moved'
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        point(indexAt(event))
      }}
      onPointerUp={event => { if (drag.current?.state === 'moved') { drag.current.state = 'done'; finish(indexAt(event)) } }}
      onClick={event => {
        const moved = drag.current?.state === 'done'
        drag.current = undefined
        const button = (event.target as HTMLElement).closest('button')
        if (!moved) finish(button ? Number(button.value) : indexAt(event))
      }}>
      {angle !== undefined && <i className="sw-clock-hand" style={{ rotate: angle + 'deg' }} aria-hidden="true" />}
      {Array.from({ length: 12 }, (_, index) => {
        const chosen = part === 'hour' ? hour !== undefined && hour === hourOf(index) : minute === index * 5
        return <button key={index} type="button" value={index} style={{ '--turn': index * 30 + 'deg' } as CSSProperties} aria-pressed={chosen} aria-disabled={!allowed(index) || undefined}
          data-pick-first={index === first ? '' : undefined} aria-label={part === 'hour' ? `${index || 12}시` : `${index * 5}분`}>{part === 'hour' ? index || 12 : two(index * 5)}</button>
      })}
    </div>
    <div className="sw-date-foot">
      <button type="button" className="sw-date-today" disabled={!value} onClick={() => { pick(''); close() }}>지우기</button>
      <button type="button" className="sw-date-today" onClick={close}>완료</button>
    </div>
  </div>
}
