import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { canViewAll, teamGet, teamWrite, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import type { TeamMember, TeamName, TeamUser } from '../api/team'
import { leaveSafely, type Leave } from '../navigation'
import { useLeaveGuard } from '../components/use-leave-guard'
import { BadgeCheck, Check, Building2, CheckSquare, ChevronDown, ChevronRight, Files, NotebookPen, Plus, Search, Target, Trash2, Trophy, UserRound, X } from 'lucide-react'
import ConfirmPopup from '../components/ConfirmPopup'
import { DatePick, EditConflictNotice, FieldCard, ReadField, ShareIcons } from '../components/ReportParts'
import { ApiRequestError } from '../api/request'
import { koreanDay } from '../components/report-dates'
import ReportMerge from '../components/ReportMerge'
import { mergeAll, type MergeSource } from '../components/report-merge'
import { askConfirm } from '../components/ask-confirm'
import ReportScope from '../components/ReportScope'
import ReportWorkLink, { type ReportPlace } from '../components/ReportWorkLink'

// company는 2026-12-30부터. 그 전에 저장한 보고의 업무에는 없다.
type ReportWork = { id: number; title: string; company?: string | null; notes?: string | null; meetingNotes?: string[]; status?: string; startDate: string; dueDate: string }
// completed는 금주에, upcoming은 차주에 넣은 업무(2026-12-30, 전에는 완료 업무·다음 주 예정). 메모(note)는 업무 상자에 직접 쓴 글(2026-12-23). 예전 보고에는 없다.
type WorkSummary = { completed: ReportWork[]; upcoming: ReportWork[]; completedNote?: string; upcomingNote?: string }
type Report = {
  userId: number; name: string; accomplishments: string; issues: string; nextPlan: string
  submittedAt: string | null; work: WorkSummary | null; version: string
}
type Reports = WorkSummary & { choices?: WorkSummary; personal: Report | null; team: Report | null; submissions: Report[]; }
type ReportKind = 'personal' | 'team' | 'company'
// 팀별 제출 현황과 종합 보고(2026-12-30). report는 결재 권한이 있거나(작성 중 포함) 주간보고 조회 권한이 있으면(결재된 것만) 온다.
type CompanyReport = { name: string; accomplishments: string; nextPlan: string; approvedAt: string | null; approvedBy: string | null; version: string }
type Company = { canApprove: boolean; canRead: boolean; approvedAt: string | null; report: CompanyReport | null
  teams: { id: number; name: string; submittedAt: string | null; report: { name: string; accomplishments: string; nextPlan: string } | null }[] }
// person·otherTeam은 목록에서 이름을 눌러 읽는 다른 사람·다른 팀의 보고(id). 주소의 show=user-3, team-5.
// 화면은 둘(2026-12-30 사용자 결정): 우리 팀(people) = 팀원 보고 + 그것을 합친 팀 보고, 전체 팀(teams) = 팀 보고 + 그것을 합친 종합 보고.
// personal·team·company는 거기서 줄을 눌러 들어가는 쓰기·읽기 화면이다. 주소의 show와 같다(personal만 mine).
type Mode = 'personal' | 'people' | 'team' | 'teams' | 'company'
const plainName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
const approvedText = (at: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at))
const reportVersions = (reports: Reports) => ({ personal: reports.personal?.version ?? null, team: reports.team?.version ?? null })
// 회사 주간보고 양식(2026-12-10): 금주·차주 두 칸. 업무마다 업무명 한 줄과 아래에 설명. 진행률은 사람이 적는다(2026-12-30).
// 이슈·지원 요청 칸은 뺐습니다(사용자 결정 2026-12-10). 저장 칸 issues는 남아 있고, 예전에 적은 값은 저장할 때 그대로 보냅니다.
const fields = { accomplishments: '금주', nextPlan: '차주' } as const
const fieldKeys = Object.keys(fields) as (keyof typeof fields)[]
const icons = { accomplishments: <Trophy size={17} />, nextPlan: <Target size={17} /> }
const hints = {
  accomplishments: '업무명 (90% 완성)\n이번 주에 한 일, 특이사항, 애로사항을 적어 주세요.',
  nextPlan: '다음 주에 할 일\n무엇을 어떻게 할지 한두 줄로 적어 주세요.',
}
// 업무 하나를 '업체 업무명' 한 줄과 설명 몇 줄로 만든다. 설명은 업무의 '내용'과 그 주 회의록에서 그 업무를 말한 줄이며, 새로 지어 쓰지 않는다.
// 문장마다 한 줄로 나누고 글머리·꾸밈 기호와 끝 마침표를 뗀다. 진행률은 사람이 적는다(2026-12-30 사용자 결정).
const nameOf = (item: ReportWork) => item.company && !item.title.includes(item.company) ? `${item.company} ${item.title}` : item.title
function detailLines(item: ReportWork) {
  const sentences = [...(item.notes ?? '').split('\n'), ...item.meetingNotes ?? []]
    .map(line => line.trim().replace(/^(?:[-•·*]|#{1,3}|\d+[.)])\s+/u, '').replace(/\*\*|`/gu, ''))
    .flatMap(line => line.split(/(?<=[가-힣)]\.)\s+/u)).map(line => line.replace(/([가-힣)])\.$/u, '$1').trim()).filter(Boolean)
  return [...new Set(sentences)].slice(0, 10)
}
// 업무를 고르면 금주·차주 글에 그 업무를 더하고(업무 사이는 한 줄 띄움), 빼면 지운다(2026-12-30 사용자 요청).
// 이미 적힌 업무는 더하지 않고, 사람이 고치거나 덧붙인 업무는 지우지 않는다. 두 칸에 다 넣으면 다른 칸(other)에 이미 있는 설명은 되풀이하지 않는다.
function syncLines(text: string, item: ReportWork, added: boolean, other: string) {
  const name = nameOf(item), details = detailLines(item), current = text.split('\n')
  if (added) {
    if (current.some(line => [name, item.title].some(value => line.replace(/^-\s*/u, '').startsWith(value)))) return text
    const used = other.split('\n')
    return [...(text.trim() ? [text.trimEnd(), ''] : []), name, ...details.filter(line => !used.includes(line))].join('\n')
  }
  const start = current.indexOf(name)
  if (start < 0) return text
  const blank = current.findIndex((line, index) => index > start && !line.trim())
  const end = blank < 0 ? current.length : blank
  if (current.slice(start + 1, end).some(line => !details.includes(line))) return text
  return [current.slice(0, start).join('\n').trimEnd(), current.slice(end).join('\n').trim()].filter(Boolean).join('\n\n')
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

const places = [['completed', '금주', 'accomplishments'], ['upcoming', '차주', 'nextPlan']] as const
const notesOf = (work: WorkSummary) => [work.completedNote, work.upcomingNote].filter(Boolean).join('\n')

// 회의록과 같은 속성 목록(2026-12-30 사용자 요청): 왼쪽 회색 이름표, 오른쪽 값.
function Props({ author, team, read, children }: { author?: string; team?: string | null; read?: boolean; children?: ReactNode }) {
  return <section className={'sw-rp-box sw-rp-top sw-rp-props' + (read ? ' is-read' : '')} aria-label="보고 정보">
    {author && <div className="sw-rp-prop"><span className="sw-rp-prop-key"><UserRound size={15} aria-hidden="true" />작성자</span><span className="sw-rp-prop-value">{plainName(author)}</span></div>}
    {team && <div className="sw-rp-prop"><span className="sw-rp-prop-key"><Building2 size={15} aria-hidden="true" />소속</span><span className="sw-rp-prop-value">{team}</span></div>}
    {children}
  </section>
}
function PropRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return <div className="sw-rp-prop"><span className="sw-rp-prop-key">{icon}{label}</span>{children}</div>
}
const workIcon = <CheckSquare size={15} aria-hidden="true" />

// 업무 고르기(2026-12-30): 회의록의 '다룬 업무'처럼 고른 업무는 칩으로 보이고, 목록에서 업무마다 금주·차주 중 어디에 넣을지 누른다(둘 다도 됨).
// 누르면 보고 글에도 업무명과 내용이 적힌다. 자동으로 넣지는 않는다(사용자 결정). 이번 주·다음 주 업무(nearby)가 목록 위에 온다.
function WorkPicker({ formId, choices, initial, nearby, place, onEdit, onPick }: {
  place: ReportPlace; formId: string; choices: ReportWork[]; initial: WorkSummary | null; nearby: number[]; onEdit: () => void
  onPick: (item: ReportWork, field: keyof typeof fields, added: boolean) => void
}) {
  const known = (items: ReportWork[] = []) => items.map(item => item.id).filter(id => choices.some(item => item.id === id))
  const [picked, setPicked] = useState(() => ({ completed: known(initial?.completed), upcoming: known(initial?.upcoming) }))
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const toggle = (item: ReportWork, [key, , field]: typeof places[number]) => {
    const has = picked[key].includes(item.id)
    onPick(item, field, !has)
    setPicked({ ...picked, [key]: has ? picked[key].filter(id => id !== item.id) : [...picked[key], item.id] })
    onEdit()
  }
  const remove = (item: ReportWork) => {
    for (const [key, , field] of places) if (picked[key].includes(item.id)) onPick(item, field, false)
    setPicked({ completed: picked.completed.filter(id => id !== item.id), upcoming: picked.upcoming.filter(id => id !== item.id) })
    onEdit()
  }
  const word = search.trim()
  const shown = choices.filter(item => !word || item.title.includes(word) || !!item.company?.includes(word))
    .sort((left, right) => Number(nearby.includes(right.id)) - Number(nearby.includes(left.id)))
  const chosen = choices.filter(item => picked.completed.includes(item.id) || picked.upcoming.includes(item.id))
  return <div className="sw-rp-works" ref={box}>
    <ul className="sw-collab-chips sw-rp-work-chips">
      {chosen.map(item => <li key={item.id}><ReportWorkLink id={item.id} place={place}><b title={item.title}>{item.title}</b></ReportWorkLink>
        <PlaceTags item={item} work={{ completed: chosen.filter(row => picked.completed.includes(row.id)), upcoming: chosen.filter(row => picked.upcoming.includes(row.id)) }} />
        <button type="button" aria-label={`${item.title} 빼기`} title="빼기" onClick={() => remove(item)}><X size={12} aria-hidden="true" /></button></li>)}
      <li className="sw-collab-add-item"><button type="button" className="sw-collab-add" aria-expanded={open} onClick={() => setOpen(state => !state)}>
        {open ? '닫기' : <><Plus size={13} aria-hidden="true" />{chosen.length ? '추가' : '업무 선택'}</>}</button></li>
    </ul>
    {picked.completed.map(id => <input key={id} type="hidden" form={formId} name="completedIds" value={id} />)}
    {picked.upcoming.map(id => <input key={id} type="hidden" form={formId} name="upcomingIds" value={id} />)}
    {open && <div className="sw-collab-panel" role="dialog" aria-label="업무 고르기">
      <span className="sw-input-icon"><Search size={15} aria-hidden="true" />
        <input autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="업무명·업체로 찾기" aria-label="업무 찾기" /></span>
      {!choices.length ? <p className="sw-hint">고를 수 있는 업무가 없습니다.</p> : !shown.length ? <p className="sw-hint">맞는 업무가 없어요.</p>
        : <ul className="sw-collab-list sw-rp-place-list">{shown.map(item => <li key={item.id}>
          <span><b title={item.title}>{item.title}</b><small>{[item.company, item.status === 'DONE' ? '완료' : item.status === 'WAITING' ? '대기' : '진행 중', '~' + shortDay(item.dueDate)].filter(Boolean).join(' · ')}</small></span>
          <span className="sw-rp-places" role="group" aria-label={`${item.title} 넣을 곳`}>
            {places.map(entry => <button key={entry[0]} type="button" className={'is-' + entry[0]} aria-pressed={picked[entry[0]].includes(item.id)} onClick={() => toggle(item, entry)}>{entry[1]}</button>)}
          </span>
        </li>)}</ul>}
    </div>}
  </div>
}

function PlaceTags({ item, work }: { item: ReportWork; work: WorkSummary }) {
  return <span className="sw-rp-places">{places.filter(([key]) => work[key].some(row => row.id === item.id)).map(([key, label]) => <em key={key} className={'is-' + key}>{label}</em>)}</span>
}

// 읽는 화면. 제출 현황에서 펼친 보고도 같은 모양이다. '전에 따로 적은 내용'은 2026-12-30 전에 업무 상자에 직접 쓴 글.
function ReadReport({ report, author, team, place, approval }: { approval?: string; report: Pick<Report, 'accomplishments' | 'nextPlan'> & { work?: WorkSummary | null }; author?: string; team?: string | null; place: ReportPlace }) {
  const items = report.work ? [...new Map([...report.work.completed, ...report.work.upcoming].map(item => [item.id, item])).values()] : []
  const note = report.work && notesOf(report.work)
  return <div className="sw-rp-body">
    <Props author={author} team={team} read>
      {report.work && <PropRow icon={workIcon} label="업무">{items.length ? <ul className="sw-collab-chips sw-rp-work-chips">{items.map(item => <li key={item.id}><ReportWorkLink id={item.id} place={place}><b title={item.title}>{item.title}</b></ReportWorkLink><PlaceTags item={item} work={report.work!} /></li>)}</ul>
        : <span className="sw-rp-prop-value">—</span>}</PropRow>}
      {approval && <PropRow icon={<BadgeCheck size={15} aria-hidden="true" />} label="결재"><span className="sw-rp-prop-value">{approval}</span></PropRow>}
    </Props>
    <div className="sw-rp-main">{fieldKeys.map(field => <ReadField key={field} icon={icons[field]} title={fields[field]} value={report[field]} />)}
      {note && <ReadField icon={<NotebookPen size={17} />} title="전에 따로 적은 내용" value={note} />}</div>
  </div>
}

// 제출 현황: 위에 몇 중 몇이 냈는지, 아래에 이름. 낸 줄은 펼쳐서 내용을 읽는다(볼 수 없는 내용은 제출 여부만).
function Status({ unit, done, total, merged, children }: { /** 아래에 두는 합친 보고 줄 */ merged: ReactNode; unit: string; done: number; total: number; children: ReactNode }) {
  const rate = total ? done / total * 100 : 0
  return <div className="sw-rp-submissions">
    <div className="sw-page-progress">
      <p><strong>{total}{unit} 중 {done}{unit} 제출</strong><span>{Math.round(rate)}%</span></p>
      <div className="sw-progress-track"><i style={{ width: `${rate}%` }} /></div>
    </div>
    <ul>{children}</ul>
    <div className="sw-rp-merged"><p>{unit === '명' ? '팀장이 팀원 보고를 취합한 팀 보고' : '팀 보고를 취합한 종합 보고'}</p><ul>{merged}</ul></div>
  </div>
}
// open이 있으면 줄을 눌러 그 화면으로 간다(내 보고, 팀장의 팀 보고, 결재). 없으면 그 자리에서 펼쳐 읽는다.
function StatusRow({ mark, name, state, stage = 0, open, children }: { mark: ReactNode; name: string; state: string; stage?: number; open?: () => void; children?: ReactNode }) {
  const head = <><span className="sw-avatar" aria-hidden="true">{mark}</span><b>{name}</b><span className={open && !stage ? 'sw-rp-badge is-write' : `sw-rp-badge is-stage-${stage}`}>{state}</span></>
  return <li className={stage || open ? undefined : 'is-missing'}>{open ? <button type="button" className="sw-rp-member" onClick={open}>{head}<ChevronRight size={16} className="sw-rp-chevron" /></button>
    : children ? <details><summary>{head}<ChevronDown size={16} className="sw-rp-chevron" /></summary>{children}</details>
      : <div className="sw-rp-member">{head}</div>}</li>
}

// 저장 단추는 위 도구막대에 있고 form 속성으로 이 양식을 보냅니다.
function ReportForm({ formId, report, revising = false, work = null, choices, merge, maxLength = 4000, author, team, place, onSave, onEdit }: {
  place: ReportPlace
  formId: string; report: Report | null; revising?: boolean; work?: WorkSummary | null; choices?: WorkSummary; author?: string; team?: string | null
  merge?: { label: string; empty: string; missing: string[]; sources: MergeSource[] }; maxLength?: number
  onSave: (input: { accomplishments: FormDataEntryValue | null; nextPlan: FormDataEntryValue | null; submit: boolean; [key: string]: unknown }) => void; onEdit: () => void
}) {
  if (report?.submittedAt && !revising) return <ReadReport report={report} author={report.name} team={team} place={place} />
  const note = report?.work && notesOf(report.work)
  // 팀 보고·종합 보고를 처음 쓸 때는 낸 보고를 모두 합친 글로 시작한다.
  const start = report ?? (merge ? mergeAll(merge.sources, maxLength) : { accomplishments: '', nextPlan: '' })
  const write = (item: ReportWork, field: keyof typeof fields, added: boolean) => {
    const controls = (document.getElementById(formId) as HTMLFormElement | null)?.elements
    const area = controls?.namedItem(field), other = controls?.namedItem(field === 'nextPlan' ? 'accomplishments' : 'nextPlan')
    if (area instanceof HTMLTextAreaElement && other instanceof HTMLTextAreaElement) area.value = syncLines(area.value, item, added, other.value)
  }
  return <div className="sw-rp-body">
    <Props author={author} team={team}>
      {choices && work && <PropRow icon={workIcon} label="업무"><WorkPicker place={place} formId={formId} choices={[...choices.upcoming, ...choices.completed]} initial={report ? work : null} nearby={[...work.completed, ...work.upcoming].map(item => item.id)} onEdit={onEdit} onPick={write} /></PropRow>}
      {merge && <PropRow icon={<Files size={15} aria-hidden="true" />} label={merge.label}><ReportMerge formId={formId} sources={merge.sources} empty={merge.empty} missing={merge.missing} initial={start.accomplishments + '\n' + start.nextPlan} onEdit={onEdit} /></PropRow>}
    </Props>
    <form id={formId} className="sw-rp-main" onChange={onEdit} onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      const data = new FormData(event.currentTarget)
      onSave({ accomplishments: data.get('accomplishments'), nextPlan: data.get('nextPlan'), issues: data.get('issues'), submit: submitter?.value === 'submit',
        // 금주(completed)·차주(upcoming)에 넣은 업무(내 보고만). 숨은 칸은 위 업무 줄에 있고 form 속성으로 이 양식에 붙는다.
        ...(choices && { completedIds: data.getAll('completedIds').map(Number), upcomingIds: data.getAll('upcomingIds').map(Number),
          completedNote: data.get('completedNote'), upcomingNote: '' }) })
    }}>
      {fieldKeys.map(field => <FieldCard key={field} icon={icons[field]} title={fields[field]} hint={hints[field]} name={field} defaultValue={start[field]} maxLength={maxLength} />)}
      {note && <FieldCard icon={<NotebookPen size={17} />} title="전에 따로 적은 내용" hint="" name="completedNote" defaultValue={note} />}
      <input type="hidden" name="issues" value={report?.issues ?? ''} />
    </form>
  </div>
}

