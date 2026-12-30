// 주간 업무보고 목록: 한 주에 한 줄(2026-12-30 사용자 결정: 이름을 늘어놓은 목록은 복잡해서 뺐다). 줄을 누르면 그 주의 제출 현황이 열린다.
// 전체 팀을 고르면(noTeam) 팀원 대신 팀별 제출과 결재 상태. 서버: GET reports?month= / GET company-reports?month=
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText, Plus, UserRoundX } from 'lucide-react'
import { teamGet, withTeam, type TeamName } from '../api/team'
import ReportScope, { type Scope } from './ReportScope'
import { watchTeamChanges } from '../api/team-changes'

type Week = { week: string; current: boolean; submitted: number; total: number; missing: string[]
  mine?: { submittedAt: string | null } | null; team?: 'PUBLISHED' | 'DRAFT' | null; approved?: boolean; draft?: boolean }

const seoulToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`

function shiftMonth(month: string, by: number) {
  const value = new Date(month + '-01T00:00:00Z')
  value.setUTCMonth(value.getUTCMonth() + by)
  return value.toISOString().slice(0, 7)
}

function monday(day: string) {
  const value = new Date(day + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7))
  return value.toISOString().slice(0, 10)
}

function sunday(week: string) {
  const value = new Date(week + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + 6)
  return value.toISOString().slice(0, 10)
}

export default function ReportWeekList({ noTeam = false, teamId, ownTeamId, teams, readOnly, open, pickScope }: {
  ownTeamId?: number; teams?: TeamName[]; pickScope: (scope: Scope) => void; noTeam?: boolean; teamId?: number; readOnly: boolean; open: (week: string, show: 'mine' | 'people' | 'teams') => void
}) {
  const today = seoulToday()
  const memory = 'ttech-report-month'
  const [month, setMonth] = useState(() => sessionStorage.getItem(memory) ?? today.slice(0, 7))
  const [result, setResult] = useState<{ key: string; items: Week[] }>()
  const [failure, setError] = useState<{ key: string; message: string }>()
  const key = `${month}/${noTeam ? 'company' : teamId ?? ''}`
  const items = result?.key === key ? result.items : undefined
  // 오류는 그 달·팀 목록에만 보입니다(다른 달로 넘기면 사라지고 다시 불러옵니다).
  const error = failure?.key === key ? failure.message : ''

  useEffect(() => {
    sessionStorage.setItem(memory, month)
    return watchTeamChanges(noTeam ? `events?view=company-report&month=${month}` : withTeam(`events?view=report&month=${month}`, teamId), signal => {
      teamGet<Week[]>(noTeam ? `company-reports?month=${month}` : withTeam(`reports?month=${month}`, teamId), signal)
        .then(list => { if (!signal.aborted) { setResult({ key, items: list }); setError(undefined) } })
        .catch(reason => { if (!signal.aborted) setError({ key, message: reason instanceof Error ? reason.message : '목록을 불러오지 못했습니다.' }) })
    })
  }, [month, teamId, noTeam, key])

  const [year, monthNumber] = month.split('-').map(Number)
  const currentWeek = monday(today)

  // 줄 오른쪽 표시 하나: 내 보고 상태. 다른 팀을 보면 팀 보고, 팀이 없으면 결재 상태.
  function badge(item: Week): [string, number] {
    if (noTeam) return item.approved ? ['결재 완료', 3] : item.draft ? ['작성 중', 1] : ['결재 전', 0]
    if (item.mine !== undefined) return item.mine?.submittedAt ? ['내 보고 제출', 3] : item.mine ? ['내 보고 작성 중', 1] : ['내 보고 미작성', 0]
    return item.team === 'PUBLISHED' ? ['팀 보고 제출', 3] : ['팀 보고 미제출', 0]
  }

  return <section className="sw-rp is-list" aria-labelledby="report-list-title">
    <header className="sw-rp-head">
      <div>
        <h2 id="report-list-title" className="sr-only">주간 업무보고</h2>
        <div className="sw-rp-stepper">
          <button type="button" className="sw-icon-button" aria-label="이전 달" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18} /></button>
          <span className="sw-rp-date"><strong>{year}년 {monthNumber}월</strong></span>
          <button type="button" className="sw-icon-button" aria-label="다음 달" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18} /></button>
          {month !== today.slice(0, 7) && <button type="button" className="sw-secondary sw-rp-today" onClick={() => setMonth(today.slice(0, 7))}>이번 달</button>}
        </div>
      </div>
      <div className="sw-rp-bar-end"><ReportScope current={noTeam ? 'all' : teamId ?? 'own'} label={noTeam ? 'all' : teamId ?? 'own'} ownTeamId={ownTeamId} teams={teams} onPick={pickScope} />
      {!readOnly && <button type="button" className="sw-primary sw-rp-new" aria-label="이번 주 보고 작성" title="이번 주 보고 작성" onClick={() => open(currentWeek, 'mine')}>
        <Plus size={20} aria-hidden="true" />
      </button>}</div>
    </header>

    {error && <p role="alert" className="ttech-error">{error}</p>}
    {!items && !error && <div className="sw-page-loading" role="status" aria-label="주간보고 목록을 불러오는 중입니다."><i /><i /><i /></div>}
    {items && (items.length ? <ul className="sw-rp-list">
      {items.map(item => {
        const [label, stage] = badge(item), unit = noTeam ? '팀' : '명'
        return <li key={item.week} className={item.current ? 'is-current' : undefined}>
          <button type="button" onClick={() => open(item.week, noTeam ? 'teams' : 'people')} aria-label={`${md(item.week)}부터 ${md(sunday(item.week))}까지 주간보고 열기, ${label}`}>
            <span className="sw-rp-list-date"><b>{md(item.week)}</b><small>~ {md(sunday(item.week))} 주</small></span>
            <span className="sw-rp-list-body">
              <b>{item.total}{unit} 중 {item.submitted}{unit} 제출{item.current && <em className="sw-rp-now">이번 주</em>}</b>
              <small>{item.missing.length ? <span className="sw-rp-missing"><UserRoundX size={13} aria-hidden="true" />미제출 {item.missing.slice(0, 4).map(name => noTeam ? name : shortName(name)).join(', ')}{item.missing.length > 4 && ` 외 ${item.missing.length - 4}${unit}`}</span> : <span>모두 제출</span>}</small>
            </span>
            <span className={`sw-rp-badge is-stage-${stage}`}>{label}</span>
          </button>
        </li>
      })}
    </ul> : <div className="sw-page-empty">
      <span><FileText size={28} /></span>
      <strong>{monthNumber}월에는 볼 주가 없어요</strong>
      <p>아직 오지 않은 달입니다. 이전 달을 눌러 보세요.</p>
    </div>)}
  </section>
}
