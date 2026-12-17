import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, CheckSquare, ClipboardList, Clock3, Link2, ListChecks, ListTodo, Lightbulb, MapPin, Plus, Printer, UserRound, Users } from 'lucide-react'
import { teamGet, teamWrite, withTeam, type TeamMember, type TeamUser } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import { canGoBack } from '../navigation'
import { DateStepper, EditConflictNotice, FieldCard, ReadField } from '../components/ReportParts'
import { ApiRequestError } from '../api/request'
import { koreanDay, shiftDay } from '../components/report-dates'

type FollowupWork = { id: number; title: string; company: string | null; assigneeName: string; dueDate: string; status: 'WAITING' | 'IN_PROGRESS' | 'DONE'; overdue?: boolean }
type Meeting = { author: string; authorId: number; agenda: string; decisions: string; followups: string; workIds: number[];
  version: string
  approvalStatus: 'DRAFT' | 'PENDING' | 'APPROVED'; approvedBy: string | null; approvedAt: string | null
  time: string | null; place: string; attendeeIds: number[]; attendees: { id: number; name: string }[]
  followupWork: FollowupWork[]; followupProgress: { total: number; done: number } }
const statusLabel = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' } as const
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type LinkedWork = { id: number; title: string; company: string | null; assigneeName: string }
type Kind = 'daily' | 'weekly'
const fields = { agenda: '안건과 진행 상황', decisions: '결정 사항', followups: '후속 업무와 담당자' } as const
const keys = Object.keys(fields) as (keyof typeof fields)[]
const icons = { agenda: <ClipboardList size={17} />, decisions: <Lightbulb size={17} />, followups: <ListTodo size={17} /> }
const hints = {
  agenda: '오늘 다룬 안건과 업무별 진행 상황을 적어 주세요.',
  decisions: '회의에서 정한 내용을 적어 주세요.',
  followups: '누가 무엇을 언제까지 할지 적어 주세요. 예) 김지우 · 삼성전자 견적 재검토 · 12/12',
}

function period(kind: Kind) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  if (kind === 'daily') return today
  const monday = new Date(today)
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

