// 회의·보고서 화면(TeamMeetings·TeamReports)이 함께 쓰는 조각: 날짜 이동, 제출 단계, 작성 칸, 읽기 칸.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react'
import { shiftDay } from './report-dates'

// 앞뒤 화살표와 날짜 칸. 날짜 칸을 직접 바꿀 수도 있습니다(input은 화면에 보이되 글자로 날짜를 함께 보여 줌).
export function DateStepper({ label, value, step, unit, disabled, onChange, current, children }: {
  label: string; value: string; step: number; unit: string; disabled?: boolean; onChange: (value: string) => void
  current: string; children?: ReactNode
}) {
  return <div className="sw-rp-stepper">
    <button type="button" className="sw-icon-button" disabled={disabled} aria-label={`이전 ${unit}`} onClick={() => onChange(shiftDay(value, -step))}><ChevronLeft size={18} /></button>
    <label className="sw-rp-date">
      <span className="sr-only">{label}</span>
      <strong>{children}</strong>
      <input type="date" disabled={disabled} value={value} onClick={event => { try { event.currentTarget.showPicker() } catch { /* 지원하지 않으면 기본 동작 */ } }}
        onChange={event => event.target.value && onChange(event.target.value)} />
    </label>
    <button type="button" className="sw-icon-button" disabled={disabled} aria-label={`다음 ${unit}`} onClick={() => onChange(shiftDay(value, step))}><ChevronRight size={18} /></button>
    {value !== current && <button type="button" className="sw-secondary sw-rp-today" disabled={disabled} onClick={() => onChange(current)}>{step === 1 ? '오늘' : '이번 주'}</button>}
  </div>
}

// 진행 단계(예: 작성 → 제출). done은 끝난 단계 수입니다.
export function Steps({ steps, done }: { steps: string[]; done: number }) {
  return <ol className="sw-rp-steps" aria-label="진행 단계">
    {steps.map((step, index) => <li key={step} className={index < done ? 'is-done' : index === done ? 'is-current' : ''} aria-current={index === done ? 'step' : undefined}>
      <span>{index < done ? <Check size={13} /> : index + 1}</span>{step}
    </li>)}
  </ol>
}

export function FieldCard({ icon, title, hint, name, defaultValue }: {
  icon: ReactNode; title: string; hint: string; name: string; defaultValue: string
}) {
  return <label className="sw-rp-field">
    <span className="sw-rp-field-head">{icon}<b>{title}</b></span>
    <textarea name={name} rows={4} maxLength={4000} defaultValue={defaultValue} placeholder={hint} />
  </label>
}

export function ReadField({ icon, title, value }: { icon: ReactNode; title: string; value: string }) {
  return <section className="sw-rp-field is-read">
    <h3 className="sw-rp-field-head">{icon}<b>{title}</b></h3>
    {value ? <p>{value}</p> : <p className="sw-rp-empty-text">작성된 내용이 없습니다.</p>}
  </section>
}
export function EditConflictNotice({ busy, onReload }: { busy: boolean; onReload: () => void }) {
  return <div>
    <p role="alert" className="ttech-error">다른 사람이 먼저 저장했거나 편집 화면이 오래됐어요. 지금 입력한 내용은 화면에 남아 있어요.</p>
    <button type="button" className="sw-secondary" disabled={busy} onClick={() => {
      if (window.confirm('최신 내용을 불러오면 지금 입력한 내용이 사라집니다. 불러올까요?')) onReload()
    }}>최신 내용 불러오기</button>
  </div>
}

// 보고서 상세의 날짜(2026-12-21 사용자 요청: 버튼이 너무 많음): 화살표·오늘 버튼 없이 날짜 글자 하나. 누르면 달력이 열린다.
export function DatePick({ label, value, disabled, onChange, children }: {
  label: string; value: string; disabled?: boolean; onChange: (value: string) => void; children: ReactNode
}) {
  return <label className="sw-rp-date sw-rp-date-pick" title="날짜 바꾸기">
    <span className="sr-only">{label}</span>
    <strong>{children}</strong>
    <input type="date" disabled={disabled} value={value} onClick={event => { try { event.currentTarget.showPicker() } catch { /* 지원하지 않으면 기본 동작 */ } }}
      onChange={event => event.target.value && onChange(event.target.value)} />
  </label>
}

// 자주 안 쓰는 동작(링크 복사·인쇄)을 묶는 '⋯' 메뉴.
export function MoreMenu({ items }: { items: { label: string; icon: ReactNode; run: () => void }[] }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape) }
  }, [open])
  return <div className="sw-rp-more" ref={box}>
    <button type="button" className="sw-rp-icon" aria-label="더 보기" title="더 보기" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(state => !state)}><MoreHorizontal size={18} /></button>
    {open && <div className="sw-rp-more-menu" role="menu">
      {items.map(item => <button key={item.label} type="button" role="menuitem" onClick={() => { item.run(); setOpen(false) }}>{item.icon}{item.label}</button>)}
    </div>}
  </div>
}
