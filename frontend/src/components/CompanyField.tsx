import { useId, useState, type KeyboardEvent } from 'react'
import { Search } from 'lucide-react'
import { companyKey, useCompanies } from '../api/companies'

const LIMIT = 8

/** 업무 등록 창의 업체 칸(2026-12-29): 치는 대로 등록된 업체를 보여 준다. 없는 이름은 저장할 때 서버가 새 업체로 등록한다(개인 업무는 등록하지 않음). */
export default function CompanyField({ label, initial = '', register }: { label: string; initial?: string; register: boolean }) {
  const { list } = useCompanies()
  const [value, setValue] = useState(initial)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const id = useId()
  const key = companyKey(value)
  const found = key ? (list ?? []).filter(item => companyKey(item.name).includes(key))
    .sort((a, b) => Number(!companyKey(a.name).startsWith(key)) - Number(!companyKey(b.name).startsWith(key)) || a.name.localeCompare(b.name, 'ko')).slice(0, LIMIT) : []
  const known = !!key && !!list?.some(item => companyKey(item.name) === key)
  const shown = open && found.length > 0 && !(found.length === 1 && found[0].name === value.trim())
  const pick = (name: string) => { setValue(name); setOpen(false); setActive(-1) }
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!shown || event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(current => (current + (event.key === 'ArrowDown' ? 1 : current < 0 ? 0 : -1) + found.length) % found.length)
    } else if (event.key === 'Enter' && found[active]) {
      event.preventDefault()
      pick(found[active].name)
    } else if (event.key === 'Escape') {
      // 업무 창까지 닫지 않고 목록만 닫는다.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }
  return <div className="sw-company-field">
    <label>{label}<span className="sw-input-icon"><Search size={16} aria-hidden="true" /><input name="company" placeholder="업체명을 입력하세요…" value={value} maxLength={160} autoComplete="off"
      role="combobox" aria-expanded={shown} aria-controls={id} aria-autocomplete="list" aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
      onChange={event => { setValue(event.target.value); setOpen(true); setActive(-1) }} onKeyDown={keys} onBlur={() => setOpen(false)} /></span></label>
    {shown && <ul id={id} role="listbox" aria-label="등록된 업체">{found.map((item, index) =>
      // 누르는 동안 입력 칸이 포커스를 잃어 목록이 먼저 닫히지 않게 막는다.
      <li key={item.id} id={`${id}-${index}`} role="option" aria-selected={index === active} onPointerDown={event => event.preventDefault()} onClick={() => pick(item.name)}>
        <span>{item.name}</span>{item.address && <small>{item.address}</small>}</li>)}</ul>}
    {register && list && key && !known && !shown && <p className="sw-hint">새 업체예요. 저장하면 업체 관리에 등록됩니다.</p>}
  </div>
}
