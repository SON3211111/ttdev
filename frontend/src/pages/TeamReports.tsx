import { useEffect, useState, type FormEvent } from 'react'
import { teamGet, teamWrite, withTeam, type TeamUser } from '../api/team'
import type { TeamMember } from '../api/team'
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, Plus, Target, Trophy } from 'lucide-react'
import { DateStepper, FieldCard, ReadField } from '../components/ReportParts'
import { koreanDay } from '../components/report-dates'

type ReportWork = { id: number; title: string; startDate: string; dueDate: string }
type WorkSummary = { completed: ReportWork[]; upcoming: ReportWork[] }
type Report = {
  userId: number; name: string; accomplishments: string; issues: string; nextPlan: string
  submittedAt: string | null; work: WorkSummary | null
}
type Reports = WorkSummary & { personal: Report | null; team: Report | null; submissions: Report[] }
// 회사 주간보고 양식(2026-12-10): 금주·차주 두 칸. 업무마다 ‘- 업무명 (진행률)’ 한 줄과 아래에 한두 줄 설명.
// 이슈·지원 요청은 있을 때만 펼쳐 씁니다. 저장 칸(accomplishments·nextPlan·issues)은 그대로입니다.
const fields = { accomplishments: '금주', nextPlan: '차주', issues: '이슈·지원 요청' } as const
const fieldKeys = Object.keys(fields) as (keyof typeof fields)[]
const icons = { accomplishments: <Trophy size={17} />, issues: <AlertTriangle size={17} />, nextPlan: <Target size={17} /> }
const hints = {
  accomplishments: '- 업무명 (75% 완성)\n이번 주에 한 일을 한두 줄로 적어 주세요.',
  issues: '막힌 일이나 도움이 필요한 일을 적어 주세요.',
  nextPlan: '- 다음 주에 할 일\n무엇을 어떻게 할지 한두 줄로 적어 주세요.',
}
// 처음 쓰는 보고는 캘린더 업무로 초안을 채웁니다(지우고 고쳐 쓰면 됩니다).
function draftFrom(work: WorkSummary | null) {
  if (!work) return { accomplishments: '', nextPlan: '', issues: '' }
  return { accomplishments: work.completed.map(item => `- ${item.title} (완료)`).join('\n'),
    nextPlan: work.upcoming.map(item => `- ${item.title}`).join('\n'), issues: '' }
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

function ReadReport({ report }: { report: Report }) {
  return <>
    <div className="sw-rp-form">{fieldKeys.filter(field => field !== 'issues' || report.issues).map(field => <ReadField key={field} icon={icons[field]} title={fields[field]} value={report[field]} />)}</div>
    {report.work && <Summary work={report.work} />}
  </>
}

function ReportForm({ report, work = null, publishLabel, busy, onSave }: {
  report: Report | null; work?: WorkSummary | null; publishLabel: string; busy: boolean
  onSave: (input: object) => void
}) {
  const [withIssues, setWithIssues] = useState(!!report?.issues)
  if (report?.submittedAt) return <ReadReport report={report} />
  const initial = report ?? draftFrom(work)
  return <form className="sw-rp-form" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    onSave({ ...Object.fromEntries(new FormData(event.currentTarget)), submit: submitter?.value === 'submit' })
  }}>
    {!report && work && (work.completed.length + work.upcoming.length > 0) && <p className="sw-rp-help">캘린더의 이번 주 완료 업무와 다음 주 예정 업무로 초안을 채웠어요. 진행률과 설명을 덧붙여 주세요.</p>}
    {fieldKeys.filter(field => field !== 'issues' || withIssues).map(field => <FieldCard key={field} icon={icons[field]} title={fields[field]} hint={hints[field]} name={field} defaultValue={initial[field] ?? ''} />)}
    {!withIssues && <button type="button" className="sw-rp-add" onClick={() => setWithIssues(true)}><Plus size={15} />이슈·지원 요청 추가</button>}
    <div className="sw-rp-actions">
      <span>{report ? '저장된 초안이 있습니다.' : '초안으로 저장해 두었다가 다 쓰면 제출합니다.'}</span>
      <button type="submit" className="sw-secondary" value="draft" disabled={busy}>초안 저장</button>
      <button type="submit" className="sw-primary" value="submit" disabled={busy}>{publishLabel}</button>
    </div>
  </form>
}

