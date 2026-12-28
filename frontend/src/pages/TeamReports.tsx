import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { teamGet, teamWrite, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import type { TeamMember } from '../api/team'
import { leaveSafely, type Leave } from '../navigation'
import { useLeaveGuard } from '../components/use-leave-guard'
import { CalendarClock, Check, CheckCircle2, ChevronDown, Plus, Search, Target, Trash2, Trophy, X } from 'lucide-react'
import ConfirmPopup from '../components/ConfirmPopup'
import { DatePick, EditConflictNotice, FieldCard, ReadField, ShareIcons } from '../components/ReportParts'
import { ApiRequestError } from '../api/request'
import { koreanDay } from '../components/report-dates'
import ReportWorkLink, { type ReportPlace } from '../components/ReportWorkLink'

type ReportWork = { id: number; title: string; startDate: string; dueDate: string }
// 메모(note)는 완료 업무·다음 주 예정 칸에 직접 쓴 글(2026-12-23). 예전 보고에는 없다.
type WorkSummary = { completed: ReportWork[]; upcoming: ReportWork[]; completedNote?: string; upcomingNote?: string }
type Report = {
  userId: number; name: string; accomplishments: string; issues: string; nextPlan: string
  submittedAt: string | null; work: WorkSummary | null; version: string
}
type Reports = WorkSummary & { choices?: WorkSummary; personal: Report | null; team: Report | null; submissions: Report[]; submittedBy?: { userId: number; name: string; submittedAt: string }[] }
type ReportKind = 'personal' | 'team'
const reportVersions = (reports: Reports) => ({ personal: reports.personal?.version ?? null, team: reports.team?.version ?? null })
// 회사 주간보고 양식(2026-12-10): 금주·차주 두 칸. 업무마다 ‘- 업무명 (진행률)’ 한 줄과 아래에 한두 줄 설명.
// 이슈·지원 요청 칸은 뺐습니다(사용자 결정 2026-12-10). 저장 칸 issues는 남아 있고, 예전에 적은 값은 저장할 때 그대로 보냅니다.
const fields = { accomplishments: '금주', nextPlan: '차주' } as const
const fieldKeys = Object.keys(fields) as (keyof typeof fields)[]
const icons = { accomplishments: <Trophy size={17} />, nextPlan: <Target size={17} /> }
const hints = {
  accomplishments: '- 업무명 (75% 완성)\n이번 주에 한 일을 한두 줄로 적어 주세요.',
  nextPlan: '- 다음 주에 할 일\n무엇을 어떻게 할지 한두 줄로 적어 주세요.',
}
// 처음 쓰는 보고는 캘린더 업무로 초안을 채웁니다(지우고 고쳐 쓰면 됩니다).
function draftFrom(work: WorkSummary | null) {
  if (!work) return { accomplishments: '', nextPlan: '' }
  return { accomplishments: work.completed.map(item => `- ${item.title} (완료)`).join('\n'),
    nextPlan: work.upcoming.map(item => `- ${item.title}`).join('\n') }
}
const shortDay = (date: string) => date.slice(5).replace('-', '/')

function offsetDay(date: string, days: number) {
  const value = new Date(date)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function currentWeek() {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  return offsetDay(date, -((new Date(date).getUTCDay() + 6) % 7))
}

// 캘린더에서 자동으로 모은 이번 주 완료 업무와 다음 주 예정 업무입니다.
function Summary({ work, place }: { work: WorkSummary; place: ReportPlace }) {
  return <div className="sw-rp-summary">
    {([['완료 업무', work.completed, work.completedNote, 'done', <CheckCircle2 size={17} />], ['다음 주 예정', work.upcoming, work.upcomingNote, 'next', <CalendarClock size={17} />]] as const).map(([label, items, note, tone, icon]) =>
      <section key={label} className={`is-${tone}`}>
        <h4>{icon}{label}<span>{items.length}건</span></h4>
        {!!items.length && <ul>{items.map(item => <li key={item.id}><ReportWorkLink id={item.id} place={place}><b>{item.title}</b></ReportWorkLink><small>{shortDay(item.dueDate)}</small></li>)}</ul>}
        {note && <p className="sw-rp-note">{note}</p>}
        {!items.length && !note && <p className="sw-rp-empty-text">업무가 없습니다.</p>}
      </section>)}
  </div>
}

// 완료 업무·다음 주 예정을 직접 고르는 상자(2026-12-21 사용자 요청). 고른 업무는 목록으로 보이고 ×로 빼며,
// 목록에 없는 일은 아래 칸에 직접 쓴다(2026-12-23). '업무 선택'을 누르면 고를 수 있는 내 업무(완료 = 내 완료 업무 전부, 예정 = 내 미완료 업무 전부)가 검색과 함께 열린다.
function WorkPickBox({ formId, name, noteName, note = '', label, tone, icon, choices, initial, place, onEdit }: {
  place: ReportPlace; formId: string; name: string; noteName: string; note?: string; label: string; tone: 'done' | 'next'; icon: ReactNode; choices: ReportWork[]; initial: ReportWork[]; onEdit: () => void
}) {
  const [ids, setIds] = useState(() => initial.map(item => item.id).filter(id => choices.some(item => item.id === id)))
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const toggle = (id: number) => { setIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); onEdit() }
  const picked = ids.map(id => choices.find(item => item.id === id)).filter((item): item is ReportWork => !!item)
  const word = search.trim()
  const shown = choices.filter(item => !word || item.title.includes(word))
  return <section className={`is-${tone} sw-rp-pickbox`}>
    <h4>{icon}{label}<span>{picked.length}건</span></h4>
    {!!picked.length && <ul>{picked.map(item => <li key={item.id}><ReportWorkLink id={item.id} place={place}><b>{item.title}</b></ReportWorkLink><small>{shortDay(item.dueDate)}</small>
      <button type="button" className="sw-rp-pick-remove" aria-label={`${item.title} 빼기`} title="빼기" onClick={() => toggle(item.id)}><X size={13} aria-hidden="true" /></button></li>)}</ul>}
    {ids.map(id => <input key={id} type="hidden" form={formId} name={name} value={id} />)}
    <button type="button" className="sw-rp-pick-add" aria-expanded={open} onClick={() => setOpen(state => !state)}>{open ? '닫기' : <><Plus size={13} aria-hidden="true" />업무 선택</>}</button>
    {open && <div className="sw-rp-pick-panel" role="dialog" aria-label={`${label} 고르기`}>
      <span className="sw-rp-pick-search"><Search size={14} aria-hidden="true" />
        <input autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="업무명으로 찾기" aria-label="업무 찾기" /></span>
      {!choices.length ? <p className="sw-rp-empty-text">고를 수 있는 업무가 없습니다.</p> : !shown.length ? <p className="sw-rp-empty-text">맞는 업무가 없어요.</p>
        : <div className="sw-rp-pick-list">{shown.map(item => <label key={item.id}>
          <input type="checkbox" checked={ids.includes(item.id)} onChange={() => toggle(item.id)} />
          <span>{item.title}</span><small>{shortDay(item.dueDate)}</small>
        </label>)}</div>}
    </div>}
    <textarea form={formId} name={noteName} maxLength={2000} defaultValue={note} onChange={onEdit} aria-label={`${label} 직접 입력`} placeholder="목록에 없는 일은 여기에 직접 적어 주세요." />
  </section>
}

// 보고서 화면 정리(2026-12-21): 두 칸 본문. 왼쪽 금주·차주, 오른쪽 캘린더에서 모은 완료·예정 업무.
function ReadReport({ report, place }: { report: Report; place: ReportPlace }) {
  return <div className="sw-rp-body">
    <div className="sw-rp-main">{fieldKeys.map(field => <ReadField key={field} icon={icons[field]} title={fields[field]} value={report[field]} />)}</div>
    {report.work && <aside className="sw-rp-side"><Summary work={report.work} place={place} /></aside>}
  </div>
}

// 저장 단추는 위 도구막대에 있고 form 속성으로 이 양식을 보냅니다.
function ReportForm({ formId, report, revising = false, work = null, choices, place, onSave, onEdit }: {
  place: ReportPlace
  formId: string; report: Report | null; revising?: boolean; work?: WorkSummary | null; choices?: WorkSummary
  onSave: (input: object) => void; onEdit: () => void
}) {
  if (report?.submittedAt && !revising) return <ReadReport report={report} place={place} />
  const initial = report ?? draftFrom(work)
  return <div className="sw-rp-body">
    <form id={formId} className="sw-rp-main" onChange={onEdit} onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      const data = new FormData(event.currentTarget)
      onSave({ accomplishments: data.get('accomplishments'), nextPlan: data.get('nextPlan'), issues: data.get('issues'), submit: submitter?.value === 'submit',
        // 고른 완료·예정 업무(내 보고만). 숨은 칸은 오른쪽 상자에 있고 form 속성으로 이 양식에 붙는다.
        ...(choices && { completedIds: data.getAll('completedIds').map(Number), upcomingIds: data.getAll('upcomingIds').map(Number),
          completedNote: data.get('completedNote'), upcomingNote: data.get('upcomingNote') }) })
    }}>
      {fieldKeys.map(field => <FieldCard key={field} icon={icons[field]} title={fields[field]} hint={hints[field]} name={field} defaultValue={initial[field] ?? ''} />)}
      <input type="hidden" name="issues" value={report?.issues ?? ''} />
    </form>
    {work && <aside className="sw-rp-side">
      {choices ? <div className="sw-rp-summary">
        <WorkPickBox place={place} formId={formId} name="completedIds" noteName="completedNote" note={work.completedNote} label="완료 업무" tone="done" icon={<CheckCircle2 size={17} />} choices={choices.completed} initial={work.completed} onEdit={onEdit} />
        <WorkPickBox place={place} formId={formId} name="upcomingIds" noteName="upcomingNote" note={work.upcomingNote} label="다음 주 예정" tone="next" icon={<CalendarClock size={17} />} choices={choices.upcoming} initial={work.upcoming} onEdit={onEdit} />
      </div> : <Summary work={work} place={place} />}
      {!report && (work.completed.length + work.upcoming.length > 0) && <p className="sw-rp-help">이 업무들로 초안을 채웠어요. 진행률과 설명을 덧붙여 주세요.</p>}
    </aside>}
  </div>
}

