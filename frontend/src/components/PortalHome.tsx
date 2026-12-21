import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, CalendarDays, FileCheck2, LayoutGrid, ListChecks, ShieldCheck } from 'lucide-react'
import { teamGet, type TeamUser } from '../api/team'
import { seoulDate, shiftDate, todayOpenLabel, type Task, type View } from './smartwork-data'

type Meeting = { approvalStatus: 'DRAFT' | 'PENDING' | 'APPROVED' } | null
type BriefingGroup = { total: number; items: { title: string; route: string; dueDate: string }[] }
type Briefing = { date: string; dueToday: BriefingGroup; overdue: BriefingGroup; tomorrow: BriefingGroup }
const briefingGroups = [['dueToday', '금일 기한 업무'], ['tomorrow', '내일 일정']] as const
const meetingLabel = (meeting?: Meeting) => meeting === undefined ? '확인 중' : !meeting ? '작성 전'
  : '작성 완료'

// 포털 첫 화면: 인사말과 바로가기 카드 3개. 카드 전체를 누르면 이동하고, 설명은 로그인한 사람의 실제 데이터로 보여줍니다.
// 캘린더 숫자는 캘린더 화면과 같은 이번 달 기준(scope=summary)이고, 팀이 없는 사람은 개인 캘린더 기준입니다.
export default function PortalHome({ navigate, openWorkspace, user, members, teamCount, sales, work, briefing, briefingRevision }: {
  navigate: (view: View) => void; openWorkspace: () => void; user?: TeamUser | null
  members: { id: number; name: string; role?: string }[]; teamCount: number; sales: boolean
  work?: Task[]; briefing: ReactNode; briefingRevision: number
}) {
  const [daily, setDaily] = useState<Meeting>()
  const [weekly, setWeekly] = useState<Meeting>()
  const [dailyBriefing, setBriefing] = useState<{ scope: string; data: Briefing | null }>()
  const today = seoulDate()
  const monday = shiftDate(today, -((new Date(today).getUTCDay() + 6) % 7))
  const userId = user?.id, teamId = user?.teamId
  const briefingScope = `${userId ?? ''}:${teamId ?? ''}:${today}`

  // 새로고침 신호(briefingRevision)는 첫 화면에서도 실시간 연결이 열리자마자 한 번 온다. 그때 진행 중인 첫 요청을 끊으면
  // 금일 기한 업무·내일 일정이 연결이 열릴 때까지 늦게 뜬다. 그래서 요청을 끊지 않고 끝나게 두되,
  // 더 나중에 시작한 요청 결과가 이미 반영됐으면 앞 요청 결과는 버린다. 다른 사용자·날짜 결과는 scope로 걸러 낸다.
  const meetingOrder = useRef({ started: 0, applied: 0 })
  const briefingOrder = useRef({ started: 0, applied: 0 })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (!userId || !teamId) return
    const id = ++meetingOrder.current.started
    Promise.all([teamGet<Meeting>('meetings/daily/' + today), teamGet<Meeting>('meetings/weekly/' + monday)]).then(([daily, weekly]) => {
      if (!mounted.current || id < meetingOrder.current.applied) return
      meetingOrder.current.applied = id
      setDaily(daily)
      setWeekly(weekly)
    }).catch(() => undefined)
  }, [userId, teamId, today, monday, briefingRevision])

  useEffect(() => {
    if (!userId) return
    const id = ++briefingOrder.current.started
    teamGet<Briefing>('assistant/briefing').then(data => data, () => null).then(data => {
      if (!mounted.current || id < briefingOrder.current.applied) return
      briefingOrder.current.applied = id
      setBriefing({ scope: briefingScope, data })
    })
  }, [userId, briefingScope, briefingRevision])

  const todayBriefing = dailyBriefing?.scope === briefingScope ? dailyBriefing.data : undefined
  const open = (work ?? []).filter(item => item.status !== '완료')
  const weekEnd = shiftDate(today, (7 - new Date(today).getUTCDay()) % 7)
  const calendarText = !user ? '로그인하면 오늘 업무와 이번 주 일정을 확인합니다.' : !work ? '업무를 불러오는 중입니다.'
    : `${teamId ? '' : '개인 캘린더 · '}${todayOpenLabel} ${open.filter(item => item.start <= today && item.end >= today).length}건 · 이번 주 예정 ${open.filter(item => item.start <= weekEnd && item.end >= today).length}건 · 기한 초과 ${open.filter(item => item.end < today).length}건`
  const lead = members.find(member => member.role === 'LEAD')
  const workspaceText = !user ? '로그인하면 소속 팀 공간과 구성원을 확인합니다.'
    : teamId ? `${user.teamName} · 구성원 ${members.length}명${lead ? ' · 팀장 ' + lead.name : ''}` : `전체 ${teamCount}개 팀 현황 조회 · 개인 캘린더`
  const reportText = !user ? '로그인하면 일일·주간 회의와 업무보고를 확인합니다.'
    : teamId ? `오늘 일일회의 ${meetingLabel(daily)} · 이번 주 주간회의 ${meetingLabel(weekly)}` : `${teamCount}개 팀의 회의록과 업무보고를 조회합니다.`
  const cards = [
    { title: sales ? '영업 캘린더 & 일정' : '업무 캘린더 & 일정', text: calendarText, icon: CalendarDays, open: () => navigate('calendar') },
    { title: '팀 워크스페이스', text: workspaceText, icon: LayoutGrid, open: openWorkspace },
    { title: '회의 및 업무보고', text: reportText, icon: FileCheck2, open: () => navigate('reports') },
  ]
  // 바로가기 3개는 '오늘의 브리핑' 박스 맨 아래에 넣는다(2026-12-21 사용자 요청). 로그인 전에는 브리핑이 없어 따로 둔다.
  const quick = <nav className={`sw-quick sw-quick-box${user ? ' sw-quick-in-briefing' : ' sw-card'}`} aria-label="업무 바로가기">{cards.map(({ title, text, icon: Icon, open }) =>
    <button type="button" className="sw-card sw-quick-card" key={title} onClick={open}>
      <span className="sw-quick-icon"><Icon size={26} /></span><ArrowRight className="sw-quick-arrow" size={20} aria-hidden="true" />
      <h2>{title}</h2><p>{text}</p>
    </button>
  )}</nav>
  return <main className="sw-portal">
    <section className="sw-hero">
      <div className="sw-hero-decoration" aria-hidden="true"><CalendarDays size={180} strokeWidth={.8} /></div>
      <p className="sw-hero-tag"><ShieldCheck size={15} />(주)티앤테크 통합 스마트워크 스케줄러</p>
      <h1>{user ? `안녕하세요, ${user.name} 님.` : '사내 업무 공간'}</h1>
      <p className="sw-hero-subtitle">오늘도 안전하고 효율적인 하루 되세요.</p>
    </section>
    {user && <section className="sw-card sw-briefing" aria-labelledby="briefing-title">
      <h2 id="briefing-title"><ListChecks size={21} aria-hidden="true" /> 오늘의 브리핑</h2>
      {briefing}
      {todayBriefing && <div className="sw-briefing-groups">{briefingGroups.map(([key, label]) => <section key={key}>
          <h3>{label} <span>{todayBriefing[key].total}건</span></h3>
          {todayBriefing[key].items.length > 0 && <ul>{todayBriefing[key].items.map(item =>
            <li key={item.route}><a href={'#' + item.route} title={item.title}>{item.title}</a></li>)}</ul>}
        </section>)}</div>}
      {quick}
    </section>}
    {!user && quick}
  </main>
}
