import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { PickSheet } from './PickMenu'

/** 업무구분의 묶음 고르기(2026-12-30 사용자 요청): 있는 묶음을 모두 보여 주고, 맨 아래에서 새 묶음 이름을 넣는다. */
export default function GroupPick({ name, value, groups, onPick }: {
  name: string; value: string; groups: string[]; onPick: (group: string) => void
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [typed, setTyped] = useState('')
  const close = () => setAnchor(null)
  const pick = (group: string) => { close(); onPick(group) }
  const fresh = typed.trim()
  // 방금 적은 새 묶음도 목록에 보여야 무엇을 골랐는지 알 수 있다.
  const items = groups.includes(value) ? groups : [...groups, value]
  return <>
    <button type="button" className="sw-pick sw-field-pick" aria-haspopup="dialog" aria-expanded={!!anchor}
      onClick={event => { setTyped(''); setAnchor(event.currentTarget) }}>
      <span className="sr-only">{name}: </span><span className="sw-pick-label">{value}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {anchor && <PickSheet name="묶음 고르기" anchor={anchor} close={close}>
      <div className="sw-pick-list" role="listbox" aria-label={name}>{items.map(group =>
        <button key={group} type="button" role="option" aria-selected={group === value} onClick={() => pick(group)}>
          <span>{group}</span>{group === value && <Check size={18} aria-hidden="true" />}</button>)}</div>
      <div className="sw-color-code sw-group-new">
        <label><span className="sr-only">새 묶음 이름</span><input value={typed} maxLength={20} autoComplete="off" placeholder="새 묶음 이름"
          onChange={event => setTyped(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (fresh) pick(fresh) } }} /></label>
        <button type="button" disabled={!fresh} onClick={() => pick(fresh)}>적용</button></div>
    </PickSheet>}
  </>
}
