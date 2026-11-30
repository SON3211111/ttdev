import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { canApproveCompanyMeetings, canViewAll, inviteRoleLabels, teamGet, teamWrite, titleLabel, withTeam, type InviteRole, type Team, type TeamMember, type TeamSession, type TeamUser } from '../api/team'
import TeamReports from './TeamReports'
import OrgAdmin from './OrgAdmin'
import WorkAssistant, { AssistantLauncher } from './WorkAssistant'
import { AssistantErrorBoundary } from '../components/AssistantErrorBoundary'
import TeamMeetings from './TeamMeetings'
import TeamInvites, { LeadTransfer, RemoveTeamMember } from './TeamInvites'
import WorkspaceHome from './WorkspaceHome'
import Smartwork from './Smartwork'
import { reportDetailRoute, smartViews, workDetailRoute, type View, type WorkDetailLocation } from '../components/smartwork-data'
import './TeamWorkspace.css'

const TeamChat = lazy(() => import('./TeamChat'))

function message(error: unknown) {
  return error instanceof Error ? error.message : '다시 시도해 주세요.'
}

type InviteInfo = { email: string; role: InviteRole; teamName: string }

function signInFields(invite: boolean, setup: boolean, session: TeamSession, inviteRole?: InviteRole) {
  const { setupTokenRequired } = session
  return <>
    {(invite || setup) && <label>이름<input name="name" required maxLength={80} autoComplete="name" /></label>}
    {!invite && <label>이메일<input name="email" type="email" required maxLength={254} autoComplete="email" /></label>}
    <label>비밀번호<input name="password" type="password" required minLength={invite || setup ? 12 : undefined}
      maxLength={128} autoComplete={invite || setup ? 'new-password' : 'current-password'} /></label>
    {invite && inviteRole && <label>직급<input value={inviteRole === 'MEMBER' ? '프로' : inviteRoleLabels[inviteRole]} readOnly /></label>}
    {setup && setupTokenRequired && <label>초기 설정 키<input name="setupToken" type="password" required maxLength={256} autoComplete="off" /></label>}
  </>
}

type WorkspacePage = 'portal' | 'team' | 'workspaces' | 'team-calendar' | 'personal-calendar' | 'team-reports' | 'team-settings' | 'assistant' | `smart-${View}` | `personal-${View}` | WorkDetailLocation

function ProfileSettings({ user, onChanged }: { user: TeamUser; onChanged: (user: TeamUser) => void }) {
  const [message, setMessage] = useState('')
  return <section className="ttech-panel">
    <h2>내 정보</h2>
    <p>{user.membershipTeamId ? user.membershipTeamName ?? user.teamName : user.title === '프로' ? '소속 없음' : '회사'} · {user.title}</p>
    <form className="ttech-inline-form" onSubmit={async event => {
      event.preventDefault()
      const name = new FormData(event.currentTarget).get('name')
      try {
        const result = await teamWrite<{ user: TeamUser }>('auth/profile', 'POST', { name })
        onChanged(result.user)
        setMessage('이름을 저장했습니다.')
      } catch (error) {
        setMessage(error instanceof Error ? error.message : '이름을 저장하지 못했습니다.')
      }
    }}>
      <label>이름<input name="name" required maxLength={80} defaultValue={user.name} /></label>
      <button type="submit">이름 저장</button>
    </form>
    {message && <p role="status">{message}</p>}
  </section>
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

  return <section className="ttech-panel">
    <h2>비밀번호 변경</h2>
    <form className="ttech-inline-form" onSubmit={changePassword}>
      <label>현재 비밀번호<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} /></label>
      <label>새 비밀번호<input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
      <label>새 비밀번호 확인<input name="confirmation" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
      <button type="submit" disabled={pending}>변경 후 다시 로그인</button>
    </form>
    {error && <p role="alert" className="ttech-error">{error}</p>}
  </section>
}

