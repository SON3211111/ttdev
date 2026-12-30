import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, CheckSquare, Plus, Search, X, Clock3, FileText, Heading, MapPin, NotebookPen, UserRound, Users, Trash2 } from 'lucide-react'
import { canViewAll, teamGet, teamWrite, withTeam, type TeamMember, type TeamUser } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import { leaveSafely, type Leave } from '../navigation'
import { useLeaveGuard } from '../components/use-leave-guard'
import ConfirmPopup from '../components/ConfirmPopup'
import TimeField from '../components/TimeField'
import { DatePick, EditConflictNotice, ShareIcons } from '../components/ReportParts'
import { ApiRequestError } from '../api/request'
import { koreanDay, shiftDay } from '../components/report-dates'
import ReportWorkLink, { type ReportPlace } from '../components/ReportWorkLink'
import CollaboratorPicker from '../components/CollaboratorPicker'
import type { Person } from '../components/smartwork-data'

type FollowupWork = { id: number; title: string; company: string | null; assigneeName: string; dueDate: string; status: 'WAITING' | 'IN_PROGRESS' | 'DONE'; overdue?: boolean }
type Meeting = { author: string; authorId: number; title: string; summary: string; agenda: string; decisions: string; followups: string; workIds: number[];
  version: string
  approvalStatus: 'DRAFT' | 'PENDING' | 'APPROVED'; approvedBy: string | null; approvedAt: string | null
  time: string | null; place: string; attendeeIds: number[]; attendees: Person[]
  followupWork: FollowupWork[]; followupProgress: { total: number; done: number } }
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type LinkedWork = { id: number; title: string; company: string | null; assigneeName: string; dueDate: string; status: 'WAITING' | 'IN_PROGRESS' | 'DONE' }
type Kind = 'daily' | 'weekly'
// 회의 제목·작성자는 위 속성 목록에, 본문은 내용(summary, 무엇을 다루는 회의인지)과 회의록(나눈 이야기·정한 것) 두 칸(2026-12-30 사용자 요청).
// 회의록 저장 칸은 예전 그대로 셋(agenda·decisions·followups)이라, 예전 회의록은 세 칸을 이어 붙여 보여 주고 저장하면 agenda 한 칸에 모인다.
const contentOf = (meeting: Meeting | null) => meeting ? [meeting.agenda, meeting.decisions, meeting.followups].filter(Boolean).join('\n\n') : ''

function period(kind: Kind) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  if (kind === 'daily') return today
  const monday = new Date(today)
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

// 참석자: 업무 멤버처럼 팀별로 접힌 목록에서 체크(2026-12-21 사용자 요청). 다른 팀 사람도 고를 수 있고,
// 고른 사람은 숨은 칸(attendee)으로 회의록 양식에 함께 저장된다. 새 회의록은 우리 팀원 모두가 기본으로 들어 있다.
const attendeeText = { label: '참석자', add: '참석자 추가', emptyTitle: '회의에 참석한 사람을 추가하세요', emptyHint: '다른 팀 사람도 넣을 수 있어요' }
function Attendees({ formId, initial, onEdit, homeTeam }: { formId: string; initial: Person[]; onEdit: () => void; homeTeam?: string }) {
  const [people, setPeople] = useState(initial)
  return <div className="sw-rp-attend">
    <CollaboratorPicker compact homeTeam={homeTeam} value={people} text={attendeeText} onChange={next => { setPeople(next); onEdit() }} />
    {people.map(person => <input key={person.id} type="hidden" form={formId} name="attendee" value={person.id} />)}
  </div>
}

function MeetingTime({ formId, initial, onEdit }: { formId: string; initial: string; onEdit: () => void }) {
  const [time, setTime] = useState(initial)
  return <TimeField label="회의 시간" name="time" form={formId} className="sw-rp-time" value={time} onPick={next => { setTime(next); onEdit() }} />
}

