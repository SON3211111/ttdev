import { useEffect, useState, type KeyboardEvent } from 'react'
import { AlertTriangle, CalendarDays, Globe, ShieldCheck, Users } from 'lucide-react'
import { canOpenAdmin, canViewAll, teamGet, teamKindLabels, titleLabel, type Team, type TeamMember, type TeamUser } from '../api/team'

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
    else teamGet<Dashboard>('personal/dashboard', controller.signal).then(setPersonal).catch(() => undefined)
    return () => controller.abort()
  }, [user.teamId])

  const count = (value?: unknown[]) => value ? value.length + '건' : '—'
  return <div className="sw-spaces">
    <header className="sw-spaces-head">
      <div className="sw-page-intro">
        <h1 className="sw-page-title">워크스페이스</h1>{user.teamName && <span>{user.teamName}</span>}
      </div>
      <div className="sw-spaces-actions">
        <span className="sw-role-chip"><ShieldCheck size={15} />{user.name} {titleLabel(user)}</span>
        {canOpenAdmin(user) && <button type="button" className="sw-secondary" onClick={openSettings}>관리</button>}
      </div>
    </header>

    <div className="sw-space-cards">
      {!user.teamId && <article className="sw-card sw-space-card sw-space-team sw-clickable" {...cardAction('팀 캘린더 열기', () => openTeam())}>
        <header><span className="sw-space-icon"><Globe size={22} /></span>
          <div><h2>팀 캘린더</h2><p>모든 회사원에게 공개된 업무</p></div>
        </header>
        <p className="sw-space-desc">전체 공개 업무를 팀 캘린더에서 봅니다. 특정 팀의 업무는 아래 전체 팀 현황이나 왼쪽 위 '팀 선택'에서 골라 조회 전용으로 볼 수 있어요.</p>
        <dl className="sw-space-stats">
          <div><dt>팀</dt><dd>{teams.length}개</dd></div>
          <div><dt>오늘(팀 합계)</dt><dd className="sw-blue">{teams.reduce((sum, item) => sum + (item.todayCount ?? 0), 0)}건</dd></div>
          <div><dt>지연(팀 합계)</dt><dd>{teams.reduce((sum, item) => sum + (item.overdueCount ?? 0), 0)}건</dd></div>
        </dl>
      </article>}
      {!user.teamId && <article className="sw-card sw-space-card sw-space-personal sw-clickable" {...cardAction('개인 캘린더 열기', openPersonal)}>
        <header><span className="sw-space-icon"><CalendarDays size={22} /></span>
          <div><h2>{user.name} <b className="sw-private-chip">개인 캘린더</b></h2><p>소속 팀이 없어 본인 캘린더에서 업무를 관리합니다.</p></div>
        </header>
        <p className="sw-space-desc">본인만 보는 업무 캘린더입니다.</p>
        <dl className="sw-space-stats">
          <div><dt>오늘 업무</dt><dd className="sw-blue">{count(personal?.today)}</dd></div>
          <div><dt>이번 주 예정</dt><dd className="sw-green">{count(personal?.week)}</dd></div>
          <div><dt>기한 초과</dt><dd>{count(personal?.overdue)}</dd></div>
        </dl>
      </article>}
      {user.teamId && <article className="sw-card sw-space-card sw-space-team sw-clickable" {...cardAction(teamLabel + ' 공간 열기', () => openTeam())}>
        <header><span className="sw-space-icon"><Users size={22} /></span>
          <div><h2>{user.teamName} <b className="sw-active-chip">{teamLabel}</b></h2>
            <p>{lead ? `팀 리더: ${lead.name}` : '팀장 미지정'}{members.length > 1 ? ` 외 ${members.length - 1}명` : ''}</p></div>
          <span className="sw-public-chip"><Globe size={13} />팀 공개</span>
        </header>
        <p className="sw-space-desc">팀 전체의 일정과 업무 진행 현황을 함께 관리합니다. 등록한 업무는 회의·주간 보고서에 연결됩니다.</p>
        <dl className="sw-space-stats">
          <div><dt>오늘 팀 업무</dt><dd className="sw-blue">{count(team?.today)}</dd></div>
          <div><dt>이번 주 예정</dt><dd className="sw-green">{count(team?.week)}</dd></div>
          <div><dt>참여 팀원</dt><dd>{members.length}명</dd></div>
        </dl>
        <footer><span className="sw-avatars" aria-hidden="true">{members.slice(0, 3).map(member => <i key={member.id}>{member.name[0]}</i>)}
          {members.length > 3 && <i>+{members.length - 3}</i>}</span></footer>
      </article>}
      {/* 구성원은 팀 카드 옆 칸에 둔다(2026-12-21 배치 정리). 칸 높이는 팀 카드에 맞추고 넘치면 안에서 스크롤. */}
      {user.teamId && <section className="sw-card sw-members" aria-labelledby="space-members-title">
        <h2 id="space-members-title"><Users size={18} />{user.teamName} 구성원 ({members.length}명)</h2>
        <ul>{members.map(member => <li key={member.id} className={member.role === 'LEAD' ? 'sw-member-lead' : ''}>
          <span className="sw-avatar">{member.name[0]}</span>
          <span><strong>{member.name} <b>{titleLabel(member)}</b></strong><small>{member.email}</small></span>
        </li>)}</ul>
        {members.length === 0 && <p className="ttech-muted">아직 구성원이 없습니다.</p>}
      </section>}
    </div>

    {allTeams.length > 0 && <section className="sw-card sw-all-teams" aria-labelledby="all-teams-title">
      <h2 id="all-teams-title"><Globe size={18} />전체 팀 현황 <small>{teams.length}개 팀</small></h2>
      <ul>{allTeams.map(item => { const own = item.id === user.teamId; return <li key={item.id} className={'sw-team-tile sw-clickable' + (own ? ' sw-team-tile-own' : '')}
        {...cardAction(own ? item.name + ' ' + teamLabel + ' 공간 열기' : item.name + ' 보기', () => openTeam(own ? undefined : item.id))}>
        <div><strong>{item.name}{own && <b className="sw-active-chip">{teamLabel}</b>}</strong><small>{teamKindLabels[item.kind]} · {item.location}</small></div>
        <p>{item.leadName ? `팀장 ${item.leadName}` : <span className="sw-warn"><AlertTriangle size={13} />팀장 미지정</span>} · {item.memberCount}명</p>
        <p className="sw-tile-stats"><span>오늘 {item.todayCount}</span><span className={item.overdueCount ? 'sw-tile-late' : ''}>지연 {item.overdueCount}</span></p>
      </li> })}</ul>
    </section>}

    {sharedDepartments.length > 0 && <section className="sw-card sw-all-teams" aria-labelledby="shared-calendars-title">
      <h2 id="shared-calendars-title"><Globe size={18} />티앤테크</h2>
      <ul>{sharedDepartments.map(item => <li key={item.id} className="sw-team-tile sw-clickable"
        {...cardAction(item.name + ' 캘린더 열기', () => openCalendar(item.id))}>
        <div><strong>{item.name}</strong><small>전체 공개 업무</small></div>
      </li>)}</ul>
    </section>}

  </div>
}
