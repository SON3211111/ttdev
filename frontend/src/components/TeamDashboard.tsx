import { useEffect, useRef, useState } from 'react'
import { CalendarCheck, ChevronDown, CircleAlert, CircleCheck, Clock3, Hourglass, Building } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import type { View } from './smartwork-data'

// 대시보드(2026-12-11): 서버가 센 숫자만 받는다(GET dashboard/overview, 회사 관리자는 dashboard/company도).
type Counts = { inProgress: number; waiting: number; overdue: number; dueThisWeek: number; doneThisWeek: number }
type MemberRow = Counts & { id: number; name: string; lead?: boolean; former?: boolean }
type Overview = {
  today: string; weekStart: string; weekEnd: string; totals: Counts; members: MemberRow[]
  oldestOverdue: { id: number; title: string; company: string | null; dueDate: string; assigneeName: string; days: number }[]
  reports: { submitted: string[]; missing: string[] } | null
  // 이번 주 포함 최근 8주(오래된 주부터): 그 주가 마감인 업무 수, 그 주에 완료한 업무 수. 예전 서버는 보내지 않는다.
  trend?: { weekStart: string; due: number; done: number }[]
}
// 같은 팀 화면이라 이름 뒤 소속 표시(예: ‘(기술영업 1팀)’)는 뺍니다. 휴대폰에서 표가 덜 넓어집니다.
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type CompanyRow = Counts & { id: number; name: string; leadName: string | null; memberCount: number; reportsSubmitted: number }
type Company = { weekStart: string; weekEnd: string; teams: CompanyRow[] }

const short = (value: string) => value.slice(5).replace('-', '/')
const cell = (value: number, danger = false, label?: string) => <td className={danger && value > 0 ? 'sw-dash-danger' : undefined} data-label={label}>{value}</td>

// 팀원별 기한 초과 막대(2026-12-14): 한 계열이라 범례 없이 끝에 숫자. 지연이 많은 사람부터, 0건인 사람은 아래에 이름만.
// 막대 길이는 가장 많은 사람 기준. 같은 숫자는 '표' 보기로도 볼 수 있습니다.
function OverdueBars({ members, showMember }: { members: MemberRow[]; showMember: (id: number) => void }) {
  const rows = [...members].sort((left, right) => right.overdue - left.overdue || left.name.localeCompare(right.name, 'ko'))
  const max = Math.max(1, ...rows.map(row => row.overdue))
  if (!rows.some(row => row.overdue > 0)) return <p className="sw-empty">기한 초과 업무가 없습니다.</p>
  return <ul className="sw-bars" aria-label="팀원별 기한 초과 건수">{rows.map(row => <li key={row.id}>
    <button type="button" disabled={row.former} onClick={() => showMember(row.id)} title={`${shortName(row.name)} · 기한 초과 ${row.overdue}건${row.former ? '' : ' · 누르면 캘린더에서 보기'}`}>
      <span className="sw-bars-name">{shortName(row.name)}</span>
      <span className="sw-bars-track">{row.overdue > 0 && <i className="sw-bars-late" style={{ width: `${row.overdue / max * 100}%` }} />}</span>
      <span className="sw-bars-value">{row.overdue}</span>
    </button>
  </li>)}</ul>
}