// 회의에서 다룬 업무(2026-12-21): 고른 업무는 칩, '업무 선택'을 누르면 그 기간 캘린더의 팀 업무 목록이 뜬다.
// 고른 것은 숨은 칸(work)으로 회의록 양식에 함께 저장된다.
function WorkPicker({ formId, work, initial, place, onEdit, emptyText }: { place: ReportPlace; formId: string; work: LinkedWork[]; initial: number[]; onEdit: () => void; emptyText: string }) {
  const [ids, setIds] = useState(initial)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  // 팀 업무 전부가 나오므로(2026-12-21) 검색 칸을 두고, 미완료는 마감 빠른 순, 완료는 최근 마감부터 그 아래에.
  const word = search.trim()
  const shown = work.filter(item => !word || [item.title, item.company ?? '', item.assigneeName].some(value => value.includes(word)))
    .sort((left, right) => (left.status === 'DONE' ? 1 : 0) - (right.status === 'DONE' ? 1 : 0)
      || (left.status === 'DONE' ? right.dueDate.localeCompare(left.dueDate) : left.dueDate.localeCompare(right.dueDate)))
  const toggle = (id: number) => { setIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); onEdit() }
  const picked = work.filter(item => ids.includes(item.id))
  return <div className="sw-rp-works" ref={box}>
    <ul className="sw-collab-chips sw-rp-work-chips">
      {picked.map(item => <li key={item.id}><ReportWorkLink id={item.id} place={place}><b>{item.title}</b></ReportWorkLink>
        <button type="button" aria-label={`${item.title} 빼기`} title="빼기" onClick={() => toggle(item.id)}><X size={12} aria-hidden="true" /></button></li>)}
      <li className="sw-collab-add-item"><button type="button" className="sw-collab-add" aria-expanded={open} onClick={() => setOpen(state => !state)}>
        {open ? '닫기' : <><Plus size={13} aria-hidden="true" />{picked.length ? '추가' : '업무 선택'}</>}</button></li>
    </ul>
    {ids.map(id => <input key={id} type="hidden" form={formId} name="work" value={id} />)}
    {open && <div className="sw-collab-panel" role="dialog" aria-label="다룬 업무 고르기">
      <span className="sw-input-icon"><Search size={15} aria-hidden="true" />
        <input autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="업무명·업체·담당자로 찾기" aria-label="업무 찾기" /></span>
      {!work.length ? <p className="sw-hint">{emptyText}</p> : !shown.length ? <p className="sw-hint">맞는 업무가 없어요.</p>
        : <div className="sw-collab-list">{shown.map(item => <label key={item.id} className="sw-collab-option">
          <input type="checkbox" checked={ids.includes(item.id)} onChange={() => toggle(item.id)} />
          <span>{item.title}</span>
          <small>{item.status === 'DONE' && <em className="sw-rp-done-tag">완료</em>}{shortName(item.assigneeName)} · {item.dueDate.slice(5).replace('-', '/')}</small>
        </label>)}</div>}
    </div>}
  </div>
}

