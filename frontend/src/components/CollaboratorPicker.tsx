import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Plus, Search, UserPlus, X } from 'lucide-react'
import { teamGet } from '../api/team'
import { PickSheet } from './PickMenu'
import type { Person } from './smartwork-data'
import { usePhone } from './use-phone'

// 협업자 고르기(2026-12-21 사용자 결정): 사람 단위, 같은 팀 동료도 넣을 수 있다. 회사 사람 목록은 한 번만 읽어 둔다.
let peopleRequest: Promise<Person[]> | undefined
const loadPeople = () => peopleRequest ??= teamGet<Person[]>('people').catch(error => { peopleRequest = undefined; throw error })
const short = (name: string) => name.replace(/\s*\(.*\)$/u, '')

export function CollaboratorChips({ people }: { people: Person[] }) {
  if (!people.length) return <span className="sw-collab-empty">없음</span>
  return <ul className="sw-collab-chips">{people.map(person => <li key={person.id}>
    <b>{short(person.name)}</b>{person.teamName && <small>{person.teamName}</small>}
  </li>)}</ul>
}

// 문구는 바꿔 쓸 수 있다(회의 보고서 참석자, 2026-12-21). 기본은 업무 멤버.
const memberText = { label: '멤버', add: '멤버 추가', emptyTitle: '함께 일할 사람을 추가하세요', emptyHint: '다른 팀 사람도 넣을 수 있어요' }
// compact: 이름 칩 한 줄 + '추가' 칩(회의 보고서 참석자). homeTeam과 다른 팀 사람만 칩에 팀 이름을 붙인다.
export default function CollaboratorPicker({ value, onChange, exclude, text = memberText, compact = false, homeTeam }: {
  value: Person[]; onChange: (people: Person[]) => void; exclude?: number; text?: typeof memberText; compact?: boolean; homeTeam?: string
}) {
  const [people, setPeople] = useState<Person[]>()
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const open = !!anchor
  const box = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setAnchor(null); setSearch('')
    // 누른 버튼이 사라졌으면(첫 멤버를 고른 뒤) 키보드 위치를 '추가' 버튼으로 옮긴다.
    requestAnimationFrame(() => { if (anchor && !anchor.isConnected) box.current?.querySelector<HTMLElement>('.sw-collab-add')?.focus() })
  }, [anchor])
  const phone = usePhone()
  // 팀 목록은 트리처럼 접어 두고(2026-12-21 사용자 요청) 누른 팀만 펼친다. 검색 중에는 맞는 팀을 모두 펼친다.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggleTeam = (team: string) => setExpanded(current => { const next = new Set(current); if (next.has(team)) next.delete(team); else next.add(team); return next })
  useEffect(() => {
    if (!open || people) return
    let alive = true
    loadPeople().then(list => { if (alive) setPeople(list) }).catch(() => { if (alive) setError('사람 목록을 읽지 못했어요.') })
    return () => { alive = false }
  }, [open, people])
  const picked = new Set(value.map(person => person.id))
  const groups = useMemo(() => {
    const word = search.trim()
    const list = (people ?? []).filter(person => person.id !== exclude && (!word || person.name.includes(word) || (person.teamName ?? '').includes(word)))
    const map = new Map<string, Person[]>()
    for (const person of list) {
      const key = person.teamName ?? '소속 없음'
      map.set(key, [...map.get(key) ?? [], person])
    }
    return [...map.entries()]
  }, [people, search, exclude])
  const toggle = (person: Person) => onChange(picked.has(person.id) ? value.filter(item => item.id !== person.id) : [...value, person])

  // 캘린더의 팀 고르기와 같은 창(2026-12-28 사용자 요청). 팀 줄을 누르면 그 팀 사람이 펼쳐지고, 여러 명을 이어서 고른다.
  const panel = anchor && <PickSheet name={text.add} anchor={anchor} close={close} back>
    <label className="sw-pick-search"><Search size={16} aria-hidden="true" />
      <input data-pick-first={phone ? undefined : ''} value={search} onChange={event => setSearch(event.target.value)} placeholder="이름이나 팀으로 찾기" aria-label="이름이나 팀으로 찾기" /></label>
    {error && <p role="alert" className="sw-error">{error}</p>}
    {!people && !error && <p role="status" className="sw-pick-note">불러오는 중…</p>}
    {people && !groups.length && <p role="status" className="sw-pick-note">맞는 사람이 없어요.</p>}
    <div className="sw-pick-list">{groups.map(([team, members]) => {
      const shown = !!search.trim() || expanded.has(team)
      const count = members.filter(person => picked.has(person.id)).length
      return <div key={team} role="group" aria-label={team}>
        <button type="button" aria-expanded={shown} onClick={() => toggleTeam(team)}>
          <i aria-hidden="true">{team[0]}</i>
          <span>{team}<small>{count > 0 ? `${count}명 선택` : `${members.length}명`}</small></span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        {shown && <div className="sw-pick-people">{members.map(person => <button key={person.id} type="button" role="checkbox" aria-checked={picked.has(person.id)} onClick={() => toggle(person)}>
          <i aria-hidden="true">{short(person.name)[0]}</i>
          <span>{short(person.name)}{person.title && <small>{person.title}</small>}</span>
          {picked.has(person.id) && <Check size={18} aria-hidden="true" />}
        </button>)}</div>}
      </div>
    })}</div>
  </PickSheet>

  if (compact) return <div className="sw-collab is-compact" ref={box}>
    <ul className="sw-collab-chips">
      {value.map(person => <li key={person.id}>
        <b>{short(person.name)}</b>{person.teamName && person.teamName !== homeTeam && <small>{person.teamName}</small>}
        <button type="button" aria-label={`${short(person.name)} 빼기`} title="빼기" onClick={() => toggle(person)}><X size={12} aria-hidden="true" /></button>
      </li>)}
      <li className="sw-collab-add-item"><button type="button" className="sw-collab-add" aria-haspopup="dialog" aria-expanded={open} onClick={event => setAnchor(event.currentTarget)}>
        <Plus size={13} aria-hidden="true" />{value.length ? '추가' : text.add}</button></li>
    </ul>
    {panel}
  </div>

  // 멤버 칸(2026-12-21 디자인): 머리 줄(멤버 N명 · 추가) + 고른 사람 목록(머리글자·이름·팀·빼기) + 비었을 때 점선 안내.
  return <div className="sw-collab" ref={box}>
    <div className="sw-collab-head">
      <span className="sw-field-label">{text.label}{value.length > 0 && <b>{value.length}명</b>}</span>
      {value.length > 0 && <button type="button" className="sw-collab-add" aria-haspopup="dialog" aria-expanded={open} onClick={event => setAnchor(event.currentTarget)}>
        <Plus size={14} aria-hidden="true" />{text.add}</button>}
    </div>
    {value.length > 0 ? <ul className="sw-collab-people">{value.map(person => <li key={person.id}>
      <span className="sw-collab-avatar" aria-hidden="true">{short(person.name).slice(0, 1)}</span>
      <span className="sw-collab-who"><b>{short(person.name)}</b><small>{person.teamName ?? '소속 없음'}</small></span>
      <button type="button" aria-label={`${short(person.name)} 빼기`} title="빼기" onClick={() => toggle(person)}><X size={14} aria-hidden="true" /></button>
    </li>)}</ul>
      : <button type="button" className="sw-collab-empty-add" aria-haspopup="dialog" aria-expanded={open} onClick={event => setAnchor(event.currentTarget)}>
        <UserPlus size={18} aria-hidden="true" /><span><b>{text.emptyTitle}</b><small>{text.emptyHint}</small></span></button>}
    {panel}
  </div>
}
