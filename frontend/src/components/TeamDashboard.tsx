import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { CalendarCheck, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Clock3, Hourglass, Building, NotebookPen } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'
import type { View } from './smartwork-data'

// 대시보드(2026-12-11): 서버가 센 숫자만 받는다(GET dashboard/overview, 회사 관리자는 dashboard/company도).
// 주 기준(칸반 '이번 주 현황')은 dueThisWeek·doneThisWeek, 월·전체 기준(대시보드, 2026-12-21)은 due·done.
type Counts = { inProgress: number; waiting: number; overdue: number; dueThisWeek?: number; doneThisWeek?: number; due?: number; done?: number }
// memberOpen·memberOverdue(2026-12-21): 그 사람이 멤버로 참여한 업무(다른 팀 업무 포함) 중 안 끝난 것·기한 초과. 팀원별 숫자에는 이미 더해져 있다.
type MemberRow = Counts & { id: number; name: string; lead?: boolean; former?: boolean; memberOpen?: number; memberOverdue?: number }
type Overview = {
  today: string; weekStart: string; weekEnd: string; totals: Counts; members: MemberRow[]
  // 이 팀과 다른 팀이 함께하는 안 끝난 업무 수(팀 합계에는 주담당 팀 기준으로만 들어감).
  shared?: number
  // 다른 달을 볼 때만: 지금 기한이 지난 팀 업무 수.
  overdueNow?: number
  // 월·전체 기준일 때: 'YYYY-MM' 또는 'all'. 추이 단위(주·월).
  period?: string; periodStart?: string | null; periodEnd?: string | null; trendUnit?: 'week' | 'month'
  // 흐름 통계(2026-12-21): 기한 준수율·들어온/끝낸 업무. 달을 보면 앞 달(previous)도.
  insight?: { current: Insight; previous: Insight | null } | null
  oldestOverdue: { id: number; title: string; company: string | null; dueDate: string; assigneeName: string; days: number }[]
  reports: { submitted: string[]; missing: string[] } | null
  // 이번 주 포함 최근 8주(오래된 주부터): 그 주가 마감인 업무 수, 그 주에 완료한 업무 수, 그 주 마감 중 기한이 지난 미완료 수(overdue). 달을 고르면 그 달 날짜만 센다. 예전 서버는 보내지 않는다.
  trend?: { weekStart: string; due: number; done: number; overdue?: number }[]
}
// 같은 팀 화면이라 이름 뒤 소속 표시(예: ‘(기술영업 1팀)’)는 뺍니다. 휴대폰에서 표가 덜 넓어집니다.
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type CompanyRow = Counts & { id: number; name: string; leadName: string | null; memberCount: number; reportsSubmitted: number }
type Insight = { done: number; onTime: number; onTimeRate: number | null; lateDays: number | null; created: number }
type Company = { weekStart: string; weekEnd: string; teams: CompanyRow[]; period?: string; reports?: boolean }

const short = (value: string) => value.slice(5).replace('-', '/')
// 대시보드 기간(2026-12-21): 기본 이번 달(서울 기준), 다른 달·전체.
const seoulMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 7)
const shiftMonth = (month: string, count: number) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + count, 1)).toISOString().slice(0, 7)
const monthName = (month: string) => `${month.slice(0, 4)}년 ${+month.slice(5, 7)}월`
// '이달'은 이번 달을 볼 때만 쓰고 다른 달은 달 이름을 적는다(2026-12-30).
const monthShort = (month: string) => month === seoulMonth() ? '이달' : +month.slice(5, 7) + '월'
// 마감·완료 칸 이름: 주 기준 / 그 달 / 전체.
const dueLabel = (period?: string) => !period ? '이번 주 끝낼 업무' : period === 'all' ? '전체 업무' : monthShort(period) + ' 마감'
const doneLabel = (period?: string) => !period ? '이번 주 완료' : period === 'all' ? '완료' : monthShort(period) + ' 완료'
const dueOf = (row: Counts) => row.due ?? row.dueThisWeek ?? 0
const doneOf = (row: Counts) => row.done ?? row.doneThisWeek ?? 0
const cell = (value: number, danger = false, label?: string) => <td className={danger && value > 0 ? 'sw-dash-danger' : undefined} data-label={label}>{value}</td>

