import { ChevronRight } from 'lucide-react'
import { AdminIcon, CompanyIcon, DashboardIcon, LogoutIcon, ReportIcon, SettingsIcon } from './menu-icons'
import TrashButton from './TrashDialog'
import { canOpenAdmin, titleLabel, type TeamName, type TeamUser } from '../api/team'
import { setSettingsSection, useSettingsSection, type SettingsSection } from './settings-section'
import type { View, WorkDetailLocation } from './smartwork-data'
import { useBackClose } from './use-back-close'

// 휴대폰 아래 탭의 '전체' 화면(2026-12-22 사용자 결정 B안: 토스·카카오뱅크의 '전체' 탭처럼).
// 전에는 PC 사이드바를 서랍으로 띄웠는데, 아래 탭과 메뉴가 겹치고 왼쪽에서 나와 엄지로 쓰기 불편했다.
// 여기에는 아래 탭에 없는 메뉴와, 휴대폰에서 찾기 어려운 프로필 메뉴(설정·휴지통·로그아웃)를 모은다.
// 내 정보·화면 설정·보안·도움말은 한 화면이라 PC 프로필 메뉴처럼 '설정' 한 줄로 묶었다(2026-12-28).

export default function MobileAllMenu({ user, view, navigate, close, logout, openWork, personal, teamName, teams, currentTeamId, ownTeamId, selectTeam,
  showClients, showDashboard }: {
  user: TeamUser; view: View; navigate: (view: View) => void; close: () => void; logout: () => void
  openWork: (route: WorkDetailLocation) => void; personal: boolean; teamName?: string
  teams?: TeamName[]; currentTeamId?: number; ownTeamId?: number; selectTeam: (id: number) => void; showClients: boolean; showDashboard: boolean
}) {
  const own = teams?.find(team => team.id === ownTeamId)
  const others = teams?.filter(team => team.id !== ownTeamId) ?? []
  const section = useSettingsSection()
  useBackClose(true, close)
  // '관리'와 설정은 같은 화면(settings)의 다른 부분이다(TopHeader와 같은 규칙).
  const inSettings = view === 'settings' && !(canOpenAdmin(user) && (section ?? 'admin') === 'admin')
  const openSettings = (section: SettingsSection) => { setSettingsSection(section); navigate('settings') }
  const menus: [string, string, typeof ReportIcon, () => void][] = [
    ['reports', '회의·보고서', ReportIcon, () => navigate('reports')],
    ...showDashboard ? [['dashboard', '대시보드', DashboardIcon, () => navigate('dashboard')] as [string, string, typeof ReportIcon, () => void]] : [],
    ...showClients ? [['clients', '업체 관리', CompanyIcon, () => navigate('clients')] as [string, string, typeof ReportIcon, () => void]] : [],
    ...canOpenAdmin(user) ? [['admin', '관리', AdminIcon, () => openSettings('admin')] as [string, string, typeof ReportIcon, () => void]] : [],
  ]
  return <section className="sw-all" aria-label="전체 메뉴">
    <header className="sw-all-profile">
      <span className="sw-avatar" aria-hidden="true">{user.name[0]}</span>
      <p><strong>{user.name}</strong><small>{user.membershipTeamId ? user.teamName : '회사'} · {titleLabel(user)}</small></p>
    </header>
    {teams && teams.length > 1 && <label className="sw-all-team"><span>보고 있는 팀</span>
      <select value={personal ? '' : currentTeamId ?? ''} onChange={event => { selectTeam(Number(event.target.value)); close() }}>
        {(personal || currentTeamId === undefined) && <option value="" disabled>{personal ? '개인 캘린더' : '팀을 고르세요'}</option>}
        {own && <optgroup label="내 팀"><option value={own.id}>{own.name}</option></optgroup>}
        <optgroup label="다른 팀 (조회 전용)">{others.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</optgroup>
      </select></label>}
    {(!teams || teams.length <= 1) && teamName && <p className="sw-all-team"><span>보고 있는 팀</span><b>{personal ? '개인 캘린더' : teamName}</b></p>}

    <h2>메뉴</h2>
    <ul className="sw-all-list">{menus.map(([id, label, Icon, go]) => <li key={id}>
      <button type="button" aria-current={view === id ? 'page' : undefined} onClick={go}>
        <Icon size={19} /><span>{label}</span><ChevronRight size={17} aria-hidden="true" /></button></li>)}
    </ul>

    <h2>내 계정</h2>
    <ul className="sw-all-list">
      <li><button type="button" aria-current={inSettings ? 'page' : undefined} onClick={() => openSettings('profile')}>
        <SettingsIcon size={19} /><span>설정</span><ChevronRight size={17} aria-hidden="true" /></button></li>
      {/* 휴지통: 관리자에게도 보인다(2026-12-24, 프로필 메뉴와 같음). */}
      <li><TrashButton openDetail={route => { close(); openWork(route) }} /></li>
    </ul>

    <ul className="sw-all-list sw-all-logout"><li><button type="button" onClick={logout}><LogoutIcon size={19} /><span>로그아웃</span></button></li></ul>
  </section>
}
