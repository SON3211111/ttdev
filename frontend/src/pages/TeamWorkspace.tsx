import { Building2, UserRound, Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { canOpenAdmin, canViewAll, canViewMeetings, canViewReports, noTeamLabel, teamGet, teamWrite, titleLabel, withTeam, type Team, type TeamName, type TeamMember, type TeamSession, type TeamUser } from '../api/team'
import TeamReports from './TeamReports'
import AdminPage from './AdminPage'
import { loadWorkCategories, useWorkCategories } from '../components/work-categories'
import SettingsPage from '../components/SettingsPage'
import { setSettingsSection } from '../components/settings-section'
import MeetingList from '../components/MeetingList'
import ReportWeekList from '../components/ReportWeekList'
import WorkAssistant, { AssistantLauncher } from './WorkAssistant'
import { AssistantErrorBoundary } from '../components/AssistantErrorBoundary'
import TeamMeetings from './TeamMeetings'
import WorkspaceHome from './WorkspaceHome'
import type { PickItem } from '../components/PickMenu'
import Smartwork from './Smartwork'
import { reportDetailRoute, smartViews, workDetailRoute, type View, type WorkDetailLocation } from '../components/smartwork-data'
import BackButton from '../components/BackButton'
import { goBack, leaveSafely, type Place } from '../navigation'
import { getPreferences } from '../components/preferences'
import './TeamWorkspace.css'

const TeamChat = lazy(() => import('./TeamChat'))

function message(error: unknown) {
  return error instanceof Error ? error.message : '다시 시도해 주세요.'
}


function signInFields(setup: boolean, session: TeamSession) {
  const { setupTokenRequired } = session
  return <>
    {setup && <label>이름<input name="name" required maxLength={80} autoComplete="name" /></label>}
    {/* 관리자 같은 계정은 이메일 대신 아이디(예: admin)로 만들고 로그인할 수 있다(서버 loginIdOf). */}
    <label>{setup ? '아이디 또는 이메일' : '이메일 또는 아이디'}<input name="email" type="text" required maxLength={254}
      autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder={setup ? '예: admin' : undefined} /></label>
    <label>비밀번호<input name="password" type="password" required
      maxLength={128} autoComplete={setup ? 'new-password' : 'current-password'} /></label>
    {setup && setupTokenRequired && <label>초기 설정 키<input name="setupToken" type="password" required maxLength={256} autoComplete="off" /></label>}
  </>
}

type WorkspacePage = 'portal' | 'team' | 'workspaces' | 'team-calendar' | 'personal-calendar' | 'team-reports' | 'team-settings' | 'assistant' | `smart-${View}` | `personal-${View}` | `company-${View}` | `company-calendar/${number}` | WorkDetailLocation | `team-reports?kind=${string}`
type CalendarDepartment = TeamName

function ProfileSettings({ user, onChanged }: { user: TeamUser; onChanged: (user: TeamUser) => void }) {
  const [message, setMessage] = useState('')
  return <>
    <form className="ttech-inline-form" onSubmit={async event => {
      event.preventDefault()
      const name = new FormData(event.currentTarget).get('name')
      try {
        const result = await teamWrite<{ user: TeamUser }>('auth/profile', 'POST', { name })
        onChanged(result.user)
      } catch (error) {
        setMessage(error instanceof Error ? error.message : '이름을 저장하지 못했습니다.')
      }
    }}>
      <label>이름<input name="name" required maxLength={80} defaultValue={user.name} /></label>
      <button type="submit">이름 저장</button>
    </form>
    {message && <p role="alert" className="ttech-error">{message}</p>}
  </>
}

function PasswordSettings({ onChanged }: { onChanged: () => void }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const newPassword = fields.get('newPassword')
    if (newPassword !== fields.get('confirmation')) {
      setError('새 비밀번호 확인이 일치하지 않습니다.')
      return
    }
    setPending(true)
    setError('')
    try {
      await teamWrite('auth/password', 'POST', { currentPassword: fields.get('currentPassword'), newPassword })
      onChanged()
    } catch (error) {
      setError(message(error))
    } finally {
      setPending(false)
    }
  }

  return <>
    <form className="ttech-inline-form" onSubmit={changePassword}>
      <label>현재 비밀번호<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} /></label>
      <label>새 비밀번호<input name="newPassword" type="password" autoComplete="new-password" required maxLength={128} /></label>
      <label>새 비밀번호 확인<input name="confirmation" type="password" autoComplete="new-password" required maxLength={128} /></label>
      <button type="submit" disabled={pending}>변경 후 다시 로그인</button>
    </form>
    {error && <p role="alert" className="ttech-error">{error}</p>}
  </>
}

