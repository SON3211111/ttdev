import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, CheckSquare, ClipboardList, ListTodo, Lightbulb, UserRound } from 'lucide-react'
import { canApproveCompanyMeetings, teamGet, teamWrite, withTeam, type TeamUser } from '../api/team'
import { DateStepper, FieldCard, ReadField, Steps } from '../components/ReportParts'
import { koreanDay, shiftDay } from '../components/report-dates'

type Meeting = { author: string; authorId: number; agenda: string; decisions: string; followups: string; workIds: number[];
  approvalStatus: 'DRAFT' | 'PENDING' | 'APPROVED'; approvedBy: string | null; approvedAt: string | null }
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
// 지금 단계를 한 문장으로 알려 줍니다(0 미작성 · 1 초안 · 2 결재 대기 · 3 결재 완료).
const stageText = ['아직 작성하지 않았어요.', '초안으로 저장되어 있어요. 다 쓰면 결재를 올려 주세요.', '팀장 결재를 기다리고 있어요.', '결재가 끝났어요.']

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
  const path = `meetings/${kind}/${day}`
  const ready = result?.day === day
  const meeting = ready ? result.value : null
  const work = ready ? result.work : []
  const editable = !readOnly && (!meeting || (meeting.approvalStatus === 'DRAFT' && (user.role === 'LEAD' || meeting.authorId === user.id)))
  const canApprove = (!readOnly && user.role === 'LEAD') || canApproveCompanyMeetings(user)

  useEffect(() => {
    if (!day) return
    const controller = new AbortController()
    Promise.all([teamGet<Meeting | null>(withTeam(path, teamId), controller.signal), teamGet<LinkedWork[]>(withTeam(path + '/work', teamId), controller.signal)])
      .then(([value, work]) => setResult({ day, value, work })).catch(error => {
      if (!controller.signal.aborted) setError(error.message)
    })
    return () => controller.abort()
  }, [day, path, teamId])

  async function save(input: object, approving = false) {
    if (approving ? !canApprove : readOnly) return
    setPending(true)
    setError('')
    setSaved(false)
    try {
      const value = await teamWrite<Meeting>(withTeam(path + (approving ? '/approval' : ''), teamId), 'PUT', input)
      setResult({ day, value, work })
      setSaved(true)
    } catch (error) {
      setError(error instanceof Error ? error.message : '회의 보고서를 저장하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  const stage = !meeting ? 0 : meeting.approvalStatus === 'DRAFT' ? 1 : meeting.approvalStatus === 'PENDING' ? 2 : 3
  const current = period(kind)
  const [checked, setChecked] = useState<number>()
  const checkedCount = checked ?? meeting?.workIds.filter(id => work.some(item => item.id === id)).length ?? 0

  function changeDay(value: string) {
    setDay(value)
    setError('')
    setSaved(false)
    setChecked(undefined)
  }

  return <section className="sw-rp" aria-labelledby="meeting-title">
    {onBack && <button type="button" className="sw-rp-back" onClick={onBack}><ArrowLeft size={16} />{kind === 'daily' ? '일일회의' : '주간회의'} 목록으로</button>}
    <header className="sw-rp-head">
      <div>
        <h2 id="meeting-title">{kind === 'daily' ? '일일회의 보고서' : '주간회의 보고서'}</h2>
        <p className="sw-rp-intro">{kind === 'daily' ? '그날' : '그 주'} 팀 회의 내용을 기록하고 팀장에게 결재를 올립니다. 팀에 한 장씩 씁니다.</p>
        <DateStepper label={kind === 'daily' ? '회의 날짜' : '주간 기준일 (월요일)'} value={day} step={kind === 'daily' ? 1 : 7} unit={kind === 'daily' ? '날' : '주'}
          disabled={pending} current={current} onChange={changeDay}>
          {kind === 'daily' ? koreanDay(day) : `${koreanDay(day, false)} ~ ${koreanDay(shiftDay(day, 6), false).replace(/^\d+년 /, '')}`}
        </DateStepper>
      </div>
    </header>
    <div className="sw-rp-status">
      <div className="sw-rp-stage">
        <Steps steps={['작성', '결재 대기', '결재 완료']} done={stage === 3 ? 3 : stage === 2 ? 1 : 0} />
        <p>{stage === 1 && !editable ? `${meeting?.author}님이 초안을 쓰고 있어요.` : stageText[stage]}</p>
      </div>
      {meeting && <p className="sw-rp-meta"><UserRound size={15} />작성자 {meeting.author}
        {meeting.approvedBy && meeting.approvedAt && <> · 결재자 {meeting.approvedBy} · {new Date(meeting.approvedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</>}</p>}
    </div>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {saved && <p role="status" className="sw-rp-saved">저장했습니다.</p>}
    {!ready && day && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {ready && (editable ? <form className="sw-rp-form" key={path} onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      void save({ ...Object.fromEntries(keys.map(key => [key, data.get(key)])), workIds: data.getAll('work').map(Number), action: button?.value || 'draft' })
    }}>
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
        <span>임시 저장은 언제든 고칠 수 있어요. 결재를 올리면 더 고칠 수 없어요.</span>
        <button type="submit" className="sw-secondary" value="draft" disabled={pending}>임시 저장</button>
        <button type="submit" className="sw-primary" value="submit" disabled={pending}>결재 상신</button>
      </div>
    </form> : <div className="sw-rp-form">
      {!meeting && <p className="sw-rp-empty-text">이 {kind === 'daily' ? '날' : '주'}의 회의 보고서가 아직 없습니다.</p>}
      {meeting && keys.map(key => <ReadField key={key} icon={icons[key]} title={fields[key]} value={meeting[key]} />)}
      {!!meeting?.workIds.length && <section className="sw-rp-checklist is-read">
        <h3 className="sw-rp-field-head"><CheckSquare size={17} /><b>회의에서 다룬 업무</b><small>{meeting.workIds.length}건</small></h3>
        <ul>{meeting.workIds.map(id => {
          const item = work.find(value => value.id === id)
          return <li key={id}><span className="sw-rp-work"><b>{item?.title ?? '현재 목록에서 제외된 업무'}</b>{item?.company && <em>{item.company}</em>}</span>
            {item && <span className="sw-rp-person">{item.assigneeName}</span>}</li>
        })}</ul>
      </section>}
      {canApprove && meeting?.approvalStatus === 'PENDING' && <div className="sw-rp-actions">
        <span>내용을 확인했으면 결재를 마칩니다.</span>
        <button type="button" className="sw-primary" disabled={pending} onClick={() => void save({}, true)}>결재 완료</button>
      </div>}
    </div>)}
  </section>
}