// 관리자는 teamId로 고른 팀의 게시된 팀 보고만 읽습니다.
export default function TeamReports({ members, teamId, readOnly = false, initialWeek }: {
  members: TeamMember[]; teamId?: number; readOnly?: boolean; initialWeek?: string
}) {
  const [week, setWeek] = useState(() => initialWeek ?? currentWeek())
  // 목록에서 들어오면 내 보고부터 봅니다. 다른 팀 조회(관리자)는 팀 보고부터.
  const [mode, setMode] = useState<'personal' | 'team' | 'submissions'>(() => {
    // 업무 상세에서 '뒤로' 오면 보던 탭으로(ReportWorkLink가 적어 둔 값).
    const tab = (window.history.state as { reportTab?: string } | null)?.reportTab
    return tab === 'team' || tab === 'submissions' ? tab : readOnly ? 'team' : 'personal'
  })
  const [reports, setReports] = useState<Reports>()
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<ReportKind | null>(null)
  const [reloadCount, setReloadCount] = useState(0)
  const [asking, setAsking] = useState(false)
  // 제출한 내 보고를 고치는 중(2026-12-23). 제출된 상태는 그대로다.
  const [revising, setRevising] = useState(false)
  const editing = useRef<ReportKind | null>(null)
  const [leave, setLeave] = useLeaveGuard(() => !!editing.current)
  // '초안 저장'을 고르고 떠나는 중: 저장에 성공하면 떠나고, 실패하면 머문다.
  const leaving = useRef<Leave>(undefined)
  const operation = useRef(0)
  const versions = useRef<ReturnType<typeof reportVersions> | undefined>(undefined)
  // 팀 보고는 같은 팀 누구나 함께 고치는 한 장입니다. 다른 팀을 볼 때는 관리자도 읽기 전용.
  const lead = !readOnly

  useEffect(() => {
    if (busy) return
    return watchTeamChanges(withTeam(`events?view=report&day=${week}`, teamId), signal => {
      const generation = operation.current
      teamGet<Reports>(withTeam('reports/' + week, teamId), signal).then(latest => {
        if (signal.aborted || generation !== operation.current) return
        const nextVersions = reportVersions(latest)
        const previous = versions.current
        const dirty = editing.current
        if (dirty && previous && previous[dirty] !== nextVersions[dirty]) {
          setConflict(dirty)
          nextVersions[dirty] = previous[dirty]
        }
        if (!dirty && previous && (previous.personal !== nextVersions.personal || previous.team !== nextVersions.team)) {
          setReloadCount(count => count + 1)
          setConflict(null)
        }
        versions.current = nextVersions
        // 편집 중인 폼의 원문과 저장 기준 버전을 유지한다.
        setReports(current => dirty && current ? { ...latest, [dirty]: current[dirty] } : latest)
      }).catch(error => {
        if (!signal.aborted && generation === operation.current) setError(error.message)
      })
    })
  }, [week, teamId, busy, mode])

  async function save(kind: ReportKind, input: object) {
    if (readOnly || !reports) return
    operation.current++
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const path = 'reports/' + week
      if (kind === 'team') {
        const { report } = await teamWrite<{ report: Report }>(path + '/team', 'PUT', { ...input, baseVersion: reports.team?.version ?? null })
        const latest = { ...reports, team: report }
        versions.current = reportVersions(latest)
        setReports(latest)
      } else {
        await teamWrite(path + '/personal', 'PUT', { ...input, baseVersion: reports.personal?.version ?? null })
        const latest = await teamGet<Reports>(path)
        versions.current = reportVersions(latest)
        setReports(latest)
      }
      editing.current = null
      setRevising(false)
      setConflict(null)
      setFeedback('저장했습니다.')
      const next = leaving.current
      leaving.current = undefined
      next?.go()
    } catch (error) {
      leaving.current?.stay()
      leaving.current = undefined
      if (error instanceof ApiRequestError && ['EDIT_CONFLICT', 'REPORT_SUBMITTED'].includes(error.code ?? '')) setConflict(kind)
      else setError(error instanceof Error ? error.message : '보고서를 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  // 내 보고 삭제(2026-12-23). 끝나면 빈 양식을 새로 그린다.
  async function removeMine() {
    setAsking(false)
    if (readOnly || !reports?.personal) return
    operation.current++
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const path = 'reports/' + week
      await teamWrite(path + '/personal', 'DELETE', { baseVersion: reports.personal.version })
      const latest = await teamGet<Reports>(path)
      versions.current = reportVersions(latest)
      editing.current = null
      setReports(latest)
      setReloadCount(count => count + 1)
      setConflict(null)
      setFeedback('보고를 지웠어요')
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') setConflict('personal')
      else setError(error instanceof Error ? error.message : '보고를 지우지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  async function reload() {
    operation.current++
    setBusy(true)
    setError('')
    try {
      const latest = await teamGet<Reports>(withTeam('reports/' + week, teamId))
      versions.current = reportVersions(latest)
      editing.current = null
      setReports(latest)
      setReloadCount(count => count + 1)
      setConflict(null)
    } catch (error) {
      setError(error instanceof Error ? error.message : '최신 보고서를 불러오지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  function changeMode(value: typeof mode) {
    if (value === mode) return
    leaveSafely(() => {
      editing.current = null
      setRevising(false)
      setMode(value)
    })
  }

  // 쓰다가 떠날 때(2026-12-23 사용자 요청): 초안 저장 / 아니오(저장하지 않고 떠남) / 바깥 누르기·Esc(계속 쓰기).
  function answerLeave(answer: 'save' | 'discard' | 'stay') {
    if (!leave) return
    setLeave(undefined)
    if (answer === 'discard') { editing.current = null; leave.go(); return }
    const form = document.getElementById(formId) as HTMLFormElement | null
    const button = form && [...form.elements].find(item => item instanceof HTMLButtonElement && item.value === (revisingMine ? 'submit' : 'draft')) as HTMLButtonElement | undefined
    if (answer === 'stay' || busy || !form || !button) return leave.stay()
    leaving.current = leave
    form.requestSubmit(button)
  }

  const submitted = reports ? reports.submittedBy ?? reports.submissions.map(({ userId, name, submittedAt }) => ({ userId, name, submittedAt: submittedAt ?? '' })) : []
  const unsubmitted = reports ? members.filter(member => !submitted.some(report => report.userId === member.id)) : []
  const total = submitted.length + unsubmitted.length
  const shown = mode === 'personal' ? reports?.personal : mode === 'team' ? reports?.team : null
  const badge = mode === 'submissions' ? null : !shown ? '미작성' : shown.submittedAt ? null : '작성 중'

  // 지금 탭에 고칠 수 있는 양식이 보이면 도구막대에 초안 저장·제출 단추를 둡니다.
  const formShown = !!reports && !readOnly && ((mode === 'personal' && (!reports.personal?.submittedAt || revising)) || (mode === 'team' && lead && !reports.team?.submittedAt))
  const formId = 'report-form-' + mode
  const route = `team-reports?kind=personal&date=${week}${teamId ? '&team=' + teamId : ''}`
  const place: ReportPlace = { teamId, route, tab: mode }
  const mineSubmitted = mode === 'personal' && !readOnly && !!reports?.personal?.submittedAt
  const revisingMine = mineSubmitted && revising

  return <section className="sw-rp sw-rp-detail" aria-labelledby="ttech-report-title">
    <header className="sw-rp-bar">
      <h2 id="ttech-report-title">주간보고</h2>
        <DatePick week label="보고 주간(월요일)" value={week} disabled={busy} onChange={value => {
          const monday = offsetDay(value, -((new Date(value).getUTCDay() + 6) % 7))
          if (monday === week) return
          leaveSafely(() => {
            operation.current++
            editing.current = null
            setRevising(false)
            versions.current = undefined
            setReports(undefined)
            setError('')
            setFeedback('')
            setConflict(null)
            // 날짜 칸에서 다른 요일을 골라도 그 주 월요일로 맞춥니다.
            setWeek(monday)
          })
        }}>{koreanDay(week, false)} ~ {koreanDay(offsetDay(week, 6), false).replace(/^\d+년 /, '')}</DatePick>
      <div className="sw-rp-tabs" role="group" aria-label="보고 종류">
        {!readOnly && <button type="button" disabled={busy} aria-pressed={mode === 'personal'} onClick={() => changeMode('personal')}>내 보고</button>}
        <button type="button" disabled={busy} aria-pressed={mode === 'team'} onClick={() => changeMode('team')}>팀 보고</button>
        <button type="button" disabled={busy} aria-pressed={mode === 'submissions'} onClick={() => changeMode('submissions')}>제출 현황{reports && <small>{submitted.length}/{total}</small>}</button>
      </div>
      <div className="sw-rp-bar-end">
        {badge && reports && <span className={`sw-rp-badge ${shown ? 'is-stage-1' : 'is-stage-0'}`}>{badge}</span>}
        {/* 제출(게시)한 보고를 읽을 때는 '제출됨' 대신 링크 복사·인쇄 아이콘(2026-12-23 사용자 요청). */}
        {shown?.submittedAt && !revisingMine && <ShareIcons route={route} />}
      </div>
    </header>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {conflict && mode === conflict && <EditConflictNotice busy={busy} onReload={() => void reload()} />}
    {!reports && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {reports && mode === 'personal' && <ReportForm place={place} key={`${week}/personal/${reloadCount}`} formId={formId} report={reports.personal} revising={revising} work={reports} choices={reports.choices} onEdit={() => { editing.current = 'personal' }} onSave={input => void save('personal', input)} />}
    {reports && mode === 'team' && (lead
      ? <ReportForm place={place} key={`${week}/team/${reloadCount}`} formId={formId} report={reports.team} onEdit={() => { editing.current = 'team' }} onSave={input => void save('team', input)} />
      : reports.team ? <ReadReport report={reports.team} place={place} /> : <p className="sw-rp-empty-text">게시된 팀 보고가 없습니다.</p>)}
    {reports && mode === 'submissions' && <div className="sw-rp-submissions">
      <div className="sw-page-progress">
        <p><strong>{total}명 중 {submitted.length}명 제출</strong><span>{total ? Math.round(submitted.length / total * 100) : 0}%</span></p>
        <div className="sw-progress-track"><i style={{ width: `${total ? submitted.length / total * 100 : 0}%` }} /></div>
      </div>
      <ul>
        {submitted.map(item => {
          const report = reports.submissions.find(row => row.userId === item.userId)
          // 같은 팀은 내용을 펼쳐 봅니다(내용을 받지 못한 경우만 제출 여부만 보임).
          return report ? <li key={item.userId}><details>
            <summary><span className="sw-avatar" aria-hidden="true">{item.name.trim().charAt(0)}</span><b>{item.name}</b>
              <span className="sw-rp-badge is-stage-3">제출</span><ChevronDown size={16} className="sw-rp-chevron" /></summary>
            <ReadReport report={report} place={place} />
          </details></li> : <li key={item.userId}><div className="sw-rp-member">
            <span className="sw-avatar" aria-hidden="true">{item.name.trim().charAt(0)}</span><b>{item.name}</b>
            <span className="sw-rp-badge is-stage-3">제출</span>
          </div></li>
        })}
        {unsubmitted.map(member => <li key={member.id} className="is-missing"><div className="sw-rp-member">
          <span className="sw-avatar" aria-hidden="true">{member.name.trim().charAt(0)}</span><b>{member.name}</b>
          <span className="sw-rp-badge is-stage-0">미제출</span>
        </div></li>)}
      </ul>
    </div>}
    {/* 아래 한 줄: 왼쪽 휴지통, 오른쪽 수정·저장·제출(업무 상세와 같은 자리, 2026-12-23) (2026-12-21 사용자 요청: 위 도구막대가 복잡). */}
    {reports && (formShown || mineSubmitted) && <footer className="sw-rp-foot">
      {mode === 'personal' && !readOnly && reports.personal && !revisingMine && <button type="button" className="sw-danger sw-delete-ghost sw-rp-trash" aria-label="삭제" title="삭제" disabled={busy} onClick={() => setAsking(true)}><Trash2 size={18} aria-hidden="true" /></button>}
      <div className="sw-rp-foot-end">
        {feedback && <span role="status" className="sw-rp-saved-text"><Check size={14} />{feedback.replace('저장했습니다.', '저장했어요')}</span>}
        {mineSubmitted && !revising && <>
          <button type="button" className="sw-primary sw-rp-save" disabled={busy} onClick={() => { setFeedback(''); setRevising(true) }}>수정</button>
        </>}
        {revisingMine && <>
          <button type="button" className="sw-secondary sw-rp-save" disabled={busy} onClick={() => leaveSafely(() => { editing.current = null; setRevising(false) })}>취소</button>
          <button type="submit" form={formId} value="submit" className="sw-primary sw-rp-save" disabled={busy}>저장</button>
        </>}
        {formShown && !revisingMine && <>
          <button type="submit" form={formId} value="draft" className="sw-secondary sw-rp-save" disabled={busy}>초안 저장</button>
          <button type="submit" form={formId} value="submit" className="sw-primary sw-rp-save" disabled={busy}>{mode === 'team' ? '팀 보고 게시' : '보고 제출'}</button>
        </>}
      </div>
    </footer>}
    {leave && <ConfirmPopup title={revisingMine ? '고친 내용을 저장할까요?' : '초안으로 저장할까요?'} text={`저장하지 않으면 지금 ${revisingMine ? '고친' : '쓴'} 내용이 사라져요.`} action={revisingMine ? '저장' : '초안 저장'}
      other={{ label: '아니오', run: () => answerLeave('discard') }} cancel={() => answerLeave('stay')} confirm={() => answerLeave('save')} />}
    {asking && <ConfirmPopup title="보고를 지울까요?" name={`${koreanDay(week, false)} 주 보고`} text={mineSubmitted ? '되살릴 수 없고, 제출 현황에 미제출로 바뀌어요.' : '쓴 내용이 모두 지워지고 되살릴 수 없어요.'} action="삭제" tone="danger"
      cancel={() => setAsking(false)} confirm={() => void removeMine()} />}
  </section>
}
