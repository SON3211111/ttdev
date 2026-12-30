import { useEffect, useState, type KeyboardEvent } from 'react'
import { canOpenAdmin, canViewAll, teamGet, teamKindLabels, titleLabel, type Team, type TeamMember, type TeamUser } from '../api/team'
import './WorkspaceHome.css'

type Dashboard = { today: unknown[]; week: unknown[]; month: unknown[]; overdue: unknown[] }

// 카드를 버튼처럼 동작하게 하는 속성(클릭·Enter·Space, 포커스, 접근성 이름).
function cardAction(label: string, open: () => void) {
  return {
    role: 'button', tabIndex: 0, 'aria-label': label, onClick: open,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        open()
      }
    },
  }
}

// 캘린더 하나: 누르면 그 캘린더로 간다. 숫자는 오늘·이번 주·기한 초과 순서로 모든 줄이 같다.
function SpaceRow({ name, tag, note, stats, open }: { name: string; tag?: string; note: string; stats: [string, string | number, boolean?][]; open: () => void }) {
  return <article className="sw-ws-space" {...cardAction(name.replace(/ 캘린더$/, '') + ' 캘린더 열기', open)}>
    <div><h2>{name}{tag && <b>{tag}</b>}</h2><p>{note}</p></div>
    <dl>{stats.map(([label, value, late]) => <div key={label}><dt>{label}</dt><dd className={late ? 'is-late' : undefined}>{value}</dd></div>)}</dl>
  </article>
}

// 관리자·대표·본부장에게는 아래에 '전체 팀 현황(조회 전용)'을 함께 보여줍니다.
export default function WorkspaceHome({ user, teams, calendarDepartments, members, openTeam, openCalendar, openPersonal, openSettings }: {
  user: TeamUser; teams: Team[]; members: TeamMember[]
  calendarDepartments: Pick<Team, 'id' | 'name' | 'kind'>[]
  openTeam: (id?: number) => void; openCalendar: (id: number) => void; openPersonal: () => void; openSettings: () => void
}) {
  const [team, setTeam] = useState<Dashboard>()
  const [personal, setPersonal] = useState<Dashboard>()
  const lead = members.find(member => member.role === 'LEAD')
  const teamLabel = user.membershipTeamId ? '내 팀' : '담당 팀'
  // 전체 팀 현황에는 내 팀도 함께 보여줍니다(맨 앞, '내 팀' 표시). 다른 팀은 조회 전용입니다.
  const allTeams = canViewAll(user) ? [...teams.filter(item => item.id === user.teamId), ...teams.filter(item => item.id !== user.teamId)] : []
  const sharedDepartments = canViewAll(user) ? [] : calendarDepartments.filter(item => item.id !== user.teamId)

  useEffect(() => {
    const controller = new AbortController()
    if (user.teamId) teamGet<Dashboard>('dashboard', controller.signal).then(setTeam).catch(() => undefined)
    teamGet<Dashboard>('personal/dashboard', controller.signal).then(setPersonal).catch(() => undefined)
    return () => controller.abort()
  }, [user.teamId])

  const count = (value?: unknown[]) => value ? value.length + '건' : '—'
  const sum = (key: 'todayCount' | 'overdueCount') => teams.reduce((total, item) => total + (item[key] ?? 0), 0)
  const stats = (data?: Dashboard): [string, string, boolean?][] => [['오늘 업무', count(data?.today)], ['이번 주 예정', count(data?.week)], ['기한 초과', count(data?.overdue), !!data?.overdue.length]]
  return <div className="sw-spaces">
    <header className="sw-spaces-head">
      <div className="sw-page-intro">
        <h1 className="sw-page-title">워크스페이스</h1>{user.teamName && <span>{user.teamName}</span>}
      </div>
      {canOpenAdmin(user) && <div className="sw-spaces-actions"><button type="button" className="sw-secondary" onClick={openSettings}>관리</button></div>}
    </header>

    <div className={'sw-ws-board' + (user.teamId ? ' has-members' : '')}>
      <div className="sw-ws-own">
        {user.teamId
          ? <SpaceRow name={user.teamName ?? '팀'} tag={teamLabel} note={(lead ? '팀장 ' + lead.name : '팀장 미지정') + ' · 팀원과 함께 보는 일정과 업무'} stats={stats(team)} open={() => openTeam()} />
          : <SpaceRow name="팀 캘린더" note="모든 직원에게 공개된 업무 · 숫자는 전체 팀 합계" open={() => openTeam()}
              stats={[['팀', teams.length + '개'], ['오늘 업무', sum('todayCount') + '건'], ['기한 초과', sum('overdueCount') + '건', sum('overdueCount') > 0]]} />}
        {/* 개인 캘린더는 팀이 있는 직원에게도 보인다(2026-12-30 사용자 요청). */}
        <SpaceRow name="개인 캘린더" tag="나만 보기" note={user.name + ' 님만 보는 일정과 업무'} stats={stats(personal)} open={openPersonal} />
      </div>
      {user.teamId && <section className="sw-ws-members" aria-labelledby="space-members-title">
        <h2 id="space-members-title">구성원<span>{members.length}</span></h2>
        <ul>{members.map(member => <li key={member.id}>
          <strong>{member.name}<b className={member.role === 'LEAD' ? 'is-lead' : undefined}>{titleLabel(member)}</b></strong><small title={member.email}>{member.email}</small>
        </li>)}</ul>
        {members.length === 0 && <p className="ttech-muted">아직 구성원이 없습니다.</p>}
      </section>}
    </div>

    {allTeams.length > 0 && <section className="sw-ws-teams" aria-labelledby="all-teams-title">
      <h2 id="all-teams-title">전체 팀 현황<span>{teams.length}</span></h2>
      <ul>{allTeams.map(item => { const own = item.id === user.teamId; return <li key={item.id} className="sw-ws-team"
        {...cardAction(own ? item.name + ' ' + teamLabel + ' 공간 열기' : item.name + ' 보기', () => openTeam(own ? undefined : item.id))}>
        <strong>{item.name}{own && <b>{teamLabel}</b>}</strong><small>{teamKindLabels[item.kind]} · {item.location}</small>
        <span>{item.leadName ? '팀장 ' + item.leadName : <em>팀장 미지정</em>} · {item.memberCount}명</span>
        <span>오늘 {item.todayCount}건</span><span className={item.overdueCount ? 'is-late' : undefined}>기한 초과 {item.overdueCount}건</span>
      </li> })}</ul>
    </section>}

    {sharedDepartments.length > 0 && <section className="sw-ws-teams" aria-labelledby="shared-calendars-title">
      <h2 id="shared-calendars-title">다른 팀 캘린더<small>전체 공개 업무만 보입니다</small></h2>
      <ul className="is-names">{sharedDepartments.map(item => <li key={item.id} className="sw-ws-team"
        {...cardAction(item.name + ' 캘린더 열기', () => openCalendar(item.id))}><strong>{item.name}</strong></li>)}</ul>
    </section>}
  </div>
}