// 관리자는 teamId로 고른 팀의 보고서를 읽기 전용(readOnly)으로 봅니다.
export default function TeamMeetings({ user, kind, teamId, readOnly = false, initialDay, onBack }: {
  user: TeamUser; kind: Kind; teamId?: number; readOnly?: boolean; initialDay?: string; onBack?: () => void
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
  const [copied, setCopied] = useState(false)
  const [checked, setChecked] = useState<number>()
  const editing = useRef(false)
  const operation = useRef(0)
  const version = useRef<string | null | undefined>(undefined)
  const path = `meetings/${kind}/${day}`
  const ready = result?.day === day
  const meeting = ready ? result.value : null
  const work = ready ? result.work : []
  // 결재 단계는 없습니다(2026-12-11). 같은 팀이면 누구나 언제든 고치고 후속 업무를 등록합니다.
  const editable = !readOnly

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
            setChecked(undefined)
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

  // 후속 업무 등록: 캘린더 업무로 만들고 이 회의에 잇는다(서버가 회의록을 새로 돌려준다).
  async function addFollowup(form: HTMLFormElement) {
    const data = new FormData(form)
    operation.current++
    setPending(true)
    setError('')
    setSaved(false)
    try {
      const value = await teamWrite<Meeting>(withTeam(path + '/followups', teamId), 'POST',
        { title: data.get('title'), assigneeId: Number(data.get('assigneeId')), dueDate: data.get('dueDate') })
      setResult(current => current?.value ? { ...current, value: {
        ...current.value, followupWork: value.followupWork, followupProgress: value.followupProgress,
      } } : current)
      form.reset()
    } catch (error) {
      setError(error instanceof Error ? error.message : '후속 업무를 등록하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  function copyLink() {
    const link = `${location.origin}${location.pathname}#team-reports?kind=${kind}&date=${day}${teamId ? '&team=' + teamId : ''}`
    void navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  }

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
      setConflict(false)
      setSaved(true)
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') setConflict(true)
      else setError(error instanceof Error ? error.message : '회의 보고서를 저장하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  const current = period(kind)
  const checkedCount = checked ?? meeting?.workIds.filter(id => work.some(item => item.id === id)).length ?? 0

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
      setChecked(undefined)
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
    operation.current++
    version.current = undefined
    editing.current = false
    setDay(value)
    setError('')
    setSaved(false)
    setConflict(false)
    setChecked(undefined)
  }

  const progress = meeting?.followupProgress ?? { total: 0, done: 0 }
  const percent = progress.total ? Math.round(progress.done / progress.total * 1000) / 10 : 0
  // 같은 팀이면 누구에게나 맡길 수 있습니다(업무 등록과 같은 규칙).
  const assignable = members

  return <section className="sw-rp sw-rp-meeting" aria-labelledby="meeting-title">
    {onBack && <button type="button" className="sw-rp-back" onClick={onBack}><ArrowLeft size={16} />{canGoBack() ? '뒤로' : (kind === 'daily' ? '일일회의' : '주간회의') + ' 목록으로'}</button>}
    <header className="sw-rp-head">
      <div>
        <h2 id="meeting-title">{kind === 'daily' ? '일일회의 보고서' : '주간회의 보고서'}</h2>
        <p className="sw-rp-intro">{kind === 'daily' ? '그날' : '그 주'} 팀 회의 내용을 기록합니다. 팀에 한 장씩 쓰고, 팀원 누구나 고칠 수 있어요.</p>
        <DateStepper label={kind === 'daily' ? '회의 날짜' : '주간 기준일 (월요일)'} value={day} step={kind === 'daily' ? 1 : 7} unit={kind === 'daily' ? '날' : '주'}
          disabled={pending} current={current} onChange={changeDay}>
          {kind === 'daily' ? koreanDay(day) : `${koreanDay(day, false)} ~ ${koreanDay(shiftDay(day, 6), false).replace(/^\d+년 /, '')}`}
        </DateStepper>
      </div>
      {meeting && <div className="sw-rp-tools">
        <button type="button" className="sw-secondary" onClick={copyLink}><Link2 size={15} />{copied ? '복사했어요' : '링크 복사'}</button>
        <button type="button" className="sw-secondary" onClick={() => window.print()}><Printer size={15} />인쇄</button>
      </div>}
    </header>
    <div className="sw-rp-status">
      <div className="sw-rp-stage"><p>{meeting ? '저장된 회의록이에요. 고친 뒤 다시 저장하면 바로 반영돼요.' : '아직 작성하지 않았어요.'}</p></div>
      {meeting && <p className="sw-rp-meta"><UserRound size={15} />처음 작성 {meeting.author}</p>}
    </div>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {conflict && <EditConflictNotice busy={pending} onReload={() => void reload()} />}
    {saved && <p role="status" className="sw-rp-saved">저장했습니다.</p>}
    {!ready && day && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {ready && (editable ? <form className="sw-rp-form" key={`${path}/${reloadCount}`} onChange={() => { editing.current = true }} onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void save({ ...Object.fromEntries(keys.map(key => [key, data.get(key)])), time: data.get('time'), place: data.get('place'),
        // 팀원 목록을 못 받았으면 참석자 칸이 비어 있으므로 보내지 않습니다(저장된 참석자 유지).
        ...(membersReady && { attendeeIds: data.getAll('attendee').map(Number) }), workIds: data.getAll('work').map(Number) })
    }}>
      <fieldset className="sw-rp-when">
        <legend className="sw-rp-field-head"><Users size={17} /><b>시간 · 장소 · 참석자</b><span className="sw-rp-optional">선택</span></legend>
        <div className="sw-rp-when-row">
          <label><span><Clock3 size={14} />시간</span><input name="time" type="time" defaultValue={meeting?.time ?? ''} /></label>
          <label><span><MapPin size={14} />장소</span><input name="place" maxLength={100} placeholder="예) 3층 회의실, 온라인" defaultValue={meeting?.place ?? ''} /></label>
        </div>
        <div className="sw-rp-attendees" role="group" aria-label="참석자">
          {members.map(member => <label key={member.id}>
            <input name="attendee" type="checkbox" value={member.id} defaultChecked={meeting ? meeting.attendeeIds.includes(member.id) : true} />{shortName(member.name)}
          </label>)}
        </div>
      </fieldset>
      {keys.map(key => <FieldCard key={key} icon={icons[key]} title={fields[key]} hint={hints[key]} name={key} defaultValue={meeting?.[key] ?? ''} />)}
      <fieldset className="sw-rp-checklist" onChange={event => setChecked(event.currentTarget.querySelectorAll('input:checked').length)}>
        <legend className="sw-rp-field-head"><CheckSquare size={17} /><b>회의에서 다룬 업무</b><span className="sw-rp-optional">선택</span><small>{work.length ? `${work.length}건 중 ${checkedCount}건 체크` : ''}</small></legend>
        <p className="sw-rp-help">{kind === 'daily' ? '이날' : '이 주'} 캘린더에 있는 팀 업무입니다. 체크한 업무는 업무 상세의 ‘연계 회의’에 이 회의가 보입니다.</p>
        {work.map(item => <label key={item.id}>
          <input name="work" type="checkbox" value={item.id} defaultChecked={meeting?.workIds.includes(item.id)} />
          <span className="sw-rp-work"><b>{item.title}</b>{item.company && <em>{item.company}</em>}</span>
          <span className="sw-rp-person">{item.assigneeName}</span>
        </label>)}
        {!work.length && <p className="sw-rp-empty-text">해당 기간에 연결할 팀 업무가 없습니다.</p>}
      </fieldset>
      <div className="sw-rp-actions">
        <span>저장한 뒤에도 언제든 고칠 수 있어요.</span>
        <button type="submit" className="sw-primary" disabled={pending}>저장</button>
      </div>
    </form> : <div className="sw-rp-form">
      {!meeting && <p className="sw-rp-empty-text">이 {kind === 'daily' ? '날' : '주'}의 회의 보고서가 아직 없습니다.</p>}
      {meeting && (meeting.time || meeting.place || !!meeting.attendees.length) && <section className="sw-rp-when is-read" aria-label="시간 · 장소 · 참석자">
        {meeting.time && <span><Clock3 size={15} />{meeting.time}</span>}
        {meeting.place && <span><MapPin size={15} />{meeting.place}</span>}
        {!!meeting.attendees.length && <span><Users size={15} />참석 {meeting.attendees.length}명 · {meeting.attendees.map(item => shortName(item.name)).join(', ')}</span>}
      </section>}
      {meeting && keys.map(key => <ReadField key={key} icon={icons[key]} title={fields[key]} value={meeting[key]} />)}
      {!!meeting?.workIds.length && <section className="sw-rp-checklist is-read">
        <h3 className="sw-rp-field-head"><CheckSquare size={17} /><b>회의에서 다룬 업무</b><small>{meeting.workIds.length}건</small></h3>
        <ul>{meeting.workIds.map(id => {
          const item = work.find(value => value.id === id)
          return <li key={id}><span className="sw-rp-work"><b>{item?.title ?? '현재 목록에서 제외된 업무'}</b>{item?.company && <em>{item.company}</em>}</span>
            {item && <span className="sw-rp-person">{item.assigneeName}</span>}</li>
        })}</ul>
      </section>}
    </div>)}
    {ready && (meeting || editable) && <section className="sw-rp-checklist sw-rp-followups" aria-labelledby="followup-title">
      <h3 className="sw-rp-field-head" id="followup-title"><ListChecks size={17} /><b>후속 업무 진행</b>
        <small>{progress.total ? `${progress.total}건 중 ${progress.done}건 완료 · ${percent}%` : '등록한 업무 없음'}</small></h3>
      {!!progress.total && <div className="sw-rp-progress" role="progressbar" aria-label="후속 업무 진행률" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: percent + '%' }} /></div>}
      {!!meeting?.followupWork.length && <ul>{meeting.followupWork.map(item => <li key={item.id} className={item.overdue ? 'is-late' : undefined}>
        <span className={`sw-rp-state is-${item.status.toLowerCase()}`}>{statusLabel[item.status]}</span>
        <span className="sw-rp-work"><a href={`#work/${item.id}${teamId ? '?team=' + teamId : ''}`}><b>{item.title}</b></a>{item.company && <em>{item.company}</em>}</span>
        <span className="sw-rp-person">{shortName(item.assigneeName)} · {item.dueDate.slice(5).replace('-', '/')}{item.overdue && ' 지남'}</span>
      </li>)}</ul>}
      {!readOnly && (meeting ? <form className="sw-rp-followup-form" onSubmit={event => { event.preventDefault(); void addFollowup(event.currentTarget) }}>
        <input name="title" required maxLength={100} placeholder="할 일 예) 삼성전자 견적 재검토" aria-label="후속 업무 제목" />
        <select key={assignable.length} name="assigneeId" required aria-label="담당자" defaultValue={user.id}>
          {assignable.map(member => <option key={member.id} value={member.id}>{shortName(member.name)}</option>)}
        </select>
        <input name="dueDate" type="date" required min={day} aria-label="마감일" />
        <button type="submit" className="sw-primary" disabled={pending}><Plus size={15} />업무로 등록</button>
      </form> : <p className="sw-rp-help">회의록을 저장하면 여기서 후속 업무를 캘린더 업무로 바로 등록할 수 있어요.</p>)}
      {!readOnly && meeting && <p className="sw-rp-help">등록한 업무는 캘린더·업무에 생기고, 완료하면 여기 진행률이 올라가요. </p>}
    </section>}
  </section>
}