// 관리자는 teamId로 고른 팀의 게시된 팀 보고만 읽습니다.
export default function TeamReports({ user, members, teamId, readOnly = false, initialWeek }: { user: TeamUser; members: TeamMember[]; teamId?: number; readOnly?: boolean; initialWeek?: string }) {
  const [week, setWeek] = useState(() => initialWeek ?? currentWeek())
  const [mode, setMode] = useState<'personal' | 'team' | 'submissions'>(readOnly || initialWeek ? 'team' : 'personal')
  const [reports, setReports] = useState<Reports>()
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const lead = !readOnly && user.role === 'LEAD'
  const canReadSubmissions = lead || user.isAdmin

  useEffect(() => {
    const controller = new AbortController()
    teamGet<Reports>(withTeam('reports/' + week, teamId), controller.signal).then(setReports).catch(error => {
      if (!controller.signal.aborted) setError(error.message)
    })
    return () => controller.abort()
  }, [week, teamId])

  async function save(kind: 'personal' | 'team', input: object) {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await teamWrite('reports/' + week + '/' + kind, 'PUT', input)
      setReports(await teamGet<Reports>('reports/' + week))
      setFeedback('저장했습니다.')
    } catch (error) {
      setError(error instanceof Error ? error.message : '보고서를 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const unsubmitted = reports ? members.filter(member => !reports.submissions.some(report => report.userId === member.id)) : []
  const total = reports ? reports.submissions.length + unsubmitted.length : 0
  const shown = mode === 'personal' ? reports?.personal : mode === 'team' ? reports?.team : null
  const badge = mode === 'submissions' ? null : !shown ? '미작성' : shown.submittedAt ? (mode === 'team' ? '게시됨' : '제출됨') : '작성 중'

  return <section className="sw-rp" aria-labelledby="ttech-report-title">
    <header className="sw-rp-head">
      <div>
        <h2 id="ttech-report-title">주간보고</h2>
        <p className="sw-rp-intro">이번 주에 한 일을 각자 보고합니다. 팀장은 제출 현황을 보고 팀 보고를 게시합니다.</p>
        <DateStepper label="보고 주간(월요일)" value={week} step={7} unit="주" disabled={busy} current={currentWeek()} onChange={value => {
          setReports(undefined)
          setError('')
          setFeedback('')
          // 날짜 칸에서 다른 요일을 골라도 그 주 월요일로 맞춥니다.
          setWeek(offsetDay(value, -((new Date(value).getUTCDay() + 6) % 7)))
        }}>{koreanDay(week, false)} ~ {koreanDay(offsetDay(week, 6), false).replace(/^\d+년 /, '')}</DateStepper>
      </div>
      {badge && reports && <span className={`sw-rp-badge ${shown?.submittedAt ? 'is-stage-3' : shown ? 'is-stage-1' : 'is-stage-0'}`}>{badge}</span>}
    </header>
    <div className="sw-rp-tabs" role="group" aria-label="보고 종류">
      {!readOnly && <button type="button" disabled={busy} aria-pressed={mode === 'personal'} onClick={() => setMode('personal')}>내 보고</button>}
      <button type="button" disabled={busy} aria-pressed={mode === 'team'} onClick={() => setMode('team')}>팀 보고</button>
      {canReadSubmissions && <button type="button" disabled={busy} aria-pressed={mode === 'submissions'} onClick={() => setMode('submissions')}>제출 현황{reports && <small>{reports.submissions.length}/{total}</small>}</button>}
    </div>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {feedback && <p role="status" className="sw-rp-saved">{feedback}</p>}
    {!reports && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {reports && mode === 'personal' && <>
      {!reports.personal?.submittedAt && <Summary work={reports} />}
      <ReportForm key={week + '/personal'} report={reports.personal} work={reports} publishLabel="보고 제출" busy={busy} onSave={input => void save('personal', input)} />
    </>}
    {reports && mode === 'team' && (lead
      ? <ReportForm key={week + '/team'} report={reports.team} publishLabel="팀 보고 게시" busy={busy} onSave={input => void save('team', input)} />
      : reports.team ? <ReadReport report={reports.team} /> : <p className="sw-rp-empty-text">게시된 팀 보고가 없습니다.</p>)}
    {reports && mode === 'submissions' && canReadSubmissions && <div className="sw-rp-submissions">
      <div className="sw-page-progress">
        <p><strong>{total}명 중 {reports.submissions.length}명 제출{reports.submissions.some(report => report.issues?.trim()) && <small className="sw-rp-issue-count"> · 이슈 {reports.submissions.filter(report => report.issues?.trim()).length}명</small>}</strong><span>{total ? Math.round(reports.submissions.length / total * 100) : 0}%</span></p>
        <div className="sw-progress-track"><i style={{ width: `${total ? reports.submissions.length / total * 100 : 0}%` }} /></div>
      </div>
      <ul>
        {reports.submissions.map(report => <li key={report.userId}><details>
          <summary><span className="sw-avatar" aria-hidden="true">{report.name.trim().charAt(0)}</span><b>{report.name}</b>
            {report.issues?.trim() && <span className="sw-rp-badge is-issue" title="이슈·지원 요청을 적었습니다"><AlertTriangle size={12} />이슈 있음</span>}<span className="sw-rp-badge is-stage-3">제출</span><ChevronDown size={16} className="sw-rp-chevron" /></summary>
          <ReadReport report={report} />
        </details></li>)}
        {unsubmitted.map(member => <li key={member.id} className="is-missing"><div className="sw-rp-member">
          <span className="sw-avatar" aria-hidden="true">{member.name.trim().charAt(0)}</span><b>{member.name}</b>
          <span className="sw-rp-badge is-stage-0">미제출</span>
        </div></li>)}
      </ul>
    </div>}
  </section>
}
