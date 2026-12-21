import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { teamGet, teamWrite, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import type { TeamMember } from '../api/team'
import { canGoBack } from '../navigation'
import { ArrowLeft, CalendarClock, Check, CheckCircle2, ChevronDown, Plus, Search, Target, Trophy, X } from 'lucide-react'
import { DatePick, EditConflictNotice, FieldCard, ReadField } from '../components/ReportParts'
import { ApiRequestError } from '../api/request'
import { koreanDay } from '../components/report-dates'

type ReportWork = { id: number; title: string; startDate: string; dueDate: string }
type WorkSummary = { completed: ReportWork[]; upcoming: ReportWork[] }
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
function Summary({ work }: { work: WorkSummary }) {
  return <div className="sw-rp-summary">
    {([['완료 업무', work.completed, 'done', <CheckCircle2 size={17} />], ['다음 주 예정', work.upcoming, 'next', <CalendarClock size={17} />]] as const).map(([label, items, tone, icon]) =>
      <section key={label} className={`is-${tone}`}>
        <h4>{icon}{label}<span>{items.length}건</span></h4>
        {items.length ? <ul>{items.map(item => <li key={item.id}><b>{item.title}</b><small>{shortDay(item.dueDate)}</small></li>)}</ul> : <p className="sw-rp-empty-text">업무가 없습니다.</p>}
      </section>)}
  </div>
}

// 완료 업무·다음 주 예정을 직접 고르는 상자(2026-12-21 사용자 요청). 고른 업무는 목록으로 보이고 ×로 빼며,
// '업무 선택'을 누르면 고를 수 있는 내 업무(완료 = 내 완료 업무 전부, 예정 = 내 미완료 업무 전부)가 검색과 함께 열린다.
function WorkPickBox({ formId, name, label, tone, icon, choices, initial, onEdit }: {
  formId: string; name: string; label: string; tone: 'done' | 'next'; icon: ReactNode; choices: ReportWork[]; initial: ReportWork[]; onEdit: () => void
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
    {picked.length ? <ul>{picked.map(item => <li key={item.id}><b>{item.title}</b><small>{shortDay(item.dueDate)}</small>
      <button type="button" className="sw-rp-pick-remove" aria-label={`${item.title} 빼기`} title="빼기" onClick={() => toggle(item.id)}><X size={13} aria-hidden="true" /></button></li>)}</ul>
      : <p className="sw-rp-empty-text">고른 업무가 없습니다.</p>}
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
  </section>
}

// 보고서 화면 정리(2026-12-21): 두 칸 본문. 왼쪽 금주·차주, 오른쪽 캘린더에서 모은 완료·예정 업무.
function ReadReport({ report }: { report: Report }) {
  return <div className="sw-rp-body">
    <div className="sw-rp-main">{fieldKeys.map(field => <ReadField key={field} icon={icons[field]} title={fields[field]} value={report[field]} />)}</div>
    {report.work && <aside className="sw-rp-side"><Summary work={report.work} /></aside>}
  </div>
}

// 저장 단추는 위 도구막대에 있고 form 속성으로 이 양식을 보냅니다.
function ReportForm({ formId, report, work = null, choices, onSave, onEdit }: {
  formId: string; report: Report | null; work?: WorkSummary | null; choices?: WorkSummary
  onSave: (input: object) => void; onEdit: () => void
}) {
  if (report?.submittedAt) return <ReadReport report={report} />
  const initial = report ?? draftFrom(work)
  return <div className="sw-rp-body">
    <form id={formId} className="sw-rp-main" onChange={onEdit} onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      const data = new FormData(event.currentTarget)
      onSave({ accomplishments: data.get('accomplishments'), nextPlan: data.get('nextPlan'), issues: data.get('issues'), submit: submitter?.value === 'submit',
        // 고른 완료·예정 업무(내 보고만). 숨은 칸은 오른쪽 상자에 있고 form 속성으로 이 양식에 붙는다.
        ...(choices && { completedIds: data.getAll('completedIds').map(Number), upcomingIds: data.getAll('upcomingIds').map(Number) }) })
    }}>
      {fieldKeys.map(field => <FieldCard key={field} icon={icons[field]} title={fields[field]} hint={hints[field]} name={field} defaultValue={initial[field] ?? ''} />)}
      <input type="hidden" name="issues" value={report?.issues ?? ''} />
    </form>
    {work && <aside className="sw-rp-side">
      {choices ? <div className="sw-rp-summary">
        <WorkPickBox formId={formId} name="completedIds" label="완료 업무" tone="done" icon={<CheckCircle2 size={17} />} choices={choices.completed} initial={work.completed} onEdit={onEdit} />
        <WorkPickBox formId={formId} name="upcomingIds" label="다음 주 예정" tone="next" icon={<CalendarClock size={17} />} choices={choices.upcoming} initial={work.upcoming} onEdit={onEdit} />
      </div> : <Summary work={work} />}
      {!report && (work.completed.length + work.upcoming.length > 0) && <p className="sw-rp-help">이 업무들로 초안을 채웠어요. 진행률과 설명을 덧붙여 주세요.</p>}
    </aside>}
  </div>
}

