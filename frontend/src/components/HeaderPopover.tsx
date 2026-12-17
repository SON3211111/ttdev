import { useEffect, useRef, useState, type ReactNode } from 'react'

// 업무 상세 머리의 아이콘 버튼 + 그 아래로 열리는 작은 창(2026-12-17). 첨부 파일·연계 회의를 링크 복사·인쇄처럼 머리에서 다룬다.
// 안의 내용은 닫혀 있어도 그려 두어(숨김) 개수를 미리 읽는다. 바깥을 누르거나 Esc로 닫는다.
export default function HeaderPopover({ icon, label, count, children }: { icon: ReactNode; label: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current?.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  return <div className="sw-head-pop" ref={box}>
    <button ref={button} className={'sw-head-icon' + (open ? ' is-open' : '')} type="button" aria-expanded={open} aria-haspopup="dialog"
      aria-label={label + (count ? ` ${count}개` : '')} title={label} onClick={() => setOpen(value => !value)}>
      {icon}{!!count && <span className="sw-head-badge" aria-hidden="true">{count}</span>}
    </button>
    <div className="sw-head-panel" role="dialog" aria-label={label} hidden={!open}>{children}</div>
  </div>
}