// 로그인·초대 수락은 이 화면에서 처리하고, 로그인한 뒤의 화면(캘린더·워크스페이스·보고서·설정)은 모두 Smartwork 틀 안에 그립니다.
export default function TeamWorkspace({ onOpenChat, view, navigate, place }: {
  onOpenChat: () => void; view: string; navigate: (next: WorkspacePage, change?: Place) => void; place: Place
}) {
  const [session, setSession] = useState<TeamSession>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [teamsReady, setTeamsReady] = useState(false)
  const [calendarDepartments, setCalendarDepartments] = useState<CalendarDepartment[]>([])
  // 고른 팀과 보고서 종류는 뒤로 가기 기록에 함께 남도록 App이 갖는다(navigate의 두 번째 값으로 바꾼다).
  // team 0은 주간 업무보고에서 '전체 팀'을 고른 것(다른 화면에서는 고른 팀 없음).
  const selectedTeam = place.team || undefined, reportTab = place.report ?? 'daily'
  const user = session?.user
  // AI 비서를 끈 서버(세션 assistant: false)에서는 '테크' 버튼·비서 페이지를 숨긴다.
  const assistantOn = session?.assistant !== false
  const isAdmin = !!user?.isAdmin
  const viewAll = canViewAll(user)
  // 회의·보고서 화면에서 다른 팀을 고르는 권한은 회의록과 주간보고가 따로다(2026-12-30).
  const viewMeetings = canViewMeetings(user), viewReports = canViewReports(user)
  const pickReports = viewMeetings || viewReports
  const calendarDepartmentId = Number(/^company-calendar\/(\d+)$/.exec(view)?.[1])
  const meetingLink = reportDetailRoute.exec(view)
  const linkedTeam = meetingLink?.[3] ? Number(meetingLink[3]) : undefined
  const linkedDay = meetingLink?.[2]
  const linkedShow = meetingLink?.[4]
  // 기본은 내 팀입니다. 관리자·대표·본부장이 다른 팀을 고르면 그 팀을 읽기 전용으로 보고, 요청에 ?team=을 붙입니다.
  const teamView = ['team-calendar', 'team-reports'].includes(view) ||
    (view.startsWith('smart-') && !['smart-portal', 'smart-workspace', 'smart-settings'].includes(view))
  const reportsView = !!meetingLink || view === 'team-reports' || view === 'smart-reports'
  const mayPick = reportsView ? pickReports : viewAll
  // 업무를 볼 권한이 없으면 전 팀의 업무 건수(teams)가 오지 않으므로 이름만 있는 목록에서 고른다.
  const pickTeams: TeamName[] | undefined = !mayPick ? undefined : viewAll ? teams : calendarDepartments
  const teamless = !!user && !user.teamId
  // 소속 팀이 없으면 주간 업무보고는 전체 팀부터, 회의록은 볼 수 있는 첫 팀부터 보인다(2026-12-30).
  const listTab = teamless && !viewMeetings ? 'personal' : reportTab
  const allTeams = reportsView && !meetingLink && listTab === 'personal' && (teamless ? !selectedTeam || !viewReports : place.team === 0)
  const chosenTeam = allTeams ? undefined : meetingLink ? linkedTeam : mayPick ? selectedTeam ?? (teamless && teamView ? pickTeams?.[0]?.id : undefined) : undefined
  const viewTeam = view !== 'portal' && chosenTeam && chosenTeam !== user?.teamId ? chosenTeam : undefined
  const membersTeam = ['team-settings', 'smart-settings', 'personal-settings'].includes(view) ? undefined : viewTeam
  const otherTeam = viewTeam ? [...teams, ...calendarDepartments].find(team => team.id === viewTeam) : undefined
  // 팀 하나가 아니라 팀별 제출 현황과 종합 보고를 보는 중(2026-12-30).
  const noTeam = allTeams || (teamless && !!meetingLink && !viewTeam)
  const viewTeamName = otherTeam?.name ?? (noTeam ? '전체 팀' : user?.teamName)
  // 다른 팀은 볼 권한이 있는 종류만 연다.
  const mayOpen = (tab: 'daily' | 'weekly' | 'personal') => !viewTeam || (tab === 'personal' ? viewReports || teamless : viewMeetings)
  const currentReport = meetingLink ? meetingLink[1] as 'daily' | 'weekly' | 'personal'
    : mayOpen(listTab) ? listTab : listTab === 'personal' ? 'daily' : 'personal'
  const viewTeamKind = otherTeam?.kind ?? user?.teamKind ?? 'SALES'

  useEffect(() => {
    if (!user || (view !== 'workspaces' && !calendarDepartmentId && !(reportsView && pickReports) && !/^(team|personal|smart|company)-calendar$/.test(view))) return
    const controller = new AbortController()
    teamGet<CalendarDepartment[]>('teams/calendars', controller.signal).then(setCalendarDepartments).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [user, view, calendarDepartmentId, reportsView, pickReports])

  useEffect(() => {
    const controller = new AbortController()
    // 화면을 옮길 때마다 로그인 상태를 다시 확인한다. 내용이 같으면 이전 객체를 그대로 둬야
    // user에 걸린 팀·구성원 조회가 한 번 더 돌지 않는다(같은 요청이 화면 이동마다 두 번씩 나가던 원인).
    teamGet<TeamSession>('auth/session', controller.signal).then(next => setSession(current =>
      current && JSON.stringify(current) === JSON.stringify(next) ? current : next)).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [view])

  // 업무구분 이름·색. 이 화면이 다시 그려지면 아래 캘린더·칸반·상세도 새 이름과 색으로 바뀐다.
  useWorkCategories()
  useEffect(() => {
    if (user) loadWorkCategories().catch(error => setError(message(error)))
  }, [user, view])

  // 초대 링크로 들어오면 어느 팀에 어떤 자리로 초대됐는지 먼저 읽습니다.
  useEffect(() => {
    if (!user) return
    const controller = new AbortController()
    teamGet<Team[]>('teams', controller.signal).then(setTeams).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    }).finally(() => { if (!controller.signal.aborted) setTeamsReady(true) })
    return () => controller.abort()
    // 팀장·인원·오늘·지연 숫자가 최신이 되도록 화면을 옮길 때마다 다시 읽습니다.
  }, [user, view])

  useEffect(() => {
    if (!user || (!user.teamId && !membersTeam)) return
    const controller = new AbortController()
    teamGet<TeamMember[]>(withTeam('members', membersTeam), controller.signal).then(items => {
      if (controller.signal.aborted) return
      setMembers(items)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [user, view, membersTeam])

  async function reloadTeams() {
    setTeams(await teamGet<Team[]>('teams'))
  }

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(message(error))
    } finally {
      setPending(false)
    }
  }

  function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const action = session?.setupRequired ? 'setup' : 'login'
    void run(async () => {
      const result = await teamWrite<{ user: TeamUser }>('auth/' + action, 'POST', fields)
      setSession(current => ({ ...current, user: result.user, setupRequired: false }))
      // 포털의 로그인 버튼(워크스페이스 화면)으로 들어왔으면 설정의 '로그인 후 첫 화면'으로 보냅니다. 특정 업무·캘린더 주소로 들어왔으면 그 화면에 그대로 둡니다.
      const start = getPreferences().startPage
      if (['workspaces', 'team'].includes(view) && start !== 'workspaces') {
        const own = result.user.teamId ? 'team' : 'personal'
        navigate(start === 'portal' ? 'portal' : start === 'calendar' ? `${own}-calendar` : own === 'team' ? 'smart-today' : 'personal-today')
      }
    })
  }

  const portal = view === 'portal'
  const showSignIn = !portal && session && !user
  const setup = !!session?.setupRequired

  function logout() {
    leaveSafely(() => void run(async () => {
      await teamWrite<void>('auth/logout', 'POST')
      setSession(current => ({ ...current, user: null, setupRequired: false }))
      navigate('portal', { team: undefined })
    }))
  }

  // 다른 팀을 고르면 팀 캘린더로 이동하고, 워크스페이스 선택 화면으로 가면 내 팀으로 돌아옵니다.
  function viewTeamCalendar(id?: number) {
    navigate('team-calendar', { team: id })
  }

  function chooseReport(tab: 'daily' | 'weekly' | 'personal') {
    if (meetingLink) navigate('team-reports', { report: tab, team: mayPick && mayOpen(tab) ? viewTeam : undefined })
    // 고른 팀의 그 종류를 볼 권한이 없으면 우리 팀 것으로 간다.
    else navigate(view as WorkspacePage, mayOpen(tab) ? { report: tab } : { report: tab, team: undefined })
  }

  // 회의록·주간보고 상세의 '뒤로': 앱 안에서 왔으면 그 화면(목록이나 연결된 업무)으로, 링크로 바로 열었으면 목록으로.
  function backFromReport(tab: 'daily' | 'weekly' | 'personal') {
    goBack(() => chooseReport(tab))
  }

  // 팀 보고는 팀장이 쓴다. 팀장이 없는 팀은 구성원 누구나(2026-12-30).
  const writesTeamReport = !!user?.teamId && !viewTeam && (user.role === 'LEAD' || (members.length > 0 && !members.some(member => member.role === 'LEAD')))
  const reportsPanel = user && <>
    <header className="sw-page-intro sw-page-head-reports">
      {meetingLink && <span className="sw-page-back"><BackButton onBack={() => backFromReport(currentReport)} fallback="목록" /></span>}
      <h1 className="sw-page-title">회의·보고서</h1>{viewTeamName && <span>{viewTeamName}</span>}
    </header>
    {/* 종류 고르기는 얇은 탭 한 줄(2026-12-21 보고서 화면 정리: 큰 카드 세 개 대신). */}
    {!(teamless && !viewMeetings) && <div className="sw-rp-kinds" role="group" aria-label="보고서 종류">
      {([['daily', '회의록'], ['personal', '주간 업무보고']] as const)
        .filter(([value]) => mayOpen(value) || !teamless).map(([value, label]) => <button key={value} type="button" aria-pressed={(currentReport === 'personal') === (value === 'personal')} onClick={() => chooseReport(value)}>
          {label}
        </button>)}
    </div>}
    {currentReport === 'personal' ? (meetingLink
      ? <TeamReports key={'reports-' + (viewTeam ?? 'own') + '-' + (linkedDay ?? '') + '-' + (linkedShow ?? '')} show={linkedShow} navigate={route => navigate(route as WorkspacePage)} writesTeam={writesTeamReport} user={user} members={members} teamId={viewTeam} teams={viewReports ? pickTeams : undefined} noTeam={noTeam} readOnly={!!viewTeam || noTeam} initialWeek={linkedDay} />
      // 주간 업무보고는 주차 목록이 먼저이고, 줄을 누르면 그 주의 제출 현황(team-reports?kind=personal&date=&show=)가 바로 열립니다.
      : <ReportWeekList key={'weeks-' + (allTeams ? 'all' : viewTeam ?? 'own')} noTeam={noTeam} teamId={viewTeam} ownTeamId={user.teamId ?? undefined} teams={viewReports ? pickTeams : undefined}
        pickScope={scope => navigate(view as WorkspacePage, { team: scope === 'all' ? (teamless ? undefined : 0) : scope === 'own' ? undefined : scope })} readOnly={!!viewTeam || noTeam}
        open={(week, show) => navigate(`team-reports?kind=personal&date=${week}${viewTeam ? '&team=' + viewTeam : ''}&show=${show}`)} />)
      // 회의 보고서는 목록이 먼저이고, 줄을 누르면 주소(team-reports?kind=&date=)로 그 회의록의 작성·상세 화면을 엽니다.
      : meetingLink ? <TeamMeetings key={currentReport + '-' + (viewTeam ?? 'own') + '-' + (linkedDay ?? '')}
        user={user} kind={currentReport} teamId={viewTeam} readOnly={!!viewTeam} initialDay={linkedDay} onBack={() => backFromReport(currentReport)} />
      : teamless && !viewTeam ? <div className="sw-page-loading" role="status" aria-label="팀을 불러오는 중입니다."><i /><i /></div>
      : <MeetingList key={'meetings-' + (viewTeam ?? 'own')} teamId={viewTeam} readOnly={!!viewTeam}
        open={(day, kind) => navigate(`team-reports?kind=${kind}&date=${day}${viewTeam ? '&team=' + viewTeam : ''}`)} />}
  </>

  const settingsPanel = user && <SettingsPage user={user}
    orgAdmin={canOpenAdmin(user) ? <AdminPage reloadTeams={reloadTeams} user={user} /> : undefined}
    profile={done => <ProfileSettings user={user} onChanged={changed => { setSession(current => current && { ...current, user: changed }); done() }} />}
    password={<PasswordSettings onChanged={() => {
      setSession(current => ({ ...current, user: null, setupRequired: false }))
      navigate('workspaces', { team: undefined })
    }} />} />

  const workspacePanel = user && <WorkspaceHome user={user} teams={teams} calendarDepartments={calendarDepartments} members={viewTeam ? [] : members}
    openTeam={id => viewTeamCalendar(id)} openCalendar={id => navigate(`company-calendar/${id}`)}
    openPersonal={() => navigate('personal-calendar')} openSettings={() => { setSettingsSection('admin'); navigate('team-settings') }} />

  // 캘린더 제목 옆 목록(2026-12-23): 내 팀·개인, 그리고 볼 수 있는 다른 팀. 관리자는 팀 화면(읽기 전용), 그 밖에는 전체 공개 업무 캘린더로 간다.
  const calendars: PickItem[] = !user ? [] : [
    ...(user.teamId ? [{ value: 'team', name: user.teamName ?? '내 팀', note: '내 팀', icon: Users }] : []),
    { value: 'personal', name: '개인 캘린더', note: '나만 보기', icon: UserRound },
    ...(viewAll ? teams : calendarDepartments).filter(item => item.id !== user.teamId)
      .map(item => ({ value: (viewAll ? 'team:' : 'dept:') + item.id, name: item.name, group: viewAll ? '팀 (읽기 전용)' : '다른 팀 (전체 공개 업무)', icon: Building2 })),
  ]
  function openCalendar(value: string) {
    const [kind, id] = value.split(':')
    if (kind === 'personal') navigate('personal-calendar')
    else if (kind === 'dept') navigate(`company-calendar/${Number(id)}`)
    else viewTeamCalendar(id ? Number(id) : undefined)
  }
  const common = { user, logout, calendars, openCalendar, openWorkspace: () => navigate('workspaces', { team: undefined }) }
  const routes: Record<string, View> = { 'team-calendar': 'calendar', 'team-reports': 'reports', 'team-settings': 'settings', workspaces: 'workspace' }
  const smartView = portal ? 'portal' : meetingLink ? 'reports' : routes[view] ?? (view.startsWith('smart-') ? view.slice(6) : '')
  const detail = user ? workDetailRoute.exec(view) : null
  const withAssistant = (page: ReactNode) => <>
    {page}
    {user && assistantOn && <AssistantLauncher key={user.id} admin={!!user.isAdmin} />}
  </>
  if (user && calendarDepartmentId) {
    const department = calendarDepartments.find(item => item.id === calendarDepartmentId)
    if (!department) return <main className="ttech-shell">
      <button type="button" onClick={common.openWorkspace}>워크스페이스로 돌아가기</button>
      <p role="status">{error || (calendarDepartments.length ? '부서를 찾을 수 없습니다.' : '부서 정보를 불러오는 중입니다.')}</p>
    </main>
    return withAssistant(<Smartwork key={view} {...common} companySpace readOnly currentView="calendar"
      teamId={department.id} teamName={department.name} teamKind={department.kind} members={[]}
      ownTeamId={user.teamId ?? undefined} selectTeam={() => viewTeamCalendar()}
      navigate={next => { if (next !== 'calendar') navigate(next === 'workspace' ? 'workspaces' : `smart-${next}`) }}
      reports={null} openDetail={navigate} />)
  }
  if (view === 'chat') return withAssistant(<Suspense fallback={<p role="status">채팅을 불러오는 중…</p>}>
    <TeamChat onBack={() => navigate('team')} />
  </Suspense>)
  if (user && view === 'assistant' && !assistantOn) return withAssistant(<main className="ttech-shell"><p role="status">AI 비서는 지금 사용하지 않습니다.</p>
    <button type="button" onClick={() => navigate('portal')}>홈으로</button></main>)
  if (user && view === 'assistant') return <AssistantErrorBoundary><WorkAssistant key={user.id} admin={!!user.isAdmin} /></AssistantErrorBoundary>
  if (detail && user) {
    const personal = detail[1] === 'personal-work'
    const companySpace = detail[1] === 'company-work'
    const teamId = !personal && !companySpace && detail[3] ? Number(detail[3]) : undefined
    const readOnly = !!teamId && teamId !== user.teamId
    const team = teams.find(team => team.id === teamId)
    return withAssistant(<Smartwork key={view} currentView="calendar" personal={personal} companySpace={companySpace} {...common} members={readOnly && !(isAdmin && viewTeam === teamId) ? [] : members}
      detailWorkId={detail[2]} openDetail={navigate} navigate={next => {
        if (next === 'portal') navigate('portal')
        else if (next === 'workspace') navigate('workspaces')
        else if (companySpace) navigate(next === 'calendar' ? 'team-calendar' : next === 'settings' ? 'team-settings' : next === 'reports' ? 'team-reports' : `smart-${next}`)
        else if (personal) navigate(next === 'reports' ? 'team-reports' : `personal-${next}`)
        else {
          navigate(`smart-${next}`, { team: readOnly && viewAll ? teamId : undefined })
        }
      }}
      reports={reportsPanel} workspacePanel={workspacePanel} settingsPanel={settingsPanel}
      teamName={team?.name ?? user.teamName} teamId={teamId} teamKind={team?.kind ?? user.teamKind}
      readOnly={readOnly} teams={viewAll ? teams : undefined} ownTeamId={user.teamId ?? undefined} selectTeam={viewTeamCalendar} />)
  }
  // 팀이 없는 사람(대표·본부장 등)은 팀을 고르기 전까지 캘린더·업무 메뉴를 개인 캘린더로 씁니다. 캘린더의 '팀' 버튼으로 팀(조회 전용)을 봅니다.
  // 관리자는 개인 업무가 없으므로(계정 관리 + 모든 팀 업무 관리) 팀 목록을 받으면 첫 팀을 읽기 전용으로 바로 보여 줍니다(왼쪽 '팀 선택'으로 바꿈).
  const noTeamPersonal = !!user && !user.teamId && selectedTeam === undefined && !meetingLink && !portal && !(isAdmin && (teams.length > 0 || !teamsReady))
    && smartViews.has(smartView) && !['portal', 'reports', 'settings', 'workspace', 'dashboard'].includes(smartView)
  if (smartViews.has(smartView) && (portal || user) && !noTeamPersonal) {
    // 다른 팀으로 바꾸면 이전 팀 업무가 남지 않도록 화면을 새로 그립니다.
    // 관리자가 팀을 고르기 전(첫 팀을 보여 줌)에는 팀 목록이 늦게 와도 새로 그리지 않습니다. 그 사이 연 휴지통 같은 창이 사라지기 때문입니다(2026-12-28).
    const firstTeam = viewAll && mayPick && !user?.teamId && teamView && !meetingLink && selectedTeam === undefined
    return withAssistant(<Smartwork key={(portal ? 'portal-' : 'team-') + (user?.id ?? 'signed-out') + '-' + (firstTeam ? 'first' : viewTeam ?? 'own')} currentView={smartView as View} personal={portal && !!user && !user.teamId} {...common}
      members={members} navigate={next => {
        navigate(next === 'portal' ? 'portal' : `smart-${next}`, portal ? { team: undefined } : undefined)
      }}
      reports={reportsPanel} workspacePanel={workspacePanel} settingsPanel={settingsPanel} openDetail={navigate}
      onOpenReports={() => navigate('smart-reports', { report: 'personal', team: !viewTeam || viewReports ? viewTeam : user?.teamId ? 0 : undefined })}
      onReportBack={meetingLink ? () => backFromReport(currentReport) : undefined}
      teamName={viewTeamName} teamId={viewTeam} teamKind={viewTeamKind} readOnly={!!viewTeam || (firstTeam && !allTeams)}
      teams={pickTeams} ownTeamId={user?.teamId ?? undefined} selectTeam={id => {
        const team = id === user?.teamId ? undefined : id
        if (portal) viewTeamCalendar(team)
        else navigate(view as WorkspacePage, { team })
      }} />)
  }
  // 개인 워크스페이스도 같은 캘린더 화면을 쓰고, 데이터는 본인만 접근하는 personal API에서 읽습니다. 보고서는 팀 공간에만 있습니다.
  const companyView = noTeamPersonal && smartView === 'calendar' ? 'calendar' : view.startsWith('company-') && view !== 'company-calendar' ? view.slice(8) : ''
  if (user && smartViews.has(companyView) && !['portal', 'reports', 'clients', 'workspace', 'settings'].includes(companyView)) {
    return withAssistant(<Smartwork key={'company-' + user.id} companySpace currentView={companyView as View} {...common}
      members={members} navigate={next => navigate(next === 'calendar' ? 'team-calendar' : next === 'portal' ? 'portal' : next === 'workspace' ? 'workspaces' : next === 'reports' ? 'team-reports' : next === 'settings' ? 'team-settings' : `company-${next}`)}
      reports={null} openDetail={navigate} teamKind={user.teamKind} teams={viewAll ? teams : undefined} ownTeamId={user.teamId ?? undefined} selectTeam={viewTeamCalendar} />)
  }
  const personalView = view.startsWith('personal-') ? view.slice(9) : noTeamPersonal ? smartView : ''
  if (user && smartViews.has(personalView) && !['portal', 'reports', 'dashboard'].includes(personalView)) {
    return withAssistant(<Smartwork key={'personal-' + user.id} personal currentView={personalView as View} {...common} members={members}
      navigate={next => navigate(next === 'portal' ? 'portal' : next === 'workspace' ? 'workspaces' : next === 'reports' ? 'team-reports' : next === 'dashboard' ? 'smart-dashboard' : `personal-${next}`)}
      reports={null} workspacePanel={workspacePanel} settingsPanel={settingsPanel} openDetail={navigate}
      teamName={user.teamName} teamKind={user.teamKind} teams={viewAll ? teams : undefined} ownTeamId={user.teamId ?? undefined}
      selectTeam={id => viewTeamCalendar(id === user.teamId ? undefined : id)} />)
  }

  return withAssistant(
    <main className="ttech-shell">
      <header className="ttech-header">
        <a href="#portal" onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          navigate('portal')
        }}><strong>t&amp;tech</strong></a>
        {user && !portal && <button type="button" onClick={() => navigate('workspaces')}>워크스페이스</button>}
        <a href="#chat" onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          onOpenChat()
        }}>팀 채팅 미리보기</a>
        {user && <button type="button" disabled={pending} onClick={logout}>로그아웃</button>}
      </header>
      {error && <p role="alert" className="ttech-error">{error}</p>}
      {!portal && !session && !error && <p role="status">팀 정보를 불러오는 중입니다.</p>}
      {showSignIn && <section className="ttech-panel ttech-auth">
        <h1>{setup ? '처음 설정' : '로그인'}</h1>
        <form key={setup ? 'setup' : 'login'} onSubmit={enter} className="ttech-form">
          {signInFields(setup, session)}
          <button disabled={pending} type="submit">{setup ? '관리자로 시작' : '로그인'}</button>
        </form>
      </section>}
      {user && !portal && <section className="ttech-panel ttech-workspace-home" aria-labelledby="workspace-home-title">
        <h1 id="workspace-home-title">팀 업무</h1>
        <p>{user.name} · {user.membershipTeamId ? user.membershipTeamName ?? user.teamName : noTeamLabel(user)} {titleLabel(user)}</p>
        <button type="button" onClick={() => navigate('workspaces')}>내 워크스페이스 열기</button>
      </section>}
    </main>
  )
}