// 관리자는 teamId로 고른 팀의 게시된 팀 보고만 읽습니다.
export default function TeamReports({ members, teamId, readOnly = false, initialWeek, onBack }: {
  members: TeamMember[]; teamId?: number; readOnly?: boolean; initialWeek?: string; onBack?: () => void
}) {
  const [week, setWeek] = useState(() => initialWeek ?? currentWeek())
  // 목록에서 들어오면 내 보고부터 봅니다. 다른 팀 조회(관리자)는 팀 보고부터.
  const [mode, setMode] = useState<'personal' | 'team' | 'submissions'>(readOnly ? 'team' : 'personal')
  const [reports, setReports] = useState<Reports>()
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<ReportKind | null>(null)
  const [reloadCount, setReloadCount] = useState(0)
  const editing = useRef<ReportKind | null>(null)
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
      setConflict(null)
      setFeedback('저장했습니다.')
    } catch (error) {
      if (error instanceof ApiRequestError && ['EDIT_CONFLICT', 'REPORT_SUBMITTED'].includes(error.code ?? '')) setConflict(kind)
      else setError(error instanceof Error ? error.message : '보고서를 저장하지 못했습니다.')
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
    editing.current = null
    setMode(value)
  }

  const submitted = reports ? reports.submittedBy ?? reports.submissions.map(({ userId, name, submittedAt }) => ({ userId, name, submittedAt: submittedAt ?? '' })) : []
  const unsubmitted = reports ? members.filter(member => !submitted.some(report => report.userId === member.id)) : []
  const total = submitted.length + unsubmitted.length
  const shown = mode === 'personal' ? reports?.personal : mode === 'team' ? reports?.team : null
  const badge = mode === 'submissions' ? null : !shown ? '미작성' : shown.submittedAt ? (mode === 'team' ? '게시됨' : '제출됨') : '작성 중'

  const backLabel = canGoBack() ? '뒤로' : '목록'
  // 지금 탭에 고칠 수 있는 양식이 보이면 도구막대에 초안 저장·제출 단추를 둡니다.
  const formShown = !!reports && !readOnly && ((mode === 'personal' && !reports.personal?.submittedAt) || (mode === 'team' && lead && !reports.team?.submittedAt))
  const formId = 'report-form-' + mode

  return <section className="sw-rp sw-rp-detail" aria-labelledby="ttech-report-title">
    <header className="sw-rp-bar">
      <h2 id="ttech-report-title">주간보고</h2>
        <DatePick label="보고 주간(월요일)" value={week} disabled={busy} onChange={value => {
          const monday = offsetDay(value, -((new Date(value).getUTCDay() + 6) % 7))
          if (monday === week) return
          operation.current++
          editing.current = null
          versions.current = undefined
          setReports(undefined)
          setError('')
          setFeedback('')
          setConflict(null)
          // 날짜 칸에서 다른 요일을 골라도 그 주 월요일로 맞춥니다.
          setWeek(monday)
        }}>{koreanDay(week, false)} ~ {koreanDay(offsetDay(week, 6), false).replace(/^\d+년 /, '')}</DatePick>
      <div className="sw-rp-tabs" role="group" aria-label="보고 종류">
        {!readOnly && <button type="button" disabled={busy} aria-pressed={mode === 'personal'} onClick={() => changeMode('personal')}>내 보고</button>}
        <button type="button" disabled={busy} aria-pressed={mode === 'team'} onClick={() => changeMode('team')}>팀 보고</button>
        <button type="button" disabled={busy} aria-pressed={mode === 'submissions'} onClick={() => changeMode('submissions')}>제출 현황{reports && <small>{submitted.length}/{total}</small>}</button>
      </div>
      <div className="sw-rp-bar-end">
        {badge && reports && <span className={`sw-rp-badge ${shown?.submittedAt ? 'is-stage-3' : shown ? 'is-stage-1' : 'is-stage-0'}`}>{badge}</span>}
      </div>
    </header>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {conflict && mode === conflict && <EditConflictNotice busy={busy} onReload={() => void reload()} />}
    {!reports && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {reports && mode === 'personal' && <ReportForm key={`${week}/personal/${reloadCount}`} formId={formId} report={reports.personal} work={reports} choices={reports.choices} onEdit={() => { editing.current = 'personal' }} onSave={input => void save('personal', input)} />}
    {reports && mode === 'team' && (lead
      ? <ReportForm key={`${week}/team/${reloadCount}`} formId={formId} report={reports.team} onEdit={() => { editing.current = 'team' }} onSave={input => void save('team', input)} />
      : reports.team ? <ReadReport report={reports.team} /> : <p className="sw-rp-empty-text">게시된 팀 보고가 없습니다.</p>)}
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
            <ReadReport report={report} />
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
    {/* 아래 한 줄: '← 목록'과 저장·제출(2026-12-21 사용자 요청: 위 도구막대가 복잡). */}
    {reports && (onBack || formShown) && <footer className="sw-rp-foot">
      {onBack && <button type="button" className="sw-secondary sw-rp-foot-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />{backLabel}</button>}
      <div className="sw-rp-foot-end">
        {feedback && <span role="status" className="sw-rp-saved-text"><Check size={14} />{feedback.replace('저장했습니다.', '저장했어요')}</span>}
        {formShown && <>
          <button type="submit" form={formId} value="draft" className="sw-secondary sw-rp-save" disabled={busy}>초안 저장</button>
          <button type="submit" form={formId} value="submit" className="sw-primary sw-rp-save" disabled={busy}>{mode === 'team' ? '팀 보고 게시' : '보고 제출'}</button>
        </>}
      </div>
    </footer>}
  </section>
}
