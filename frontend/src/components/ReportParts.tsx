// 회의·보고서 화면(TeamMeetings·TeamReports)이 함께 쓰는 조각: 날짜 이동, 제출 단계, 작성 칸, 읽기 칸.
import { askConfirm } from './ask-confirm'
import { useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, Link2, Printer } from 'lucide-react'
import { DateButton } from './DateField'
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

export function FieldCard({ icon, title, hint, name, defaultValue, maxLength = 4000 }: {
  icon: ReactNode; title: string; hint: string; name: string; defaultValue: string; maxLength?: number
}) {
  return <label className="sw-rp-field">
    <span className="sw-rp-field-head">{icon}<b>{title}</b></span>
    <textarea name={name} rows={4} maxLength={maxLength} defaultValue={defaultValue} placeholder={hint} />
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
      void askConfirm({ title: '최신 내용을 불러올까요?', text: '지금 입력한 내용은 사라져요.', action: '불러오기' }).then(yes => { if (yes) onReload() })
    }}>최신 내용 불러오기</button>
  </div>
}

// 보고서 상세의 날짜(2026-12-21 사용자 요청: 버튼이 너무 많음): 화살표·오늘 버튼 없이 날짜 글자 하나. 누르면 달력이 열린다.
// week: 값이 월요일이고, 달력에 그 주 전체를 칠한다.
export function DatePick({ label, value, week, disabled, onChange, children }: {
  label: string; week?: boolean; value: string; disabled?: boolean; onChange: (value: string) => void; children: ReactNode
}) {
  return <DateButton label={label} value={value} disabled={disabled} className="sw-rp-date sw-rp-date-pick" to={week ? shiftDay(value, 6) : value} onPick={onChange}><strong>{children}</strong></DateButton>
}

// 읽는 화면의 링크 복사·인쇄(2026-12-23 사용자 요청): 업무 상세처럼 오른쪽 위에 아이콘으로 바로 보인다. route는 # 뒤 주소.
export function ShareIcons({ route }: { route: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="sw-head-actions">
    <button className="sw-head-icon" type="button" aria-label={copied ? '링크 복사됨' : '링크 복사'} title={copied ? '링크를 복사했어요' : '링크 복사'}
      onClick={() => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#${route}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })}>
      {copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={17} aria-hidden="true" />}</button>
    <button className="sw-head-icon" type="button" aria-label="인쇄" title="인쇄" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /></button>
  </div>
}