// 주별 추이(2026-12-14): 주마다 마감·완료 막대 두 개(같은 단위라 축 하나). 숫자는 막대 위가 아니라 범례 줄에 적는다
// (두 자리 숫자가 좁은 막대 위에서 겹쳐서). 평소엔 이번 주, 마우스를 올리거나 키보드로 고른 주는 그 주 숫자. 화면 읽기 프로그램용 표를 함께 둔다.
const niceTop = (max: number) => {
  const step = max <= 4 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : Math.ceil(max / 50) * 10
  return Math.max(4, Math.ceil(max / step) * step)
}
function WeeklyTrend({ trend }: { trend: NonNullable<Overview['trend']> }) {
  const [active, setActive] = useState<number>()
  const top = niceTop(Math.max(...trend.flatMap(week => [week.due, week.done])))
  const ticks = top % 2 ? [top, 0] : [top, top / 2, 0]
  const last = trend.length - 1
  const range = (start: string) => `${short(start)}~${short(shiftWeekEnd(start))}`
  const pick = active ?? last
  return <div className="sw-trend">
    <p className="sw-legend sw-trend-legend" aria-hidden="true"><span><i className="sw-trend-due" />마감</span><span><i className="sw-trend-done" />완료</span>
      <small>{range(trend[pick].weekStart)}{pick === last ? ' (이번 주)' : ''} · 마감 {trend[pick].due}건 · 완료 {trend[pick].done}건</small></p>
    <div className="sw-trend-plot" aria-hidden="true" onMouseLeave={() => setActive(undefined)}>
      <div className="sw-trend-grid">{ticks.map(tick => <span key={tick}><small>{tick}</small></span>)}</div>
      <div className="sw-trend-weeks">{trend.map((week, index) =>
        <div key={week.weekStart} className={`sw-trend-week${index === pick ? ' is-active' : ''}`} onMouseEnter={() => setActive(index)}>
          <div className="sw-trend-bars">
            {(['due', 'done'] as const).map(kind => <i key={kind} className={`sw-trend-${kind}`} style={{ height: `${week[kind] / top * 100}%` }} />)}
          </div>
          <small>{index === last ? '이번 주' : short(week.weekStart)}</small>
        </div>)}
      </div>
    </div>
    <div className="sw-trend-keys" role="group" aria-label="주 고르기">{trend.map((week, index) =>
      <button key={week.weekStart} type="button" className="sr-only" onFocus={() => setActive(index)} onBlur={() => setActive(undefined)}
        aria-label={`${range(week.weekStart)} 마감 ${week.due}건, 완료 ${week.done}건`} />)}</div>
    <table className="sr-only"><caption>주별 마감·완료 건수</caption>
      <thead><tr><th scope="col">주</th><th scope="col">마감</th><th scope="col">완료</th></tr></thead>
      <tbody>{trend.map(week => <tr key={week.weekStart}><th scope="row">{range(week.weekStart)}</th><td>{week.due}</td><td>{week.done}</td></tr>)}</tbody>
    </table>
  </div>
}
const shiftWeekEnd = (start: string) => {
  const date = new Date(start + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + 6)
  return date.toISOString().slice(0, 10)
}