// 팀원별 기한 초과 막대(2026-12-14): 한 계열이라 범례 없이 끝에 숫자. 지연이 많은 사람부터, 0건인 사람은 아래에 이름만.
// 막대 길이는 가장 많은 사람 기준. 같은 숫자는 '표' 보기로도 볼 수 있습니다.
function OverdueBars({ members, showMember }: { members: MemberRow[]; showMember: (id: number) => void }) {
  const rows = [...members].sort((left, right) => right.overdue - left.overdue || left.name.localeCompare(right.name, 'ko'))
  const max = Math.max(1, ...rows.map(row => row.overdue))
  if (!rows.some(row => row.overdue > 0)) return <p className="sw-empty">기한 초과 업무가 없습니다.</p>
  return <ul className="sw-bars" aria-label="팀원별 기한 초과 건수">{rows.map(row => <li key={row.id}>
    <button type="button" disabled={row.former} onClick={() => showMember(row.id)} title={`${shortName(row.name)} · 기한 초과 ${row.overdue}건${row.memberOverdue ? ` (멤버로 참여한 업무 ${row.memberOverdue}건 포함)` : ''}${row.former ? '' : ' · 누르면 캘린더에서 보기'}`}>
      <span className="sw-bars-name">{shortName(row.name)}</span>
      {/* 2026-12-22 사용자 결정: 멤버로 참여한 업무는 숫자에 포함하되 화면에 따로 표시하지 않는다(마우스를 올리면 풀이만). */}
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
// 업무 흐름 카드: 기한 준수율(완료한 업무 중 마감 안에 끝낸 비율)과 들어온 업무 vs 끝낸 업무.
function FlowCard({ insight, period }: { insight: NonNullable<Overview['insight']>; period?: string }) {
  const { current, previous } = insight
  const scope = period === 'all' ? '전체 기간' : period ? `${+period.slice(5, 7)}월` : ''
  const rateDiff = current.onTimeRate != null && previous?.onTimeRate != null ? current.onTimeRate - previous.onTimeRate : null
  const gap = current.created - current.done
  const top = Math.max(current.created, current.done, 1)
  const rateTone = current.onTimeRate == null ? '' : current.onTimeRate >= 90 ? ' is-good' : current.onTimeRate >= 70 ? ' is-warn' : ' is-bad'
  return <section className="sw-card sw-module sw-dash-flow" aria-labelledby="dash-flow">
    <h2 id="dash-flow" className="sw-dash-title">업무 흐름 <small>{scope} · 팀 업무 기준</small></h2>
    <div className="sw-flow-grid">
      <div className="sw-flow-block">
        <span className="sw-flow-label">기한 준수율</span>
        <strong className={`sw-flow-rate${rateTone}`}>{current.onTimeRate == null ? '—' : current.onTimeRate + '%'}</strong>
        <div className="sw-flow-meter" aria-hidden="true"><i style={{ width: `${current.onTimeRate ?? 0}%` }} /></div>
        <small>{current.done ? `완료 ${current.done}건 중 ${current.onTime}건 기한 안` : '완료한 업무 없음'}
          {current.lateDays != null && <> · 늦은 업무 평균 {current.lateDays}일</>}</small>
        {rateDiff != null && <small className={rateDiff < 0 ? 'sw-flow-down' : rateDiff > 0 ? 'sw-flow-up' : undefined}>
          지난달 {previous?.onTimeRate}%{rateDiff ? ` 대비 ${rateDiff > 0 ? '▲' : '▼'}${Math.abs(rateDiff)}%p` : '와 같음'}</small>}
      </div>
      <div className="sw-flow-block">
        <span className="sw-flow-label">들어온 업무 · 끝낸 업무</span>
        <dl className="sw-flow-bars">
          <div><dt>들어온</dt><dd><i className="sw-flow-in" style={{ width: `${current.created / top * 100}%` }} /></dd><dd className="sw-flow-n">{current.created}</dd></div>
          <div><dt>끝낸</dt><dd><i className="sw-flow-out" style={{ width: `${current.done / top * 100}%` }} /></dd><dd className="sw-flow-n">{current.done}</dd></div>
        </dl>
        <small className={gap > 0 ? 'sw-flow-down' : gap < 0 ? 'sw-flow-up' : undefined}>
          {gap > 0 ? `끝낸 것보다 ${gap}건 더 들어와 쌓이는 중` : gap < 0 ? `들어온 것보다 ${-gap}건 더 끝내 줄어드는 중` : '들어온 만큼 끝냈어요'}</small>
        {previous && <small>지난달 들어온 {previous.created} · 끝낸 {previous.done}</small>}
      </div>
    </div>
  </section>
}

function WeeklyTrend({ trend, unit = 'week', currentKey, from, to }: { trend: NonNullable<Overview['trend']>; unit?: 'week' | 'month'; currentKey?: string; /** 고른 달의 첫날·마지막 날. 서버가 이 날짜만 세므로 주 이름도 여기까지만 적는다. */ from?: string | null; to?: string | null }) {
  const [active, setActive] = useState<number>()
  const monthly = unit === 'month'
  // 이번 주(또는 이번 달) 칸. 지난달을 보면 없을 수 있어 그때는 마지막 칸을 기본으로 보인다.
  const currentIndex = trend.findIndex(week => week.weekStart === currentKey)
  const top = niceTop(Math.max(...trend.flatMap(week => [week.due, week.done])))
  const ticks = top % 2 ? [top, 0] : [top, top / 2, 0]
  const last = trend.length - 1
  const firstDay = (start: string) => from && start < from ? from : start
  const weekName = (start: string) => {
    const first = firstDay(start), end = shiftWeekEnd(start), final = to && end > to ? to : end
    return first === final ? short(first) : `${short(first)}~${short(final)}`
  }
  const range = (start: string) => monthly ? monthName(start.slice(0, 7)) : weekName(start)
  const tick = (start: string, index: number) => index === currentIndex ? (monthly ? '이번 달' : '이번 주') : monthly ? +start.slice(5, 7) + '월' : short(firstDay(start))
  const pick = active ?? (currentIndex >= 0 ? currentIndex : last)
  return <div className="sw-trend">
    <p className="sw-legend sw-trend-legend" aria-hidden="true"><span><i className="sw-trend-due" />마감</span><span><i className="sw-trend-done" />완료</span>
      <small>{range(trend[pick].weekStart)}{pick === currentIndex ? (monthly ? ' (이번 달)' : ' (이번 주)') : ''} · 마감 {trend[pick].due}건 · 완료 {trend[pick].done}건{!!trend[pick].overdue && <> · <b className="sw-trend-late">기한 초과 {trend[pick].overdue}건</b></>}</small></p>
    <div className="sw-trend-plot" aria-hidden="true" onMouseLeave={() => setActive(undefined)}>
      <div className="sw-trend-grid">{ticks.map(tick => <span key={tick}><small>{tick}</small></span>)}</div>
      <div className="sw-trend-weeks" style={{ gridTemplateColumns: `repeat(${trend.length}, minmax(0, 1fr))` }}>{trend.map((week, index) =>
        <div key={week.weekStart} className={`sw-trend-week${index === pick ? ' is-active' : ''}`} onMouseEnter={() => setActive(index)}>
          <div className="sw-trend-bars">
            {/* 0건은 자리를 비우지 않는다: 하나만 있을 때도 막대가 칸 가운데에 오게. */}
            {(['due', 'done'] as const).filter(kind => week[kind] > 0).map(kind => <i key={kind} className={`sw-trend-${kind}`} style={{ height: `${week[kind] / top * 100}%` }} />)}
          </div>
          <small>{tick(week.weekStart, index)}</small>
        </div>)}
      </div>
    </div>
    <div className="sw-trend-keys" role="group" aria-label={monthly ? '달 고르기' : '주 고르기'}>{trend.map((week, index) =>
      <button key={week.weekStart} type="button" className="sr-only" onFocus={() => setActive(index)} onBlur={() => setActive(undefined)}
        aria-label={`${range(week.weekStart)} 마감 ${week.due}건, 완료 ${week.done}건${week.overdue ? `, 기한 초과 ${week.overdue}건` : ''}`} />)}</div>
    {/* 화면 읽기용 표. 표는 sr-only의 1px 높이가 안 걸려 페이지를 늘리므로 div로 감싼다. */}
    <div className="sr-only"><table><caption>{monthly ? '월별' : '주별'} 마감·완료·기한 초과 건수</caption>
      <thead><tr><th scope="col">{monthly ? '달' : '주'}</th><th scope="col">마감</th><th scope="col">완료</th><th scope="col">기한 초과</th></tr></thead>
      <tbody>{trend.map(week => <tr key={week.weekStart}><th scope="row">{range(week.weekStart)}</th><td>{week.due}</td><td>{week.done}</td><td>{week.overdue ?? 0}</td></tr>)}</tbody>
    </table></div>
  </div>
}
const shiftWeekEnd = (start: string) => {
  const date = new Date(start + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + 6)
  return date.toISOString().slice(0, 10)
}

export default function TeamDashboard({ teamId, teamName, hasTeam, showCompany, navigate: goTo, openReports, openWork, showMember: goMember, openTeam, embedded = false, pinned, period: periodProp, setPeriod: setPeriodProp }: {
  teamId?: number; teamName?: string; hasTeam: boolean; showCompany: boolean
  /** 월 기준 화면은 보고 있는 달('YYYY-MM' 또는 'all')을 함께 넘겨 같은 달로 연다. */ navigate: (view: View, period?: string) => void; /** 보고 있는 팀의 주간 업무보고 */ openReports: () => void; openWork: (id: number) => void; showMember: (id: number, period?: string) => void; openTeam: (id: number) => void
  // 칸반 보드 위에 '이번 주 현황'으로 끼워 넣을 때: 페이지 제목 대신 접을 수 있는 머리줄.
  embedded?: boolean
  // 휴대폰의 '이번 주 현황' 탭: 접는 머리줄 없이 늘 펼친다.
  // 'team'이면 팀 현황만, 'company'면 전사 현황만.
  pinned?: 'team' | 'company'
  // 휴대폰에서 팀·전사 두 덩어리가 같은 달을 보도록 밖에서 기간을 넘길 수 있다(없으면 각자 이번 달부터).
  period?: string; setPeriod?: Dispatch<SetStateAction<string>>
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
  // 대시보드 화면은 월 기준(기본 이번 달), 칸반 위·휴대폰 '이번 주 현황'(embedded·pinned)은 예전처럼 주 기준.
  // 휴대폰 대시보드(pinned)도 월 기준(2026-12-21). 칸반 위 접는 '이번 주 현황'(embedded만)은 주 기준.
  const monthly = !embedded || !!pinned
  const [ownPeriod, setOwnPeriod] = useState(seoulMonth)
  const period = periodProp ?? ownPeriod
  const setPeriod = setPeriodProp ?? setOwnPeriod
  const navigate = (view: View) => goTo(view, monthly ? period : undefined)
  const showMember = (id: number) => goMember(id, monthly ? period : undefined)
  // 기간 고르기(2026-12-21): ‹ 달 › 사이 이름을 누르면 '전체 기간'과 최근 12개월 목록이 펼쳐진다(따로 버튼을 두지 않음).
  const [periodOpen, setPeriodOpen] = useState(false)
  const periodBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!periodOpen) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !periodBox.current?.contains(event.target as Node)) setPeriodOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close) }
  }, [periodOpen])
  const periodQuery = monthly ? '?month=' + period : ''
  const path = hasTeam ? withTeam('dashboard/overview' + periodQuery, teamId) : ''
  const companyPath = 'dashboard/company' + periodQuery
  const [overview, setOverview] = useState<{ path: string; data: Overview }>()
  const [company, setCompany] = useState<Company>()
  const [error, setError] = useState('')

  // 화면에 돌아오면 다시 읽어, 다른 팀원이 바꾼 업무가 숫자에 반영되게 합니다.
  useEffect(() => {
    const unwatchTeam = path && watchTeamChanges(withTeam('events?view=overview', teamId), signal => {
      teamGet<Overview>(path, signal).then(data => { if (!signal.aborted) { setOverview({ path, data }); setError('') } })
        .catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : '대시보드를 불러오지 못했습니다.') })
    })
    const unwatchCompany = showCompany && watchTeamChanges('events?view=company', signal => {
      teamGet<Company>(companyPath, signal).then(data => { if (!signal.aborted) setCompany(data) }).catch(() => undefined)
    })
    return () => {
      if (unwatchTeam) unwatchTeam()
      if (unwatchCompany) unwatchCompany()
    }
  }, [path, companyPath, showCompany, teamId])

  const data = overview?.path === path ? overview.data : undefined
  const companySection = showCompany && company && <section className="sw-card sw-module" aria-labelledby="dash-company">
    <h2 id="dash-company" className="sw-dash-title"><Building size={17} />전사 현황 <small>{company.teams.length}개 팀 · 팀 이름을 누르면 그 팀 대시보드</small></h2>
    <div className="sw-table-scroll" role="region" aria-label="전사 현황" tabIndex={0}><table className="sw-table sw-dash-table sw-company-table">
      <thead><tr><th scope="col">팀</th><th scope="col" className="sw-dash-text">팀장</th><th scope="col">인원</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">{dueLabel(company.period)}</th><th scope="col">{doneLabel(company.period)}</th>{company.reports !== false && <th scope="col">주간보고 제출</th>}</tr></thead>
      <tbody>{company.teams.map(row => <tr key={row.id} className={hasTeam && row.id === teamId ? 'sw-dash-current' : undefined}>
        <th scope="row"><button type="button" className="sw-dash-team" onClick={() => openTeam(row.id)}>{row.name}</button></th>
        <td className="sw-dash-text" data-label="팀장">{row.leadName ? shortName(row.leadName) : '미지정'}</td><td data-label="인원">{row.memberCount}</td>
        {cell(row.inProgress, false, '진행 중')}{cell(row.waiting, false, '대기')}{cell(row.overdue, true, '기한 초과')}{cell(dueOf(row), false, dueLabel(company.period))}{cell(doneOf(row), false, doneLabel(company.period))}
        {company.reports !== false && <td data-label="주간보고">{row.reportsSubmitted}/{row.memberCount}</td>}
      </tr>)}</tbody>
    </table></div>
  </section>
  const thisMonth = seoulMonth()
  const recentMonths = Array.from({ length: 12 }, (_, index) => shiftMonth(thisMonth, -index))
  const choose = (value: string) => { setPeriod(value); setPeriodOpen(false) }
  const periodPicker = monthly && <div className="sw-dash-period" ref={periodBox}>
    <span className="sw-dash-period-month">
      <button type="button" aria-label="이전 달" disabled={period === 'all'} onClick={() => setPeriod(value => shiftMonth(value, -1))}><ChevronLeft size={16} /></button>
      <button type="button" className="sw-dash-period-name" aria-haspopup="listbox" aria-expanded={periodOpen} aria-label={`대시보드 기간: ${period === 'all' ? '전체 기간' : monthName(period)}, 바꾸기`}
        onClick={() => setPeriodOpen(open => !open)}>
        {period === 'all' ? '전체 기간' : monthName(period)}
      </button>
      <button type="button" aria-label="다음 달" disabled={period === 'all'} onClick={() => setPeriod(value => shiftMonth(value, 1))}><ChevronRight size={16} /></button>
    </span>
    {periodOpen && <ul className="sw-dash-period-menu" role="listbox" aria-label="대시보드 기간">
      <li role="option" aria-selected={period === 'all'}><button type="button" onClick={() => choose('all')}>전체 기간</button></li>
      <li className="sw-dash-period-sep" role="separator" />
      {recentMonths.map(month => <li key={month} role="option" aria-selected={period === month}>
        <button type="button" onClick={() => choose(month)}>{monthName(month)}{month === thisMonth && <small>이번 달</small>}</button>
      </li>)}
    </ul>}
  </div>
  if (pinned === 'company') return <div className="sw-board-dash">{companySection || <p className="sw-empty" role="status">전사 현황을 불러오는 중…</p>}</div>
  if (!hasTeam) return <div className="sw-dashboard">
    <header className="sw-page-intro"><h1 className="sw-page-title">대시보드</h1>{periodPicker}</header>
    {companySection || <p className="sw-empty" role="status">전사 현황을 불러오는 중…</p>}
  </div>
  if (error && !data) return <p className="sw-error" role="alert">{error}</p>
  if (!data) return <p className="sw-empty" role="status">대시보드를 불러오는 중…</p>
  const { totals } = data
  const reports = data.reports
  const reportTotal = reports ? reports.submitted.length + reports.missing.length : 0
  // 숫자 카드(2026-12-17): 주간보고 제출도 따로 상자 대신 여섯 번째 카드로(미제출 이름은 카드 아래 작은 글씨).
  const cards: { name: string; count: number | string; unit?: string; note?: string; icon: typeof Clock3; color: string; onClick: () => void }[] = [
    { name: '진행 중', count: totals.inProgress, icon: Clock3, color: 'blue', onClick: () => navigate('calendar') },
    { name: '대기', count: totals.waiting, icon: Hourglass, color: 'slate', onClick: () => navigate('calendar') },
    { name: '기한 초과', count: totals.overdue, note: data.overdueNow !== undefined && data.overdueNow !== totals.overdue ? `지금 전체 ${data.overdueNow}건` : undefined, icon: CircleAlert, color: 'red', onClick: () => navigate('overdue') },
    { name: dueLabel(data.period), count: dueOf(totals), icon: CalendarCheck, color: 'green', onClick: () => navigate('calendar') },
    { name: doneLabel(data.period), count: doneOf(totals), icon: CircleCheck, color: 'slate', onClick: () => navigate('completed') },
    ...(reports ? [{ name: '주간보고 제출', count: `${reports.submitted.length}/${reportTotal}`, unit: '명', icon: NotebookPen, color: 'green',
      note: reports.missing.length ? '미제출 ' + reports.missing.map(shortName).join(', ') : '모두 제출', onClick: openReports }] : []),
  ]

  const weekText = `이번 주 ${short(data.weekStart)}~${short(data.weekEnd)} · ${short(data.today)} 기준`
  if (embedded && closed && !pinned) return <section className="sw-card sw-board-dash" aria-label="이번 주 현황">
    <button type="button" className="sw-board-dash-head" aria-expanded={false} onClick={() => setClosed(false)}>
      <ChevronDown size={16} className="sw-board-fold" aria-hidden="true" /><strong>이번 주 현황</strong>
      <span>진행 중 {totals.inProgress} · 대기 {totals.waiting} · 이번 주 끝낼 업무 {dueOf(totals)} · 완료 {doneOf(totals)}</span>
      {totals.overdue > 0 && <b className="sw-overdue-badge">기한 초과 {totals.overdue}</b>}
    </button>
  </section>

  return <div className={embedded ? 'sw-card sw-board-dash' : 'sw-dashboard'}>
    {pinned ? pinned === 'team' && <div className="sw-board-dash-period sw-dash-period-row">{periodPicker}</div> : embedded ? <button type="button" className="sw-board-dash-head" aria-expanded onClick={() => setClosed(true)}>
      <ChevronDown size={16} aria-hidden="true" /><strong>이번 주 현황</strong><span>{weekText}</span>
    </button> : <header className="sw-page-intro">
      <h1 className="sw-page-title">대시보드</h1>
      <span>{teamName ?? '팀'}</span>{periodPicker}
    </header>}

    <div className={`sw-kpis sw-dash-kpis${cards.length === 5 ? ' is-five' : ''}`}>{cards.map(({ name, count, unit, note, icon: Icon, color, onClick }) =>
      <button type="button" className="sw-card sw-stat" key={name} onClick={onClick} title={note}>
        <span className={`sw-stat-icon sw-stat-${color}`}><Icon size={21} /></span>
        <span className="sw-stat-body"><span className="sw-stat-label">{name}</span><strong>{count}<small>{unit ?? '건'}</small></strong>{note && <small className="sw-stat-note">{note}</small>}</span>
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
          <thead><tr><th scope="col">이름</th><th scope="col">진행 중</th><th scope="col">대기</th><th scope="col">기한 초과</th><th scope="col">{dueLabel(data.period)}</th><th scope="col">{doneLabel(data.period)}</th><th scope="col"><span className="sr-only">보기</span></th></tr></thead>
          <tbody>{data.members.map(member => <tr key={member.id}>
            <th scope="row" title={member.memberOpen ? `멤버로 참여한 안 끝난 업무 ${member.memberOpen}건 포함` : undefined}>{shortName(member.name)}{member.lead && <b className="sw-dash-chip">팀장</b>}{member.former && <b className="sw-dash-chip">이전 구성원</b>}</th>
            {cell(member.inProgress, false, '진행 중')}{cell(member.waiting, false, '대기')}{cell(member.overdue, true, '기한 초과')}{cell(dueOf(member), false, dueLabel(data.period))}{cell(doneOf(member), false, doneLabel(data.period))}
            <td className="sw-member-link">{!member.former && <button type="button" className="sw-secondary sw-dash-link" onClick={() => showMember(member.id)}>캘린더에서 보기</button>}</td>
          </tr>)}</tbody>
        </table></div>}
        {!data.members.length && <p className="sw-empty">팀원이 없습니다.</p>}
      </section>
      {data.trend && data.trend.length > 0 && <section className="sw-card sw-module" aria-labelledby="dash-trend">
        <h2 id="dash-trend" className="sw-dash-title">{data.trendUnit === 'month' ? '월별 추이' : '주별 추이'} <small>{data.trendUnit === 'month' ? `최근 ${data.trend.length}개월 · 그 달이 마감인 업무와 그 달에 완료한 업무`
          : data.period ? `${+data.period.slice(5, 7)}월 날짜만 · 그 주가 마감인 업무와 그 주에 완료한 업무` : `최근 ${data.trend.length}주 · 그 주가 마감인 업무와 그 주에 완료한 업무`}</small></h2>
        <WeeklyTrend key={data.period ?? 'week'} trend={data.trend} unit={data.trendUnit} from={data.periodStart} to={data.periodEnd} currentKey={data.trendUnit === 'month' ? data.today.slice(0, 7) + '-01' : data.weekStart} />
      </section>}
      </div>

      <div className="sw-dash-side">
        {data.insight && <FlowCard insight={data.insight} period={data.period} />}
        <section className="sw-card sw-module sw-dash-overdue" aria-labelledby="dash-overdue">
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