// 관리자는 teamId로 고른 팀의 보고서를 읽기 전용(readOnly)으로 봅니다.
export default function TeamMeetings({ user, kind, teamId, readOnly = false, initialDay, onBack }: {
  user: TeamUser; kind: Kind; teamId?: number; readOnly?: boolean; initialDay?: string; /** 지운 뒤 돌아갈 곳 */ onBack?: () => void
}) {
  const [day, setDay] = useState(() => initialDay ?? period(kind))
  const [result, setResult] = useState<{ day: string; value: Meeting | null; work: LinkedWork[] }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [reloadCount, setReloadCount] = useState(0)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [membersReady, setMembersReady] = useState(false)
  const [removing, setRemoving] = useState(false)
  // 저장된 회의록을 고치는 중(2026-12-23). 주간보고처럼 읽기 화면의 '수정'을 눌러야 입력 칸이 된다.
  const [revising, setRevising] = useState(false)
  const editing = useRef(false)
  const [leave, setLeave] = useLeaveGuard(() => editing.current)
  // '저장'을 고르고 떠나는 중: 저장에 성공하면 떠나고, 실패하면 머문다.
  const leaving = useRef<Leave>(undefined)
  const operation = useRef(0)
  const version = useRef<string | null | undefined>(undefined)
  const path = `meetings/${kind}/${day}`
  const ready = result?.day === day
  const meeting = ready ? result.value : null
  const work = ready ? result.work : []
  // 결재 단계는 없습니다(2026-12-11). 처음 쓰는 건 같은 팀 누구나, 저장된 회의록은 작성자만 고칩니다(2026-12-21).
  const canEdit = !readOnly && (!meeting || meeting.authorId === user.id)
  const editable = canEdit && (!meeting || revising)

  useEffect(() => {
    if (!day || pending) return
    return watchTeamChanges(withTeam(`events?view=meeting&kind=${kind}&day=${day}`, teamId), signal => {
      const generation = operation.current
      Promise.all([teamGet<Meeting | null>(withTeam(path, teamId), signal), teamGet<LinkedWork[]>(withTeam(path + '/work', teamId), signal)])
        .then(([value, work]) => {
          if (signal.aborted || generation !== operation.current) return
          const nextVersion = value?.version ?? null
          if (editing.current) {
            if (version.current !== nextVersion) setConflict(true)
            if (value) setResult(current => current?.value && current.day === day ? { ...current, value: {
              ...current.value, followupWork: value.followupWork, followupProgress: value.followupProgress,
            } } : current)
            return
          }
          if (version.current !== nextVersion) {
            version.current = nextVersion
            setReloadCount(count => count + 1)
            setConflict(false)
          }
          setResult({ day, value, work })
        }).catch(error => {
          if (!signal.aborted && generation === operation.current) setError(error.message)
        })
    })
  }, [day, kind, path, teamId, pending])

  // 참석자 고르기·후속 업무 담당자에 쓰는 팀 구성원 목록
  useEffect(() => {
    const controller = new AbortController()
    teamGet<TeamMember[]>(withTeam('members', teamId), controller.signal).then(items => { setMembers(items); setMembersReady(true) })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '팀원 목록을 불러오지 못했습니다.') })
    return () => controller.abort()
  }, [teamId])

  async function save(input: object) {
    if (readOnly) return
    operation.current++
    setPending(true)
    setError('')
    setSaved(false)
    try {
      const value = await teamWrite<Meeting>(withTeam(path, teamId), 'PUT', { ...input, baseVersion: meeting?.version ?? null })
      version.current = value.version
      editing.current = false
      setResult({ day, value, work })
      setRevising(false)
      setConflict(false)
      setSaved(true)
      const next = leaving.current
      leaving.current = undefined
      next?.go()
    } catch (error) {
      leaving.current?.stay()
      leaving.current = undefined
      if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') setConflict(true)
      else setError(error instanceof Error ? error.message : '회의 보고서를 저장하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  // 회의록 삭제(2026-12-23): 작성자만, 확인 팝업 뒤 바로 지우고 목록으로 돌아간다.
  async function remove() {
    setRemoving(false)
    operation.current++
    setPending(true)
    setError('')
    setSaved(false)
    try {
      await teamWrite(withTeam(path, teamId), 'DELETE', { baseVersion: meeting?.version ?? null })
      version.current = null
      editing.current = false
      setRevising(false)
      setConflict(false)
      setResult({ day, value: null, work })
      setReloadCount(count => count + 1)
      onBack?.()
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') setConflict(true)
      else setError(error instanceof Error ? error.message : '회의록을 지우지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  async function reload() {
    operation.current++
    setPending(true)
    setError('')
    try {
      const [value, latestWork] = await Promise.all([
        teamGet<Meeting | null>(withTeam(path, teamId)), teamGet<LinkedWork[]>(withTeam(path + '/work', teamId)),
      ])
      version.current = value?.version ?? null
      editing.current = false
      setResult({ day, value, work: latestWork })
      setReloadCount(count => count + 1)
      setConflict(false)
    } catch (error) {
      setError(error instanceof Error ? error.message : '최신 회의록을 불러오지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  function changeDay(value: string) {
    // 주간회의는 월요일 기준이라, 날짜 칸에서 다른 요일을 골라도 그 주 월요일로 맞춥니다(주간보고와 같음).
    if (kind === 'weekly') value = shiftDay(value, -((new Date(value + 'T00:00:00Z').getUTCDay() + 6) % 7))
    if (day === value) return
    const next = value
    leaveSafely(() => {
      operation.current++
      version.current = undefined
      editing.current = false
      setRevising(false)
      setDay(next)
      setError('')
      setSaved(false)
      setConflict(false)
    })
  }

  // 쓰다가 떠날 때(2026-12-23): 회의록은 초안이 없어 '저장'하면 팀에 바로 보인다. 아니오는 저장하지 않고 떠나고, 바깥 누르기·Esc는 계속 쓰기.
  function answerLeave(answer: 'save' | 'discard' | 'stay') {
    if (!leave) return
    setLeave(undefined)
    if (answer === 'discard') { editing.current = false; leave.go(); return }
    const form = document.getElementById(formId) as HTMLFormElement | null
    if (answer === 'stay' || pending || !form || !form.reportValidity()) return leave.stay()
    leaving.current = leave
    form.requestSubmit()
  }


  const formId = `meeting-form-${kind}`
  // 일일·주간회의 구분은 화면에서 없앴다(2026-12-30). kind는 예전 주간회의를 그대로 열고 고치는 데만 쓴다.
  const title = '회의록'
  const route = `team-reports?kind=${kind}&date=${day}${teamId ? '&team=' + teamId : ''}`
  const place: ReportPlace = { teamId, route, plain: !!teamId && !canViewAll(user) }
  const linkedWork = (meeting?.workIds ?? []).filter(id => work.some(item => item.id === id))

  // 보고서 화면 정리(2026-12-21 사용자 요청): 위는 제목·날짜와 링크 복사·인쇄 아이콘, 아래 한 줄에 단추. 2026-12-23: 업무 상세처럼 휴지통은 왼쪽 아래, 수정(취소·저장)은 오른쪽 아래.
  // 본문은 한 칸: 속성 목록(시간·장소·참석자·다룬 업무) 아래에 회의 내용.
  return <section className="sw-rp sw-rp-meeting sw-rp-detail" aria-labelledby="meeting-title">
    <header className="sw-rp-bar">
      <h2 id="meeting-title" className="is-quiet">{title}</h2>
      <DatePick week={kind === 'weekly'} label={kind === 'daily' ? '회의 날짜' : '주간 기준일 (월요일)'} value={day} disabled={pending} onChange={changeDay}>
        {kind === 'daily' ? koreanDay(day) : `${koreanDay(day, false)} ~ ${koreanDay(shiftDay(day, 6), false).replace(/^\d+년 /, '')}`}
      </DatePick>
      <div className="sw-rp-bar-end">
        {ready && !meeting && <span className="sw-rp-bar-note">아직 작성 전</span>}
        {meeting && !canEdit && !readOnly && <span className="sw-rp-bar-note" title="작성자만 고칠 수 있어요">읽기 전용</span>}
        {meeting && !revising && <ShareIcons route={route} />}
      </div>
    </header>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {conflict && <EditConflictNotice busy={pending} onReload={() => void reload()} />}
    {!ready && day && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {ready && <div className="sw-rp-body" key={`${path}/${reloadCount}`} onChange={event => { if ((event.target as HTMLInputElement).form?.id === formId) editing.current = true }}>
      {/* 속성 목록 모양(2026-12-21 사용자 요청) — 왼쪽 회색 이름표, 오른쪽 값. '다룬 업무'도 여기 한 줄(오른쪽 칸이 비어 보여서). */}
      {editable ? <div className="sw-rp-box sw-rp-top sw-rp-props" role="group" aria-label="제목 · 작성자 · 시간 · 장소 · 참석자 · 다룬 업무">
        <label className="sw-rp-prop is-title"><span className="sw-rp-prop-key"><Heading size={15} aria-hidden="true" />회의 제목</span>
          <input form={formId} name="title" required maxLength={100} placeholder="예: 12월 납품 일정 점검" defaultValue={meeting?.title ?? ''} /></label>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><UserRound size={15} aria-hidden="true" />작성자</span>
          <span className="sw-rp-prop-value">{shortName(meeting?.author ?? user.name)}</span></div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><Clock3 size={15} aria-hidden="true" />시간</span>
          <MeetingTime formId={formId} initial={meeting?.time ?? ''} onEdit={() => { editing.current = true }} /></div>
        <label className="sw-rp-prop"><span className="sw-rp-prop-key"><MapPin size={15} aria-hidden="true" />장소</span>
          <input form={formId} name="place" maxLength={100} placeholder="비어 있음" defaultValue={meeting?.place ?? ''} /></label>
        {membersReady && <div className="sw-rp-prop"><span className="sw-rp-prop-key"><Users size={15} aria-hidden="true" />참석자</span><Attendees formId={formId} initial={meeting ? meeting.attendees : members.map(member => ({ id: member.id, name: member.name, teamName: user.teamName }))} onEdit={() => { editing.current = true }} homeTeam={user.teamName} /></div>}
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><CheckSquare size={15} aria-hidden="true" />다룬 업무</span>
          <WorkPicker place={place} formId={formId} work={work} initial={linkedWork} onEdit={() => { editing.current = true }}
            emptyText="팀 업무가 아직 없습니다." /></div>
      </div> : meeting && <section className="sw-rp-box sw-rp-top sw-rp-props is-read" aria-label="제목 · 작성자 · 시간 · 장소 · 참석자 · 다룬 업무">
        <div className="sw-rp-prop is-title"><span className="sw-rp-prop-key"><Heading size={15} aria-hidden="true" />회의 제목</span><span className="sw-rp-prop-value">{meeting.title || '—'}</span></div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><UserRound size={15} aria-hidden="true" />작성자</span><span className="sw-rp-prop-value">{shortName(meeting.author)}</span></div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><Clock3 size={15} aria-hidden="true" />시간</span><span className="sw-rp-prop-value">{meeting.time ?? '—'}</span></div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><MapPin size={15} aria-hidden="true" />장소</span><span className="sw-rp-prop-value">{meeting.place || '—'}</span></div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><Users size={15} aria-hidden="true" />참석자</span>
          {meeting.attendees.length ? <ul className="sw-collab-chips">{meeting.attendees.map(person => <li key={person.id}><b>{shortName(person.name)}</b>
            {person.teamName && person.teamName !== user.teamName && <small>{person.teamName}</small>}</li>)}</ul> : <span className="sw-rp-prop-value">—</span>}</div>
        <div className="sw-rp-prop"><span className="sw-rp-prop-key"><CheckSquare size={15} aria-hidden="true" />다룬 업무</span>
          {meeting.workIds.length ? <ul className="sw-collab-chips sw-rp-work-chips">{meeting.workIds.map(id => {
            const item = work.find(value => value.id === id)
            return <li key={id}>{item ? <ReportWorkLink id={id} place={place}><b>{item.title}</b></ReportWorkLink> : <b>목록에서 빠진 업무</b>}</li>
          })}</ul> : <span className="sw-rp-prop-value">—</span>}</div>
      </section>}
      {editable ? <form id={formId} className="sw-rp-main" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void save({ title: data.get('title'), summary: data.get('summary'), agenda: data.get('content'), decisions: '', followups: '', time: data.get('time'), place: data.get('place'),
          // 팀원 목록을 못 받았으면 참석자 칸이 비어 있으므로 보내지 않습니다(저장된 참석자 유지).
          ...(membersReady && { attendeeIds: data.getAll('attendee').map(Number) }), workIds: data.getAll('work').map(Number) })
      }}>
        <label className="sw-rp-field sw-rp-summary-field">
          <span className="sw-rp-field-head"><FileText size={16} aria-hidden="true" /><b>내용</b></span>
          <textarea name="summary" maxLength={2000} defaultValue={meeting?.summary ?? ''} placeholder="무엇을 다루는 회의인지 적어 주세요." />
        </label>
        <label className="sw-rp-field sw-rp-content">
          <span className="sw-rp-field-head"><NotebookPen size={16} aria-hidden="true" /><b>회의록</b></span>
          <textarea name="content" maxLength={4000} defaultValue={contentOf(meeting)} placeholder="회의에서 나눈 이야기, 정한 것, 할 일을 적어 주세요." />
        </label>
      </form> : <div className="sw-rp-main">
        {!meeting && <p className="sw-rp-empty-text">이 {kind === 'daily' ? '날' : '주'}의 회의록이 아직 없습니다.</p>}
        {meeting?.summary && <section className="sw-rp-field is-read" aria-label="내용">
          <span className="sw-rp-field-head"><FileText size={16} aria-hidden="true" /><b>내용</b></span>
          <p>{meeting.summary}</p>
        </section>}
        {meeting && <section className="sw-rp-field sw-rp-content is-read" aria-label="회의록">
          <span className="sw-rp-field-head"><NotebookPen size={16} aria-hidden="true" /><b>회의록</b></span>
          {contentOf(meeting) ? <p>{contentOf(meeting)}</p> : <p className="sw-rp-empty-text">작성된 회의록이 없습니다.</p>}
        </section>}
      </div>}
    </div>}
    {ready && canEdit && <footer className="sw-rp-foot">
      {meeting && canEdit && !revising && <button type="button" className="sw-danger sw-delete-ghost sw-rp-trash" aria-label="삭제" title="삭제" disabled={pending} onClick={() => setRemoving(true)}><Trash2 size={18} aria-hidden="true" /></button>}
      <div className="sw-rp-foot-end">
        {saved && <span role="status" className="sw-rp-saved-text"><Check size={14} />저장했어요</span>}
        {meeting && !revising && <button type="button" className="sw-primary sw-rp-save" disabled={pending} onClick={() => { setSaved(false); setRevising(true) }}>수정</button>}
        {meeting && editable && <button type="button" className="sw-secondary sw-rp-save" disabled={pending} onClick={() => leaveSafely(() => { editing.current = false; setRevising(false) })}>취소</button>}
        {editable && <button type="submit" form={formId} className="sw-primary sw-rp-save" disabled={pending}>저장</button>}
      </div>
    </footer>}
    {leave && <ConfirmPopup title={meeting ? '고친 내용을 저장할까요?' : '저장하고 나갈까요?'} text={`저장하지 않으면 지금 ${meeting ? '고친' : '쓴'} 내용이 사라져요.`} action="저장"
      other={{ label: '아니오', run: () => answerLeave('discard') }} cancel={() => answerLeave('stay')} confirm={() => answerLeave('save')} />}
    {removing && <ConfirmPopup title="회의록을 지울까요?" name={`${meeting?.title || title} · ${koreanDay(day)}`} text="지우면 되살릴 수 없어요. 다룬 업무는 그대로 남아요." action="삭제" tone="danger"
      cancel={() => setRemoving(false)} confirm={() => void remove()} />}
  </section>
}
