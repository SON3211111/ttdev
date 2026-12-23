import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Check, ChevronDown, X, type LucideIcon } from 'lucide-react'

/** 목록 한 줄. icon이 없으면 이름 첫 글자를 동그라미로 보인다. */
export type PickItem = { value: string; name: string; note?: string; group?: string; icon?: LucideIcon }

const menuWidth = 280

/**
 * 고르는 목록(2026-12-23): 브라우저 기본 목록 대신 쓰는 앱 모양 메뉴.
 * PC는 버튼 바로 아래 카드, 휴대폰은 아래에서 올라오는 창. 바깥을 누르거나 Esc로 닫고 화살표로 옮긴다.
 */
export default function PickMenu({ name, items, current, label, onPick, className = '' }: {
  name: string; items: PickItem[]; current: string; label?: string; onPick: (value: string) => void; className?: string
}) {
  const [place, setPlace] = useState<CSSProperties>()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDialogElement>(null)
  const opened = !!place
  // 창을 먼저 닫아야 키보드 위치가 누른 버튼으로 돌아온다.
  const close = () => { menu.current?.close(); setPlace(undefined) }
  useEffect(() => {
    const dialog = menu.current
    if (!opened || !dialog) return
    dialog.showModal()
    const first = dialog.querySelector<HTMLElement>('[aria-selected="true"]') ?? dialog.querySelector<HTMLElement>('[role="option"]')
    first?.focus({ preventScroll: true })
    first?.scrollIntoView({ block: 'nearest' })
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('resize', close); dialog.close() }
  }, [opened])
  const show = () => {
    const rect = button.current!.getBoundingClientRect()
    const top = Math.round(rect.bottom + 6)
    setPlace({ '--pick-top': top + 'px', '--pick-left': Math.round(Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 16))) + 'px' } as CSSProperties)
  }
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key]
    if (!step) return
    event.preventDefault()
    const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
    const next = options.indexOf(document.activeElement as HTMLElement) + step
    options[Math.max(0, Math.min(options.length - 1, next))]?.focus()
  }
  const pick = (value: string) => { close(); if (value !== current) onPick(value) }
  const groups = [...new Set(items.map(item => item.group ?? ''))]
  return <>
    <button type="button" ref={button} className={'sw-pick ' + className} aria-haspopup="listbox" aria-expanded={opened} onClick={show}>
      <span className="sr-only">{name}: </span><span className="sw-pick-label">{label ?? items.find(item => item.value === current)?.name}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {place && <dialog ref={menu} className="sw-pick-menu" style={place} aria-label={name} onCancel={event => { event.preventDefault(); close() }}
      onClick={event => { if (event.target === event.currentTarget) close() }}>
      <div className="sw-pick-box">
        <header><strong>{name}</strong><button type="button" aria-label="닫기" onClick={close}><X size={20} /></button></header>
        <div className="sw-pick-list" role="listbox" aria-label={name} onKeyDown={move}>
          {groups.map(group => <div key={group} role="group" aria-label={group || undefined}>
            {group && <p aria-hidden="true">{group}</p>}
            {items.filter(item => (item.group ?? '') === group).map(({ value, name: text, note, icon: Icon }) =>
              <button key={value} type="button" role="option" aria-selected={value === current} onClick={() => pick(value)}>
                <i aria-hidden="true">{Icon ? <Icon size={17} /> : text[0]}</i>
                <span>{text}{note && <small>{note}</small>}</span>
                {value === current && <Check size={18} aria-hidden="true" />}
              </button>)}
          </div>)}
        </div>
      </div>
    </dialog>}
  </>
}