// 관리자는 teamId로 고른 팀의 제출된 팀 보고만 읽습니다.
export default function TeamReports({ user, members, writesTeam, teamId, teams, noTeam = false, readOnly = false, initialWeek, show, navigate }: {
  user: TeamUser; members: TeamMember[]; teamId?: number; /** 고를 수 있는 다른 팀(다른 팀 주간보고를 볼 수 있을 때만) */ teams?: TeamName[]; /** 팀이 없는 사람(본부장 등): 팀별 현황·종합 보고만 */ noTeam?: boolean; readOnly?: boolean; initialWeek?: string; writesTeam: boolean; show?: string; navigate: (route: string) => void
}) {
  // 주와 화면은 주소가 정한다(바뀌면 새로 그린다). 그래야 '뒤로'가 제출 현황으로 돌아온다. show가 없는 링크(알림)는 내 보고.
  const week = initialWeek ?? currentWeek()
  const asked = show === 'mine' ? 'personal' : show as Mode | undefined
  const mode: Mode = noTeam ? (asked === 'company' ? asked : 'teams') : readOnly && (!asked || asked === 'personal') ? 'people' : asked ?? 'personal'
  const routeOf = (value: Mode, day = week) => `team-reports?kind=personal&date=${day}${teamId ? '&team=' + teamId : ''}&show=${value === 'personal' ? 'mine' : value}`
  const [reports, setReports] = useState<Reports>()
  const [company, setCompany] = useState<Company>()
  const companyVersion = useRef<string | null>(null)
  const [companyCount, setCompanyCount] = useState(0)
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
  // 팀 보고는 팀장이 팀원 보고를 모아 씁니다(2026-12-30).
  const lead = !readOnly && writesTeam

  // 팀별 제출 현황·종합 보고. 결재 여부는 팀 보고를 고칠 수 있는지에도 쓴다.
  useEffect(() => {
    if (busy) return
    return watchTeamChanges(`events?view=company-report&day=${week}`, signal => {
      const generation = operation.current
      teamGet<Company>('company-reports/' + week, signal).then(latest => {
        if (signal.aborted || generation !== operation.current) return
        const version = latest.report?.version ?? null, changed = version !== companyVersion.current
        // 종합 보고를 쓰는 중이면 쓰던 글의 기준 버전을 유지하고, 다른 사람이 먼저 저장했으면 알린다.
        if (editing.current === 'company') {
          if (changed) setConflict('company')
          setCompany(current => current ? { ...latest, report: current.report } : latest)
          return
        }
        if (changed) { companyVersion.current = version; setCompanyCount(count => count + 1); setConflict(current => current === 'company' ? null : current) }
        setCompany(latest)
      }).catch(error => {
        if (!signal.aborted && generation === operation.current) setError(error.message)
      })
    })
  }, [week, busy])

  async function reloadCompany() {
    const latest = await teamGet<Company>('company-reports/' + week)
    companyVersion.current = latest.report?.version ?? null
    setCompany(latest)
    setCompanyCount(count => count + 1)
  }

  // 종합 보고 저장·결재·결재 취소. 결재는 되돌릴 수 있지만 그동안 팀 보고가 잠기므로 먼저 묻는다.
  async function saveCompany(input: { accomplishments?: unknown; nextPlan?: unknown; submit?: boolean }) {
    if (!company?.canApprove) return
    if (input.submit && !await askConfirm({ title: '결재할까요?', text: (missingTeams.length ? `아직 내지 않은 팀이 있어요: ${missingTeams.join(', ')}. ` : '') + '결재하면 이 주의 팀 보고를 내거나 고칠 수 없어요.', action: '결재' })) return
    await runCompany(() => teamWrite('company-reports/' + week, 'PUT', { accomplishments: input.accomplishments, nextPlan: input.nextPlan, approve: !!input.submit, baseVersion: companyVersion.current }),
      input.submit ? '결재했어요' : '저장했습니다.')
  }
  async function cancelApproval() {
    if (!await askConfirm({ title: '결재를 취소할까요?', text: '쓴 글은 그대로 남고, 팀장이 팀 보고를 다시 내거나 고칠 수 있어요.', action: '결재 취소' })) return
    await runCompany(() => teamWrite('company-reports/' + week + '/approval', 'DELETE', { baseVersion: companyVersion.current }), '결재를 취소했어요')
  }
  async function runCompany(action: () => Promise<unknown>, done: string) {
    operation.current++
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await action()
      editing.current = null
      await reloadCompany()
      setConflict(null)
      setFeedback(done)
      const next = leaving.current
      leaving.current = undefined
      next?.go()
    } catch (error) {
      leaving.current?.stay()
      leaving.current = undefined
      if (error instanceof ApiRequestError && ['EDIT_CONFLICT', 'REPORT_APPROVED'].includes(error.code ?? '')) setConflict('company')
      else setError(error instanceof Error ? error.message : '종합 보고를 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (busy || noTeam) return
    return watchTeamChanges(withTeam(`events?view=report&day=${week}`, teamId), signal => {
      const generation = operation.current
      teamGet<Reports>(withTeam('reports/' + week, teamId), signal).then(latest => {
        if (signal.aborted || generation !== operation.current) return
        const nextVersions = reportVersions(latest)
        const previous = versions.current
        const dirty = editing.current === 'company' ? null : editing.current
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
  }, [week, teamId, noTeam, busy, mode])

  async function save(kind: 'personal' | 'team', input: object) {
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
      if (next) next.go()
      // 제출하면 제출 현황으로 돌아간다. 뒤로 가기에 쓰기 화면이 남지 않게 주소를 바꿔치기한다.
      else if ((input as { submit?: boolean }).submit) window.location.replace('#' + routeOf('people'))
    } catch (error) {
      leaving.current?.stay()
      leaving.current = undefined
      if (error instanceof ApiRequestError && ['EDIT_CONFLICT', 'REPORT_SUBMITTED', 'REPORT_APPROVED'].includes(error.code ?? '')) setConflict(kind)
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
      const latest = noTeam ? undefined : await teamGet<Reports>(withTeam('reports/' + week, teamId))
      await reloadCompany()
      if (latest) versions.current = reportVersions(latest)
      editing.current = null
      setRevising(false)
      setReports(latest)
      setReloadCount(count => count + 1)
      setConflict(null)
    } catch (error) {
      setError(error instanceof Error ? error.message : '최신 보고서를 불러오지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  // 쓰다가 떠날 때(2026-12-23 사용자 요청): 초안 저장 / 아니오(저장하지 않고 떠남) / 바깥 누르기·Esc(계속 쓰기).
  function answerLeave(answer: 'save' | 'discard' | 'stay') {
    if (!leave) return
    setLeave(undefined)
    if (answer === 'discard') { editing.current = null; leave.go(); return }
    const form = document.getElementById(formId) as HTMLFormElement | null
    const button = form && [...form.elements].find(item => item instanceof HTMLButtonElement && item.value === (revisingNow ? 'submit' : 'draft')) as HTMLButtonElement | undefined
    if (answer === 'stay' || busy || !form || !button) return leave.stay()
    leaving.current = leave
    form.requestSubmit(button)
  }

  const submitted = reports?.submissions ?? []
  const missingPeople = reports ? members.filter(member => !reports.submissions.some(item => item.userId === member.id)).map(member => ({ id: member.id, name: member.name })) : []
  const total = submitted.length + missingPeople.length
  const teamsIn = company?.teams.filter(item => item.submittedAt).length ?? 0
  const missingTeams = company?.teams.filter(item => !item.submittedAt).map(item => item.name) ?? []
  const shown = mode === 'personal' ? reports?.personal : mode === 'team' ? reports?.team : null
  const approved = !!company?.approvedAt
  const badge = mode === 'company' ? (!company ? null : approved ? '결재 완료' : company.report ? '작성 중' : '결재 전')
    : mode === 'team' && approved ? '결재 완료' : mode === 'people' || mode === 'teams' ? null : !shown ? '미작성' : shown.submittedAt ? null : '작성 중'
  const wide = mode === 'teams' || mode === 'company'
  const statusShown = mode === 'people' || mode === 'teams'
  const badgeStage = badge === '결재 완료' ? 3 : badge === '작성 중' ? 1 : 0

  // 지금 탭에 고칠 수 있는 양식이 보이면 도구막대에 초안 저장·제출 단추를 둡니다.
  // 팀 보고는 결재 전까지 팀장이, 종합 보고는 결재 전까지 결재 권한이 있는 사람이 고친다.
  const teamOpen = lead && !!company && !approved
  const formShown = mode === 'company' ? !!company?.canApprove && !approved
    : !!reports && !readOnly && ((mode === 'personal' && (!reports.personal?.submittedAt || revising)) || (mode === 'team' && teamOpen && (!reports.team?.submittedAt || revising)))
  const formId = 'report-form-' + mode
  const route = routeOf(mode)
  const place: ReportPlace = { teamId, route, plain: !!teamId && !canViewAll(user) }
  const sent = !readOnly && (mode === 'personal' ? !!reports?.personal?.submittedAt : mode === 'team' && teamOpen && !!reports?.team?.submittedAt)
  const revisingNow = sent && revising

  return <section className="sw-rp sw-rp-meeting sw-rp-weekly sw-rp-detail" aria-labelledby="ttech-report-title">
    <header className="sw-rp-bar">
      {/* 현황에서는 위 탭이 이미 '주간 업무보고'라 제목을 화면에 되풀이하지 않는다(인쇄와 화면 낭독에는 남긴다). */}
      <h2 id="ttech-report-title" className={statusShown ? 'is-quiet' : undefined}>{mode === 'personal' ? '내 보고' : mode === 'team' ? '팀 보고' : mode === 'company' ? '종합 보고' : '주간보고'}</h2>
        <DatePick week label="보고 주간(월요일)" value={week} disabled={busy} onChange={value => {
          const monday = offsetDay(value, -((new Date(value).getUTCDay() + 6) % 7))
          if (monday === week) return
          // 날짜 칸에서 다른 요일을 골라도 그 주 월요일로 맞춥니다.
          navigate(routeOf(mode, monday))
        }}>{koreanDay(week, false)} ~ {koreanDay(offsetDay(week, 6), false).replace(/^\d+년 /, '')}</DatePick>
      <div className="sw-rp-bar-end">
        {/* 우리 팀·전체 팀은 같은 화면의 범위만 바꾸므로 탭 대신 고르는 목록이다(2026-12-30 사용자 결정). 보고를 보는 중에는 고른 것이 없어 어느 쪽이든 현황으로 간다. */}
        {!busy && <ReportScope current={!statusShown ? '' : wide ? 'all' : teamId ?? 'own'} label={wide ? 'all' : teamId ?? 'own'} ownTeamId={user.teamId ?? undefined} teams={teams}
          notes={{ own: reports && !teamId ? `${total}명 중 ${submitted.length}명 제출` : undefined, all: company ? `${company.teams.length}팀 중 ${teamsIn}팀 제출` : undefined }}
          onPick={scope => navigate(`team-reports?kind=personal&date=${week}${typeof scope === 'number' ? '&team=' + scope : ''}&show=${scope === 'all' ? 'teams' : 'people'}`)} />}
        {badge && (reports || noTeam) && <span className={`sw-rp-badge is-stage-${badgeStage}`}>{badge}</span>}
        {/* 제출(게시)한 보고를 읽을 때는 '제출됨' 대신 링크 복사·인쇄 아이콘(2026-12-23 사용자 요청). */}
        {(shown?.submittedAt || (mode === 'company' && approved)) && !revisingNow && <ShareIcons route={route} />}
      </div>
    </header>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    {conflict && mode === conflict && <EditConflictNotice busy={busy} onReload={() => void reload()} />}
    {!(wide ? company : reports) && !error && <div className="sw-page-loading" role="status" aria-label="보고서를 불러오는 중입니다."><i /><i /></div>}
    {reports && mode === 'personal' && <ReportForm place={place} key={`${week}/personal/${reloadCount}`} formId={formId} author={user.name} team={user.teamName} report={reports.personal} revising={revising} work={reports} choices={reports.choices} onEdit={() => { editing.current = 'personal' }} onSave={input => void save('personal', input)} />}
    {reports && company && mode === 'team' && (teamOpen
      ? <ReportForm place={place} key={`${week}/team/${reloadCount}`} formId={formId} author={reports.team?.name ?? user.name} team={user.teamName} report={reports.team} revising={revising}
        merge={{ label: '팀원 보고', empty: '아직 낸 사람이 없어요.', missing: missingPeople.map(item => plainName(item.name)), sources: reports.submissions.map(item => ({ id: item.userId, name: plainName(item.name), accomplishments: item.accomplishments, nextPlan: item.nextPlan })) }} onEdit={() => { editing.current = 'team' }} onSave={input => void save('team', input)} />
      : reports.team ? <ReadReport report={reports.team} author={reports.team.name} place={place} />
        : <p className="sw-rp-empty-text">{approved ? '결재가 끝난 주입니다. 팀 보고를 내지 않았습니다.' : '팀장이 아직 팀 보고를 내지 않았습니다.'}</p>)}
    {reports && company && mode === 'people' && <Status unit="명" done={submitted.length} total={total}
      merged={<StatusRow mark={<Files size={15} />} name="팀 보고" stage={reports.team?.submittedAt ? 3 : reports.team ? 1 : 0}
        state={reports.team?.submittedAt ? '제출' : teamOpen ? (reports.team ? '이어 쓰기' : '취합') : reports.team ? '작성 중' : '미제출'} open={teamOpen ? () => navigate(routeOf('team')) : undefined}>
        {reports.team?.submittedAt && <ReadReport report={reports.team} author={reports.team.name} place={place} />}</StatusRow>}>
      {!readOnly && <StatusRow mark={user.name.trim().charAt(0)} name={plainName(user.name) + ' (나)'} stage={reports.personal?.submittedAt ? 3 : reports.personal ? 1 : 0}
        state={reports.personal?.submittedAt ? '제출' : reports.personal ? '이어 쓰기' : '작성하기'} open={() => navigate(routeOf('personal'))} />}
      {submitted.filter(item => readOnly || item.userId !== user.id).map(item => <StatusRow key={item.userId} mark={item.name.trim().charAt(0)} name={plainName(item.name)} state="제출" stage={3}><ReadReport report={item} place={place} /></StatusRow>)}
      {missingPeople.filter(item => readOnly || item.id !== user.id).map(item => <StatusRow key={item.id} mark={item.name.trim().charAt(0)} name={plainName(item.name)} state="미제출" />)}
    </Status>}
    {company && mode === 'teams' && <Status unit="팀" done={teamsIn} total={company.teams.length}
      merged={<StatusRow mark={<Files size={15} />} name="종합 보고" stage={approved ? 3 : company.report ? 1 : 0}
        state={approved ? '결재 완료' : company.canApprove ? (company.report ? '이어 쓰기' : '취합') : '결재 전'} open={company.canApprove || company.report ? () => navigate(routeOf('company')) : undefined} />}>
      {[...company.teams].sort((left, right) => Number(!!right.submittedAt) - Number(!!left.submittedAt)).map(item => <StatusRow key={item.id} mark={<Building2 size={15} />} name={item.name} state={item.submittedAt ? '제출' : '미제출'} stage={item.submittedAt ? 3 : 0}>
        {item.report && <ReadReport report={item.report} author={item.report.name} place={place} />}</StatusRow>)}
    </Status>}
    {company && mode === 'company' && (company.canApprove && !approved
      ? <ReportForm place={place} key={`${week}/company/${companyCount}`} formId={formId} author={company.report?.name ?? user.name} maxLength={20000}
        report={company.report && { ...company.report, userId: 0, issues: '', submittedAt: null, work: null }}
        merge={{ label: '팀 보고', empty: '아직 낸 팀이 없어요.', missing: missingTeams, sources: company.teams.flatMap(item => item.report ? [{ id: item.id, name: item.name, accomplishments: item.report.accomplishments, nextPlan: item.report.nextPlan }] : []) }}
        onEdit={() => { editing.current = 'company' }} onSave={input => void saveCompany(input)} />
      : company.report ? <ReadReport report={company.report} author={company.report.name} place={place} approval={company.report.approvedAt ? `${plainName(company.report.approvedBy ?? '')} · ${approvedText(company.report.approvedAt)}` : undefined} />
        : <p className="sw-rp-empty-text">아직 결재된 종합 보고가 없습니다.</p>)}
    {/* 아래 한 줄: 왼쪽 휴지통, 오른쪽 수정·저장·제출(업무 상세와 같은 자리, 2026-12-23) (2026-12-21 사용자 요청: 위 도구막대가 복잡). */}
    {(formShown || sent || (mode === 'company' && approved && company?.canApprove)) && <footer className="sw-rp-foot">
      {mode === 'personal' && !readOnly && reports?.personal && !revisingNow && <button type="button" className="sw-danger sw-delete-ghost sw-rp-trash" aria-label="삭제" title="삭제" disabled={busy} onClick={() => setAsking(true)}><Trash2 size={18} aria-hidden="true" /></button>}
      <div className="sw-rp-foot-end">
        {feedback && <span role="status" className="sw-rp-saved-text"><Check size={14} />{feedback.replace('저장했습니다.', '저장했어요')}</span>}
        {mode === 'company' && approved && <button type="button" className="sw-secondary sw-rp-save" disabled={busy} onClick={() => void cancelApproval()}>결재 취소</button>}
        {sent && !revising && <>
          <button type="button" className="sw-primary sw-rp-save" disabled={busy} onClick={() => { setFeedback(''); setRevising(true) }}>수정</button>
        </>}
        {revisingNow && <>
          <button type="button" className="sw-secondary sw-rp-save" disabled={busy} onClick={() => leaveSafely(() => { editing.current = null; setRevising(false) })}>취소</button>
          <button type="submit" form={formId} value="submit" className="sw-primary sw-rp-save" disabled={busy}>저장</button>
        </>}
        {formShown && !revisingNow && <>
          <button type="submit" form={formId} value="draft" className="sw-secondary sw-rp-save" disabled={busy}>저장</button>
          <button type="submit" form={formId} value="submit" className="sw-primary sw-rp-save" disabled={busy}>{mode === 'company' ? '결재' : '제출'}</button>
        </>}
      </div>
    </footer>}
    {leave && <ConfirmPopup title={revisingNow ? '고친 내용을 저장할까요?' : '저장하고 나갈까요?'} text={`저장하지 않으면 지금 ${revisingNow ? '고친' : '쓴'} 내용이 사라져요.`} action="저장"
      other={{ label: '아니오', run: () => answerLeave('discard') }} cancel={() => answerLeave('stay')} confirm={() => answerLeave('save')} />}
    {asking && <ConfirmPopup title="보고를 지울까요?" name={`${koreanDay(week, false)} 주 보고`} text={sent ? '되살릴 수 없고, 제출 현황에 미제출로 바뀌어요.' : '쓴 내용이 모두 지워지고 되살릴 수 없어요.'} action="삭제" tone="danger"
      cancel={() => setAsking(false)} confirm={() => void removeMine()} />}
  </section>
}