export default function TeamDashboard({ teamId, teamName, hasTeam, showCompany, navigate, openWork, showMember, openTeam, embedded = false, refreshKey = '', pinned }: {
  teamId?: number; teamName?: string; hasTeam: boolean; showCompany: boolean
  navigate: (view: View) => void; openWork: (id: number) => void; showMember: (id: number) => void; openTeam: (id: number) => void
  // 칸반 보드 위에 '이번 주 현황'으로 끼워 넣을 때: 페이지 제목 대신 접을 수 있는 머리줄.
  embedded?: boolean
  // 칸반에서 업무 상태·마감·담당을 바꾸면 이 값이 바뀌어 숫자를 다시 읽는다(새로고침 없이 지연 업무 등이 바로 반영).
  refreshKey?: string
  // 휴대폰의 '이번 주 현황' 탭: 접는 머리줄 없이 늘 펼친다.
  // 'team'이면 팀 현황만, 'company'면 전사 현황만.
  pinned?: 'team' | 'company'
}) {
  const [memberView, setMemberViewState] = useState<'bars' | 'table'>(() => localStorage.getItem('ttech-dash-members') === 'table' ? 'table' : 'bars')
  const setMemberView = (value: 'bars' | 'table') => { localStorage.setItem('ttech-dash-members', value); setMemberViewState(value) }
  const [closed, setClosedState] = useState(() => {
    // 처음(고른 적 없을 때) 휴대폰에서는 접어 둡니다. 펼치면 칸반이 두 화면 아래로 밀리기 때문입니다.
    const saved = localStorage.getItem('ttech-board-summary')
    return saved ? saved === 'closed' : window.matchMedia('(max-width: 720px)').matches
  })
  // 휴대폰 '이번 주 현황': 카드를 한 장씩 넘기고, 아래 점으로 몇 번째인지 보여 준다.
  const slides = useRef<HTMLDivElement>(null)
  const [slide, setSlide] = useState(0)
  const [slideCount, setSlideCount] = useState(0)
  const onSlide = () => {
    const box = slides.current
    if (!box) return
    setSlideCount(box.querySelectorAll('.sw-module').length)
    setSlide(Math.round(box.scrollLeft / Math.max(1, box.clientWidth)))
  }
  const goSlide = (index: number) => slides.current?.scrollTo({ left: index * slides.current.clientWidth, behavior: 'smooth' })
  useEffect(() => { if (pinned) onSlide() })
  const setClosed = (value: boolean) => { localStorage.setItem('ttech-board-summary', value ? 'closed' : 'open'); setClosedState(value) }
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
  }, [path, showCompany, refreshKey])

  const data = overview?.path === path ? overview.data : undefined
  const companySection = showCompany && company && <section className="sw-card sw-module" aria-labelledby="dash-company">
    <h2 id="dash-company" className="sw-dash-title"><Building size={17} />전사 현황 <small>{company.teams.length}개 팀 · 팀 이름을 누르면 그 팀 업무 현황</small></h2>
    <div className="sw-table-scroll" role="region" aria-label="전사 현황" tabIndex={0}><table className="sw-table sw-dash-table sw-company-table">
      <thead><tr><th scope="col">팀</th><th scope="col" className="sw-dash-text">팀장</th><th scope="col">인원</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">이번 주 마감</th><th scope="col">이번 주 완료</th><th scope="col">주간보고 제출</th></tr></thead>
      <tbody>{company.teams.map(row => <tr key={row.id} className={hasTeam && row.id === teamId ? 'sw-dash-current' : undefined}>
        <th scope="row"><button type="button" className="sw-dash-team" onClick={() => openTeam(row.id)}>{row.name}</button></th>
        <td className="sw-dash-text" data-label="팀장">{row.leadName ? shortName(row.leadName) : '미지정'}</td><td data-label="인원">{row.memberCount}</td>
        {cell(row.inProgress, false, '진행 중')}{cell(row.waiting, false, '대기')}{cell(row.overdue, true, '기한 초과')}{cell(row.dueThisWeek, false, '주 마감')}{cell(row.doneThisWeek, false, '주 완료')}
        <td data-label="주간보고">{row.reportsSubmitted}/{row.memberCount}</td>
      </tr>)}</tbody>
    </table></div>
  </section>
  if (pinned === 'company') return <div className="sw-board-dash">{companySection || <p className="sw-empty" role="status">전사 현황을 불러오는 중…</p>}</div>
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

  const period = `이번 주 ${short(data.weekStart)}~${short(data.weekEnd)} · ${short(data.today)} 기준`
  if (embedded && closed && !pinned) return <section className="sw-card sw-board-dash" aria-label="이번 주 현황">
    <button type="button" className="sw-board-dash-head" aria-expanded={false} onClick={() => setClosed(false)}>
      <ChevronDown size={16} className="sw-board-fold" aria-hidden="true" /><strong>이번 주 현황</strong>
      <span>진행 중 {totals.inProgress} · 대기 {totals.waiting} · 이번 주 마감 {totals.dueThisWeek} · 완료 {totals.doneThisWeek}</span>
      {totals.overdue > 0 && <b className="sw-overdue-badge">기한 초과 {totals.overdue}</b>}
    </button>
  </section>

  return <div className={embedded ? 'sw-card sw-board-dash' : 'sw-dashboard'}>
    {pinned ? <p className="sw-board-dash-period">{period}</p> : embedded ? <button type="button" className="sw-board-dash-head" aria-expanded onClick={() => setClosed(true)}>
      <ChevronDown size={16} aria-hidden="true" /><strong>이번 주 현황</strong><span>{period}</span>
    </button> : <header className="sw-page-intro">
      <h1 className="sw-page-title">대시보드</h1>
      <p>{teamName ?? '팀'} · {period}</p>
    </header>}

    <div className="sw-kpis sw-dash-kpis">{cards.map(({ name, count, icon: Icon, color, onClick }) =>
      <button type="button" className="sw-card sw-stat" key={name} onClick={onClick}>
        <span className={`sw-stat-icon sw-stat-${color}`}><Icon size={21} /></span>
        <span><span className="sw-stat-label">{name}</span><strong>{count}<small>건</small></strong></span>
      </button>)}</div>

    {/* 왼쪽(넓은 칸): 팀원별 기한 초과, 주별 추이. 오른쪽: 주간보고 제출 현황, 오래된 지연 업무. 휴대폰에서는 이 순서로 한 줄씩. */}
    {pinned && slideCount > 1 && <div className="sw-slide-dots" role="tablist" aria-label="현황 카드">{Array.from({ length: slideCount }, (_, index) =>
      <button key={index} type="button" role="tab" aria-selected={slide === index} aria-label={`${index + 1}번째 카드`} onClick={() => goSlide(index)} />)}</div>}
    <div className="sw-dash-grid" ref={slides} onScroll={pinned ? onSlide : undefined}>
      <div className="sw-dash-side">
      <section className="sw-card sw-module" aria-labelledby="dash-members">
        <div className="sw-dash-head">
          <h2 id="dash-members" className="sw-dash-title">팀원별 {memberView === 'bars' ? '기한 초과' : '현황'}</h2>
          <div className="sw-mode" role="group" aria-label="팀원별 보기 방식">
            <button type="button" aria-pressed={memberView === 'bars'} onClick={() => setMemberView('bars')}>막대</button>
            <button type="button" aria-pressed={memberView === 'table'} onClick={() => setMemberView('table')}>표</button>
          </div>
        </div>
        {memberView === 'bars' ? data.members.length > 0 && <OverdueBars members={data.members} showMember={showMember} />
        : <div className="sw-table-scroll" role="region" aria-label="팀원별 현황" tabIndex={0}><table className="sw-table sw-dash-table sw-member-table">
          <thead><tr><th scope="col">이름</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">이번 주 마감</th><th scope="col">이번 주 완료</th><th scope="col"><span className="sr-only">보기</span></th></tr></thead>
          <tbody>{data.members.map(member => <tr key={member.id}>
            <th scope="row">{shortName(member.name)}{member.lead && <b className="sw-dash-chip">팀장</b>}{member.former && <b className="sw-dash-chip">이전 구성원</b>}</th>
            {cell(member.inProgress, false, '진행 중')}{cell(member.waiting, false, '대기')}{cell(member.overdue, true, '기한 초과')}{cell(member.dueThisWeek, false, '주 마감')}{cell(member.doneThisWeek, false, '주 완료')}
            <td className="sw-member-link">{!member.former && <button type="button" className="sw-secondary sw-dash-link" onClick={() => showMember(member.id)}>캘린더에서 보기</button>}</td>
          </tr>)}</tbody>
        </table></div>}
        {!data.members.length && <p className="sw-empty">팀원이 없습니다.</p>}
      </section>
      {data.trend && data.trend.length > 0 && <section className="sw-card sw-module" aria-labelledby="dash-trend">
        <h2 id="dash-trend" className="sw-dash-title">주별 추이 <small>최근 {data.trend.length}주 · 그 주가 마감인 업무와 그 주에 완료한 업무</small></h2>
        <WeeklyTrend trend={data.trend} />
      </section>}
      </div>

      <div className="sw-dash-side">
        {reports && <section className="sw-card sw-module" aria-labelledby="dash-todo">
          <h2 id="dash-todo" className="sw-dash-title">주간보고</h2>
          <ul className="sw-dash-list">
            {reports && <li><button type="button" onClick={() => navigate('reports')}>
              <span className="sw-stat-icon sw-stat-green"><CalendarCheck size={18} /></span>
              <span><strong>이번 주 제출 {reports.submitted.length}/{reportTotal}명</strong>
                <small>{reports.missing.length ? '미제출: ' + reports.missing.map(shortName).join(', ') : '모두 제출했습니다'}</small></span>
            </button></li>}
          </ul>
        </section>}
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

      </div>
    </div>

    {pinned !== 'team' && companySection}
  </div>
}
