import { useEffect, useState } from 'react'
import { CalendarCheck, CircleAlert, CircleCheck, Clock3, FileCheck2, Hourglass, Building } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import type { View } from './smartwork-data'

// 대시보드(2026-12-11): 서버가 센 숫자만 받는다(GET dashboard/overview, 회사 관리자는 dashboard/company도).
type Counts = { inProgress: number; waiting: number; overdue: number; dueThisWeek: number; doneThisWeek: number }
type MemberRow = Counts & { id: number; name: string; lead?: boolean; former?: boolean }
type Overview = {
  today: string; weekStart: string; weekEnd: string; totals: Counts; members: MemberRow[]
  oldestOverdue: { id: number; title: string; company: string | null; dueDate: string; assigneeName: string; days: number }[]
  pendingMeetings: number; reports: { submitted: string[]; missing: string[] } | null
}
// 같은 팀 화면이라 이름 뒤 소속 표시(예: ‘(기술영업 1팀)’)는 뺍니다. 휴대폰에서 표가 덜 넓어집니다.
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type CompanyRow = Counts & { id: number; name: string; leadName: string | null; memberCount: number; pendingMeetings: number; reportsSubmitted: number }
type Company = { weekStart: string; weekEnd: string; teams: CompanyRow[] }

const short = (value: string) => value.slice(5).replace('-', '/')
const cell = (value: number, danger = false) => <td className={danger && value > 0 ? 'sw-dash-danger' : undefined}>{value}</td>