// 로그인·초대 수락은 이 화면에서 처리하고, 로그인한 뒤의 화면(캘린더·워크스페이스·보고서·설정)은 모두 Smartwork 틀 안에 그립니다.
export default function TeamWorkspace({ onOpenChat, view, navigate }: {
  onOpenChat: () => void; view: string; navigate: (next: WorkspacePage) => void
}) {
  const [session, setSession] = useState<TeamSession>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('invite') ?? '')
  const [memberEntry, setMemberEntry] = useState(false)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [loadedMembersTeam, setLoadedMembersTeam] = useState<number>()
  const [reportTab, setReportTab] = useState<'daily' | 'weekly' | 'personal'>('daily')
  const [teams, setTeams] = useState<Team[]>([])
  const [selectedTeam, setSelectedTeam] = useState<number>()
  const [inviteInfo, setInviteInfo] = useState<InviteInfo>()
  const user = session?.user
  const isAdmin = !!user?.isAdmin
  const viewAll = canViewAll(user)
  const meetingLink = reportDetailRoute.exec(view)
  const linkedTeam = meetingLink?.[3] ? Number(meetingLink[3]) : undefined
  const linkedDay = meetingLink?.[2]
  const currentReport = meetingLink ? meetingLink[1] as 'daily' | 'weekly' | 'personal' : reportTab
  // 기본은 내 팀입니다. 관리자·대표·본부장이 다른 팀을 고르면 그 팀을 읽기 전용으로 보고, 요청에 ?team=을 붙입니다.
  const teamView = ['team-calendar', 'team-reports'].includes(view) ||
    (view.startsWith('smart-') && !['smart-portal', 'smart-workspace', 'smart-settings'].includes(view))
  const chosenTeam = meetingLink ? linkedTeam : viewAll ? selectedTeam ?? (!user?.teamId && teamView ? teams[0]?.id : undefined) : undefined
  const viewTeam = chosenTeam && chosenTeam !== user?.teamId ? chosenTeam : undefined
  const membersTeam = ['team-settings', 'smart-settings', 'personal-settings'].includes(view) ? undefined : viewTeam
  const otherTeam = viewTeam ? teams.find(team => team.id === viewTeam) : undefined
  const viewTeamName = otherTeam?.name ?? user?.teamName
  const viewTeamKind = otherTeam?.kind ?? user?.teamKind ?? 'SALES'

  useEffect(() => {
    const controller = new AbortController()
    teamGet<TeamSession>('auth/session', controller.signal).then(setSession).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [view])

  // 초대 링크로 들어오면 어느 팀에 어떤 자리로 초대됐는지 먼저 읽습니다.
  useEffect(() => {
    if (!invite) return
    const controller = new AbortController()
    teamGet<InviteInfo>('auth/invite?token=' + invite, controller.signal).then(setInviteInfo).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [invite])

  // 초대 링크를 직접 붙여 넣는 경우에도 링크가 올바르면 초대 정보를 읽습니다.
  function readInviteLink(value: string) {
    let token: string
    try { token = new URL(value).searchParams.get('invite') ?? '' } catch { token = '' }
    if (!/^[a-f0-9]{64}$/.test(token)) {
      setInviteInfo(undefined)
      return
    }
    teamGet<InviteInfo>('auth/invite?token=' + token).then(setInviteInfo).catch(error => setError(message(error)))
  }

  useEffect(() => {
    if (!user || invite) return
    const controller = new AbortController()
    teamGet<Team[]>('teams', controller.signal).then(setTeams).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
    // 팀장·인원·오늘·지연 숫자가 최신이 되도록 화면을 옮길 때마다 다시 읽습니다.
  }, [user, invite, view])

  useEffect(() => {
    if (!user || invite || (!user.teamId && !membersTeam)) return
    const controller = new AbortController()
    teamGet<TeamMember[]>(withTeam('members', membersTeam), controller.signal).then(items => {
      if (controller.signal.aborted) return
      setMembers(items)
      setLoadedMembersTeam(membersTeam ?? user.teamId ?? undefined)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [user, invite, view, membersTeam])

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
    const joining = !!invite || memberEntry
    const action = joining ? 'accept' : session?.setupRequired ? 'setup' : 'login'
    void run(async () => {
      let token = invite
      if (joining && !token) {
        try {
          token = new URL(String(fields.inviteLink)).searchParams.get('invite') ?? ''
        } catch {
          throw new Error('받은 초대 링크를 입력해 주세요.')
        }
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('받은 초대 링크를 확인해 주세요.')
      }
      const payload = joining ? { name: fields.name, password: fields.password, token } : fields
      const result = await teamWrite<{ user: TeamUser }>('auth/' + action, 'POST', payload)
      setSession({ user: result.user, setupRequired: false })
      if (invite) {
        window.history.replaceState(null, '', window.location.pathname)
        setInvite('')
      }
      setMemberEntry(false)
    })
  }

  const portal = view === 'portal' && !invite
  const showSignIn = !portal && session && (!user || invite)
  const joining = !!invite || memberEntry
  const setup = !joining && !!session?.setupRequired

  function logout() {
    void run(async () => {
      await teamWrite<void>('auth/logout', 'POST')
      setSession({ user: null, setupRequired: false })
      setSelectedTeam(undefined)
      navigate('portal')
    })
  }

  // 다른 팀을 고르면 팀 캘린더로 이동하고, 워크스페이스 선택 화면으로 가면 내 팀으로 돌아옵니다.
  function viewTeamCalendar(id?: number) {
    setSelectedTeam(id)
    navigate('team-calendar')
  }

  function chooseReport(tab: 'daily' | 'weekly' | 'personal') {
    setReportTab(tab)
    if (meetingLink) {
      setSelectedTeam(viewAll ? viewTeam : undefined)
      navigate('team-reports')
    }
  }

  const reportsPanel = user && <>
    <h1 className="sw-page-title">회의·보고서</h1>
    <div className="ttech-actions ttech-report-tabs">
      <button type="button" aria-pressed={currentReport === 'daily'} onClick={() => chooseReport('daily')}>일일회의 보고서</button>
      <button type="button" aria-pressed={currentReport === 'weekly'} onClick={() => chooseReport('weekly')}>주간회의 보고서</button>
      <button type="button" aria-pressed={currentReport === 'personal'} onClick={() => chooseReport('personal')}>주간 업무보고</button>
    </div>
    {viewTeam && <p className="ttech-muted">{viewTeamName} 보고서 조회{canApproveCompanyMeetings(user) ? ' · 회의 결재 가능' : ''}</p>}
    {currentReport === 'personal' ? <TeamReports key={'reports-' + (viewTeam ?? 'own') + '-' + (linkedDay ?? '')} user={user} members={members} teamId={viewTeam} readOnly={!!viewTeam} initialWeek={linkedDay} />
      : <TeamMeetings key={currentReport + '-' + (viewTeam ?? 'own') + '-' + (linkedDay ?? '')}
        user={user} kind={currentReport} teamId={viewTeam} readOnly={!!viewTeam} initialDay={linkedDay} />}
  </>

  const managedMembers = user?.managedTeamId && loadedMembersTeam === user.managedTeamId ? members : []
  const removeMemberPanel = user?.managedTeamId ? <RemoveTeamMember members={managedMembers} onRemoved={id => {
    setMembers(current => current.filter(member => member.id !== id))
    void reloadTeams().catch(error => setError(message(error)))
  }} /> : null

  const settingsPanel = user && <>
    {isAdmin ? <><OrgAdmin teams={teams} reloadTeams={reloadTeams} user={user} onSessionChanged={async () => {
      setSession(await teamGet<TeamSession>('auth/session'))
    }} />{removeMemberPanel}</>
      : user.managedTeamId ? <section className="sw-settings-stack" aria-labelledby="team-org-title">
        <h2 id="team-org-title">조직 관리</h2>
        <section className="sw-card sw-members" aria-labelledby="managed-members-title">
          <h2 id="managed-members-title">{user.teamName} 구성원</h2>
          {loadedMembersTeam !== user.managedTeamId ? <p role="status">구성원을 불러오는 중입니다.</p>
            : <ul>{managedMembers.map(member => <li key={member.id}>
              <span><strong>{member.name}</strong><small>{titleLabel(member)}{member.id === user.id && ' · 내 계정'}</small></span>
            </li>)}</ul>}
        </section>
        <TeamInvites user={user} />
        {removeMemberPanel}
        <LeadTransfer user={user} members={managedMembers} onDone={async () => {
          setSession(await teamGet<TeamSession>('auth/session'))
        }} />
      </section>
      : !!user.teamId && <TeamInvites user={user} />}
    <ProfileSettings user={user} onChanged={changed => setSession(current => current && { ...current, user: changed })} />
    <PasswordSettings onChanged={() => {
      setSession({ user: null, setupRequired: false })
      setSelectedTeam(undefined)
      navigate('workspaces')
    }} />
  </>

  const workspacePanel = user && <WorkspaceHome user={user} teams={teams} members={viewTeam ? [] : members}
    openTeam={id => viewTeamCalendar(id)} openPersonal={() => navigate('personal-calendar')} openSettings={() => navigate('team-settings')} />

  const common = { user, logout, openWorkspace: () => { setSelectedTeam(undefined); navigate('workspaces') } }
  const routes: Record<string, View> = { 'team-calendar': 'calendar', 'team-reports': 'reports', 'team-settings': 'settings', workspaces: 'workspace' }
  const smartView = portal ? 'portal' : meetingLink ? 'reports' : routes[view] ?? (view.startsWith('smart-') ? view.slice(6) : '')
  const detail = !invite && user ? workDetailRoute.exec(view) : null
  const withAssistant = (page: ReactNode) => <>
    {page}
    {user && !invite && <AssistantLauncher key={user.id} />}
  </>
  if (view === 'chat') return withAssistant(<Suspense fallback={<p role="status">채팅을 불러오는 중…</p>}>
    <TeamChat onBack={() => navigate('team')} />
  </Suspense>)
  if (!invite && user && view === 'assistant') return <AssistantErrorBoundary><WorkAssistant key={user.id} /></AssistantErrorBoundary>
  if (detail && user) {
    const personal = detail[1] === 'personal-work'
    const teamId = !personal && detail[3] ? Number(detail[3]) : undefined
    const readOnly = !!teamId && teamId !== user.teamId
    const team = teams.find(team => team.id === teamId)
    return withAssistant(<Smartwork key={view} currentView="calendar" personal={personal} {...common} members={readOnly ? [] : members}
      detailWorkId={detail[2]} openDetail={navigate} navigate={next => {
        if (next === 'portal') navigate('portal')
        else if (next === 'workspace') navigate('workspaces')
        else if (personal) navigate(next === 'reports' ? 'team-reports' : `personal-${next}`)
        else {
          setSelectedTeam(readOnly && viewAll ? teamId : undefined)
          navigate(`smart-${next}`)
        }
      }}
      switchWorkspace={() => personal ? viewTeamCalendar(user.teamId ? undefined : selectedTeam ?? teams[0]?.id) : navigate('personal-calendar')}
      reports={reportsPanel} workspacePanel={workspacePanel} settingsPanel={settingsPanel}
      teamName={team?.name ?? user.teamName} teamId={teamId} teamKind={team?.kind ?? user.teamKind}
      readOnly={readOnly} teams={viewAll ? teams : undefined} ownTeamId={user.teamId ?? undefined} selectTeam={viewTeamCalendar} />)
  }
  // 팀이 없는 사람(대표·본부장 등)은 팀을 고르기 전까지 캘린더·업무 메뉴를 개인 캘린더로 씁니다. 캘린더의 '팀' 버튼으로 팀(조회 전용)을 봅니다.
  const noTeamPersonal = !!user && !user.teamId && selectedTeam === undefined && !meetingLink && !portal
    && smartViews.has(smartView) && !['portal', 'reports', 'settings', 'workspace'].includes(smartView)
  if (!invite && smartViews.has(smartView) && (portal || user) && !noTeamPersonal) {
    // 다른 팀으로 바꾸면 이전 팀 업무가 남지 않도록 화면을 새로 그립니다.
    return withAssistant(<Smartwork key={'team-' + (user?.id ?? 'signed-out') + '-' + (viewTeam ?? 'own')} currentView={smartView as View} {...common}
      members={members} navigate={next => navigate(next === 'portal' ? 'portal' : `smart-${next}`)} switchWorkspace={() => navigate('personal-calendar')}
      reports={reportsPanel} workspacePanel={workspacePanel} settingsPanel={settingsPanel} openDetail={navigate}
      teamName={viewTeamName} teamId={viewTeam} teamKind={viewTeamKind} readOnly={!!viewTeam}
      teams={viewAll ? teams : undefined} ownTeamId={user?.teamId ?? undefined} selectTeam={id => setSelectedTeam(id === user?.teamId ? undefined : id)} />)
  }
  // 개인 워크스페이스도 같은 캘린더 화면을 쓰고, 데이터는 본인만 접근하는 personal API에서 읽습니다. 보고서는 팀 공간에만 있습니다.
  const personalView = view.startsWith('personal-') ? view.slice(9) : noTeamPersonal ? smartView : ''
  if (!invite && user && smartViews.has(personalView) && !['portal', 'reports'].includes(personalView)) {
    return withAssistant(<Smartwork key={'personal-' + user.id} personal currentView={personalView as View} {...common} members={members}
      navigate={next => navigate(next === 'portal' ? 'portal' : next === 'workspace' ? 'workspaces' : next === 'reports' ? 'team-reports' : `personal-${next}`)}
      switchWorkspace={() => viewTeamCalendar(user.teamId ? undefined : selectedTeam ?? teams[0]?.id)} reports={null} workspacePanel={workspacePanel} settingsPanel={settingsPanel} openDetail={navigate}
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
        {user && !invite && !portal && <button type="button" onClick={() => navigate('workspaces')}>워크스페이스</button>}
        <a href="#chat" onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          onOpenChat()
        }}>팀 채팅 미리보기</a>
        {user && !invite && <button type="button" disabled={pending} onClick={logout}>로그아웃</button>}
      </header>
      {error && <p role="alert" className="ttech-error">{error}</p>}
      {!portal && !session && !error && <p role="status">팀 정보를 불러오는 중입니다.</p>}
      {showSignIn && <section className="ttech-panel ttech-auth">
        <h1>{joining ? '팀 초대 수락' : setup ? '처음 설정' : '로그인'}</h1>
        {!invite && <div className="ttech-actions">
          <button type="button" disabled={pending} aria-pressed={!memberEntry} onClick={() => {
            setMemberEntry(false)
            setError('')
          }}>{session.setupRequired ? '처음 설정하기' : '기존 계정'}</button>
          <button type="button" disabled={pending} aria-pressed={memberEntry} onClick={() => {
            setMemberEntry(true)
            setError('')
          }}>초대받아 가입</button>
        </div>}
        <form key={joining ? 'member' : setup ? 'setup' : 'login'} onSubmit={enter} className="ttech-form">
          {memberEntry && !invite && <label>초대 링크<input name="inviteLink" type="url" required onChange={event => readInviteLink(event.target.value)} /></label>}
          {joining && inviteInfo && <p className="ttech-invite-info"><strong>{inviteInfo.teamName}</strong> · {inviteRoleLabels[inviteInfo.role]} 초대 ({inviteInfo.email})</p>}
          {signInFields(joining, setup, session, inviteInfo?.role)}
          {setup && <p className="ttech-muted">회사 관리자 계정을 만듭니다. 대표와 본부장은 조직 관리에서 초대할 수 있습니다.</p>}
          {joining && <p className="ttech-muted">직급은 이름 옆에 표시됩니다. 팀장은 부서마다 1명이라 팀장으로 초대받은 경우에만 팀장이 되고, 대표·본부장은 회사에 각각 1명입니다.</p>}
          <button disabled={pending} type="submit">{joining ? '팀에 참여하기' : setup ? '관리자로 시작' : '로그인'}</button>
        </form>
      </section>}
      {user && !invite && !portal && <section className="ttech-panel ttech-workspace-home" aria-labelledby="workspace-home-title">
        <h1 id="workspace-home-title">팀 업무</h1>
        <p>{user.name} · {user.membershipTeamId ? user.membershipTeamName ?? user.teamName : user.title === '프로' ? '소속 없음' : '회사'} {titleLabel(user)}</p>
        <button type="button" onClick={() => navigate('workspaces')}>내 워크스페이스 열기</button>
      </section>}
    </main>
  )
}
