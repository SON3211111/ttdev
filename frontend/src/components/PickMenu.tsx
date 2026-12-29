import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, X, type LucideIcon } from 'lucide-react'
import { useBackClose } from './use-back-close'

/** 목록 한 줄. icon이 없으면 이름 첫 글자를 동그라미로 보인다. disabled는 보이지만 고를 수 없는 줄(이유는 note에). */
export type PickItem = { value: string; name: string; note?: string; group?: string; icon?: LucideIcon; disabled?: boolean }

const menuWidth = 280

function placeOf(anchor: HTMLElement, height: number) {
  const rect = anchor.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom - 22
  const above = rect.top - 22
  const up = below < height && above > below
  return {
    '--pick-top': up ? 'auto' : Math.round(rect.bottom + 6) + 'px',
    '--pick-bottom': up ? Math.round(window.innerHeight - rect.top + 6) + 'px' : 'auto',
    '--pick-room': Math.round(up ? above : below) + 'px',
    '--pick-left': Math.round(Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 16))) + 'px',
  } as CSSProperties
}

/**
 * 고르는 창의 틀. PC는 누른 버튼 아래(자리가 좁으면 위) 카드, 휴대폰은 아래에서 올라오는 창이다.
 * 바깥을 누르거나 Esc로 닫고 화살표로 옮긴다. 업무 창·회의록 양식의 스타일이 섞이지 않게 앱 바탕(.sw-system)에 그린다.
 * back: 휴대폰에서 뒤로 가기로 이 창만 닫는다(업무 창처럼 뒤로 가면 닫히는 화면 위에 뜰 때).
 * height: 버튼 아래에 이만큼 자리가 없으면 위로 연다.
 */
export function PickSheet({ name, anchor, close, back = false, height = 320, children }: {
  name: string; anchor: HTMLElement; close: () => void; back?: boolean; height?: number; children: ReactNode
}) {
  const [place] = useState(() => placeOf(anchor, height))
  // 고르는 동안 누른 버튼이 사라져도(멤버를 처음 고를 때) 창은 같은 자리에 남아야 한다.
  const [host] = useState(() => anchor.closest('.sw-system') ?? document.body)
  const sheet = useRef<HTMLDialogElement>(null)
  useBackClose(back, close)
  // 화면에서 빠지기 전에 닫아야 키보드 위치가 누른 버튼으로 돌아온다(layout effect).
  useLayoutEffect(() => {
    const dialog = sheet.current!
    dialog.showModal()
    const first = dialog.querySelector<HTMLElement>(':is([aria-selected="true"], [data-pick-first])') ?? dialog.querySelector<HTMLElement>('.sw-pick-list button')
    first?.focus({ preventScroll: true })
    first?.scrollIntoView({ block: 'nearest' })
    return () => dialog.close()
  }, [])
  // 휴대폰 자판이 올라오며 높이만 바뀔 때는 닫지 않는다.
  useLayoutEffect(() => {
    const width = window.innerWidth
    const resized = () => { if (window.innerWidth !== width) close() }
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [close])
  const move = (event: KeyboardEvent<HTMLElement>) => {
    // Esc가 아래에 있는 업무 창까지 닫지 않게 한다.
    event.stopPropagation()
    const typing = event.target instanceof HTMLInputElement
    const step = { ArrowDown: 1, ArrowUp: -1, ...(!typing && { Home: -Infinity, End: Infinity }) }[event.key]
    if (!step || event.defaultPrevented) return
    event.preventDefault()
    const options = [...event.currentTarget.querySelectorAll<HTMLElement>('.sw-pick-list button:not(:disabled)')]
    const next = options.indexOf(document.activeElement as HTMLElement) + step
    options[Math.max(0, Math.min(options.length - 1, next))]?.focus()
  }
  return createPortal(<dialog ref={sheet} className="sw-pick-menu" style={place} aria-label={name} onKeyDown={move}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
    onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}>
    <div className="sw-pick-box">
      <header><strong>{name}</strong><button type="button" aria-label="닫기" onClick={close}><X size={20} /></button></header>
      {children}
    </div>
  </dialog>, host)
}

/** 하나를 고르는 목록(2026-12-23): 브라우저 기본 목록 대신 쓰는 앱 모양 메뉴. plain이면 앞의 동그란 아이콘 없이 글자만 보인다. */
export default function PickMenu({ name, items, current, label, onPick, className = '', back, plain }: {
  name: string; items: PickItem[]; current: string; label?: string; onPick: (value: string) => void; className?: string; back?: boolean; plain?: boolean
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)
  const pick = (value: string) => { close(); if (value !== current) onPick(value) }
  const groups = [...new Set(items.map(item => item.group ?? ''))]
  return <>
    <button type="button" className={'sw-pick ' + className} aria-haspopup="listbox" aria-expanded={!!anchor} onClick={event => setAnchor(event.currentTarget)}>
      <span className="sr-only">{name}: </span><span className="sw-pick-label">{label ?? items.find(item => item.value === current)?.name}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {anchor && <PickSheet name={name} anchor={anchor} close={close} back={back}>
      <div className="sw-pick-list" role="listbox" aria-label={name}>
        {groups.map(group => <div key={group} role="group" aria-label={group || undefined}>
          {group && <p aria-hidden="true">{group}</p>}
          {items.filter(item => (item.group ?? '') === group).map(({ value, name: text, note, icon: Icon, disabled }) =>
            <button key={value} type="button" role="option" aria-selected={value === current} disabled={disabled} onClick={() => pick(value)}>
              {!plain && <i aria-hidden="true">{Icon ? <Icon size={17} /> : text[0]}</i>}
              <span>{text}{note && <small>{note}</small>}</span>
              {value === current && <Check size={18} aria-hidden="true" />}
            </button>)}
        </div>)}
      </div>
    </PickSheet>}
  </>
}