export default function TeamDashboard({ teamId, teamName, hasTeam, showCompany, navigate, openWork, showMember, openTeam }: {
  teamId?: number; teamName?: string; hasTeam: boolean; showCompany: boolean
  navigate: (view: View) => void; openWork: (id: number) => void; showMember: (id: number) => void; openTeam: (id: number) => void
}) {
  // 소속 팀이 없는 회사 관리자가 팀을 고르기 전이면 팀 현황 없이 전사 현황만 보입니다.
  const path = hasTeam ? withTeam('dashboard/overview', teamId) : ''
  const [overview, setOverview] = useState<{ path: string; data: Overview }>()
  const [company, setCompany] = useState<Company>()
  const [error, setError] = useState('')

  // 화면에 돌아오면 다시 읽어, 다른 팀원이 바꾼 업무가 숫자에 반영되게 합니다.
  useEffect(() => {
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      const current = controller = new AbortController()
      if (path) teamGet<Overview>(path, current.signal).then(data => { setOverview({ path, data }); setError('') })
        .catch(reason => { if (!current.signal.aborted) setError(reason instanceof Error ? reason.message : '대시보드를 불러오지 못했습니다.') })
      if (showCompany) teamGet<Company>('dashboard/company', current.signal).then(setCompany).catch(() => undefined)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    load()
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [path, showCompany])

  const data = overview?.path === path ? overview.data : undefined
  const companySection = showCompany && company && <section className="sw-card sw-module" aria-labelledby="dash-company">
    <h2 id="dash-company" className="sw-dash-title"><Building size={17} />전사 현황 <small>{company.teams.length}개 팀 · 팀 이름을 누르면 그 팀 대시보드</small></h2>
    <div className="sw-table-scroll" role="region" aria-label="전사 현황" tabIndex={0}><table className="sw-table sw-dash-table">
      <thead><tr><th scope="col">팀</th><th scope="col" className="sw-dash-text">팀장</th><th scope="col">인원</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">이번 주 마감</th><th scope="col">이번 주 완료</th><th scope="col">주간보고 제출</th><th scope="col">결재 대기</th></tr></thead>
      <tbody>{company.teams.map(row => <tr key={row.id} className={hasTeam && row.id === teamId ? 'sw-dash-current' : undefined}>
        <th scope="row"><button type="button" className="sw-dash-team" onClick={() => openTeam(row.id)}>{row.name}</button></th>
        <td className="sw-dash-text">{row.leadName ? shortName(row.leadName) : '미지정'}</td><td>{row.memberCount}</td>
        {cell(row.inProgress)}{cell(row.waiting)}{cell(row.overdue, true)}{cell(row.dueThisWeek)}{cell(row.doneThisWeek)}
        <td>{row.reportsSubmitted}/{row.memberCount}</td>{cell(row.pendingMeetings)}
      </tr>)}</tbody>
    </table></div>
  </section>
  if (!hasTeam) return <div className="sw-dashboard">
    <header className="sw-page-intro"><h1 className="sw-page-title">대시보드</h1>{company && <p>이번 주 {short(company.weekStart)}~{short(company.weekEnd)}</p>}</header>
    {companySection || <p className="sw-empty" role="status">전사 현황을 불러오는 중…</p>}
  </div>
  if (error && !data) return <p className="sw-error" role="alert">{error}</p>
  if (!data) return <p className="sw-empty" role="status">대시보드를 불러오는 중…</p>
  const { totals } = data
  const cards = [
    { name: '진행 중', count: totals.inProgress, icon: Clock3, color: 'blue', onClick: () => navigate('calendar') },
    { name: '대기', count: totals.waiting, icon: Hourglass, color: 'slate', onClick: () => navigate('calendar') },
    { name: '기한 초과', count: totals.overdue, icon: CircleAlert, color: 'red', onClick: () => navigate('overdue') },
    { name: '이번 주 남은 마감', count: totals.dueThisWeek, icon: CalendarCheck, color: 'green', onClick: () => navigate('calendar') },
    { name: '이번 주 완료', count: totals.doneThisWeek, icon: CircleCheck, color: 'slate', onClick: () => navigate('completed') },
  ]
  const reports = data.reports
  const reportTotal = reports ? reports.submitted.length + reports.missing.length : 0

  return <div className="sw-dashboard">
    <header className="sw-page-intro">
      <h1 className="sw-page-title">대시보드</h1>
      <p>{teamName ?? '팀'} · 이번 주 {short(data.weekStart)}~{short(data.weekEnd)} · {short(data.today)} 기준</p>
    </header>

    <div className="sw-kpis sw-dash-kpis">{cards.map(({ name, count, icon: Icon, color, onClick }) =>
      <button type="button" className="sw-card sw-stat" key={name} onClick={onClick}>
        <span className={`sw-stat-icon sw-stat-${color}`}><Icon size={21} /></span>
        <span><span className="sw-stat-label">{name}</span><strong>{count}<small>건</small></strong></span>
      </button>)}</div>

    <div className="sw-dash-grid">
      <section className="sw-card sw-module" aria-labelledby="dash-members">
        <h2 id="dash-members" className="sw-dash-title">팀원별 현황</h2>
        <div className="sw-table-scroll" role="region" aria-label="팀원별 현황" tabIndex={0}><table className="sw-table sw-dash-table">
          <thead><tr><th scope="col">이름</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">이번 주 마감</th><th scope="col">이번 주 완료</th><th scope="col"><span className="sr-only">보기</span></th></tr></thead>
          <tbody>{data.members.map(member => <tr key={member.id}>
            <th scope="row">{shortName(member.name)}{member.lead && <b className="sw-dash-chip">팀장</b>}{member.former && <b className="sw-dash-chip">이전 구성원</b>}</th>
            {cell(member.inProgress)}{cell(member.waiting)}{cell(member.overdue, true)}{cell(member.dueThisWeek)}{cell(member.doneThisWeek)}
            <td>{!member.former && <button type="button" className="sw-secondary sw-dash-link" onClick={() => showMember(member.id)}>캘린더에서 보기</button>}</td>
          </tr>)}</tbody>
        </table></div>
        {!data.members.length && <p className="sw-empty">팀원이 없습니다.</p>}
      </section>

      <div className="sw-dash-side">
        <section className="sw-card sw-module" aria-labelledby="dash-overdue">
          <h2 id="dash-overdue" className="sw-dash-title">오래된 지연 업무 <small>{totals.overdue}건 중 {data.oldestOverdue.length}건</small></h2>
          {data.oldestOverdue.length ? <ul className="sw-dash-list">{data.oldestOverdue.map(item => <li key={item.id}>
            <button type="button" onClick={() => openWork(item.id)}>
              <span className="sw-overdue-badge">D+{item.days}</span>
              <span><strong>{item.title}</strong><small>{[item.company, shortName(item.assigneeName), '마감 ' + item.dueDate].filter(Boolean).join(' · ')}</small></span>
            </button>
          </li>)}</ul> : <p className="sw-empty">지연 업무가 없습니다.</p>}
          {totals.overdue > data.oldestOverdue.length && <button type="button" className="sw-secondary sw-dash-link" onClick={() => navigate('overdue')}>지연 업무 모두 보기</button>}
        </section>

        <section className="sw-card sw-module" aria-labelledby="dash-todo">
          <h2 id="dash-todo" className="sw-dash-title">확인할 일</h2>
          <ul className="sw-dash-list">
            <li><button type="button" onClick={() => navigate('reports')}>
              <span className="sw-stat-icon sw-stat-blue"><FileCheck2 size={18} /></span>
              <span><strong>결재 대기 회의록 {data.pendingMeetings}건</strong><small>회의·보고서에서 확인</small></span>
            </button></li>
            {reports && <li><button type="button" onClick={() => navigate('reports')}>
              <span className="sw-stat-icon sw-stat-green"><CalendarCheck size={18} /></span>
              <span><strong>이번 주 주간보고 제출 {reports.submitted.length}/{reportTotal}명</strong>
                <small>{reports.missing.length ? '미제출: ' + reports.missing.map(shortName).join(', ') : '모두 제출했습니다'}</small></span>
            </button></li>}
          </ul>
        </section>
      </div>
    </div>

    {companySection}
  </div>
}
