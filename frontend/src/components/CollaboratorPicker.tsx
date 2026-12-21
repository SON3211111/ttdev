import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus, Search, UserPlus, X } from 'lucide-react'
import { teamGet } from '../api/team'
import type { Person } from './smartwork-data'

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
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  // 팀 목록은 트리처럼 접어 두고(2026-12-21 사용자 요청) 누른 팀만 펼친다. 검색 중에는 맞는 팀을 모두 펼친다.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggleTeam = (team: string) => setExpanded(current => { const next = new Set(current); if (next.has(team)) next.delete(team); else next.add(team); return next })
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || people) return
    let alive = true
    loadPeople().then(list => { if (alive) setPeople(list) }).catch(() => { if (alive) setError('사람 목록을 읽지 못했어요.') })
    return () => { alive = false }
  }, [open, people])
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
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

  const panel = open && <div className="sw-collab-panel" role="dialog" aria-label={`${text.label} 고르기`}>
      <span className="sw-input-icon"><Search size={15} aria-hidden="true" />
        <input autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="이름이나 팀으로 찾기" aria-label="이름이나 팀으로 찾기" /></span>
      {error && <p role="alert" className="sw-error">{error}</p>}
      {!people && !error && <p role="status" className="sw-hint">불러오는 중…</p>}
      {people && !groups.length && <p className="sw-hint">맞는 사람이 없어요.</p>}
      <div className="sw-collab-list">{groups.map(([team, members]) => {
        const shown = !!search.trim() || expanded.has(team)
        const count = members.filter(person => picked.has(person.id)).length
        return <section key={team} className="sw-collab-team">
          <button type="button" className="sw-collab-team-head" aria-expanded={shown} onClick={() => toggleTeam(team)}>
            <ChevronRight size={14} aria-hidden="true" /><span>{team}</span>
            {count > 0 && <b>{count}명 선택</b>}<small>{members.length}</small>
          </button>
          {shown && <div className="sw-collab-team-body">{members.map(person => <label key={person.id} className="sw-collab-option">
            <input type="checkbox" checked={picked.has(person.id)} onChange={() => toggle(person)} />
            <span>{short(person.name)}</span>{person.title && <small>{person.title}</small>}
          </label>)}</div>}
        </section>
      })}</div>
    </div>

  if (compact) return <div className="sw-collab is-compact" ref={box}>
    <ul className="sw-collab-chips">
      {value.map(person => <li key={person.id}>
        <b>{short(person.name)}</b>{person.teamName && person.teamName !== homeTeam && <small>{person.teamName}</small>}
        <button type="button" aria-label={`${short(person.name)} 빼기`} title="빼기" onClick={() => toggle(person)}><X size={12} aria-hidden="true" /></button>
      </li>)}
      <li className="sw-collab-add-item"><button type="button" className="sw-collab-add" aria-expanded={open} onClick={() => setOpen(state => !state)}>
        {open ? '닫기' : <><Plus size={13} aria-hidden="true" />{value.length ? '추가' : text.add}</>}</button></li>
    </ul>
    {panel}
  </div>

  // 멤버 칸(2026-12-21 디자인): 머리 줄(멤버 N명 · 추가) + 고른 사람 목록(머리글자·이름·팀·빼기) + 비었을 때 점선 안내.
  return <div className="sw-collab" ref={box}>
    <div className="sw-collab-head">
      <span className="sw-field-label">{text.label}{value.length > 0 && <b>{value.length}명</b>}</span>
      {(open || value.length > 0) && <button type="button" className="sw-collab-add" aria-expanded={open} onClick={() => setOpen(state => !state)}>
        {open ? <>닫기</> : <><Plus size={14} aria-hidden="true" />{text.add}</>}</button>}
    </div>
    {value.length > 0 ? <ul className="sw-collab-people">{value.map(person => <li key={person.id}>
      <span className="sw-collab-avatar" aria-hidden="true">{short(person.name).slice(0, 1)}</span>
      <span className="sw-collab-who"><b>{short(person.name)}</b><small>{person.teamName ?? '소속 없음'}</small></span>
      <button type="button" aria-label={`${short(person.name)} 빼기`} title="빼기" onClick={() => toggle(person)}><X size={14} aria-hidden="true" /></button>
    </li>)}</ul>
      : !open && <button type="button" className="sw-collab-empty-add" onClick={() => setOpen(true)}>
        <UserPlus size={18} aria-hidden="true" /><span><b>{text.emptyTitle}</b><small>{text.emptyHint}</small></span></button>}
    {panel}
  </div>
}
