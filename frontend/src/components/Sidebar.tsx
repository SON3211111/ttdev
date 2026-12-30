import { AdminIcon, CalendarIcon, CompanyIcon, DashboardIcon, HomeIcon, ReportIcon, SettingsIcon, WorkIcon, WorkspaceIcon } from './menu-icons'
import { Brand } from './TopHeader'
import { workTabViews, type View } from './smartwork-data'
import type { TeamName } from '../api/team'
import { setSettingsSection, useSettingsSection } from './settings-section'

// 오늘·지연·완료 업무와 알림은 '업무' 안의 탭(workTabViews)입니다. 위쪽 알림 종의 '알림 전체 보기'도 그 탭으로 갑니다.
// 대시보드(2026-12-17 다시 분리)는 팀 공간의 이번 주 현황, 팀이 없는 회사 관리자는 전사 현황.
// 메뉴마다 [키, 화면, 이름, 아이콘]. '관리'와 '설정'은 같은 설정 화면(settings)의 다른 부분을 엽니다.
const links = [
  ['portal', 'portal', '홈', HomeIcon], ['workspace', 'workspace', '워크스페이스', WorkspaceIcon], ['calendar', 'calendar', '캘린더', CalendarIcon],
  ['board', 'board', '업무', WorkIcon], ['dashboard', 'dashboard', '대시보드', DashboardIcon],
  ['clients', 'clients', '업체 관리', CompanyIcon], ['reports', 'reports', '회의·보고서', ReportIcon],
  ['admin', 'settings', '관리', AdminIcon], ['settings', 'settings', '설정', SettingsIcon],
] as const
// 2026-12-18에 사이드바 '설정'을 빼고 프로필 메뉴로 옮겼다가 2026-12-21에 다시 넣었습니다(모든 사용자).
// '설정'은 내 정보·화면 설정·보안·도움말을 한 화면에 함께 보여 주고, '관리'는 관리자와 관리 권한을 받은 직원만 봅니다.

// 와이어프레임처럼 사이드바 맨 위에서 팀 공간과 개인 공간을 전환합니다. 업체 관리는 영업형 팀에만, 보고서는 팀 공간에만 있습니다.
export default function Sidebar({ view, navigate, overdue, open, close, signedIn, personal, teamName, userName, showClients, showDashboard,
  teams, currentTeamId, ownTeamId, selectTeam, orgAdmin = false }: {
  view: View; navigate: (view: View) => void; overdue: number; open: boolean; close: () => void
  signedIn: boolean; personal: boolean; teamName?: string; userName?: string; showClients: boolean; showDashboard: boolean
  teams?: TeamName[]; currentTeamId?: number; ownTeamId?: number; selectTeam: (id: number) => void; orgAdmin?: boolean
}) {
  const section = useSettingsSection()
  const own = teams?.find(team => team.id === ownTeamId)
  const others = teams?.filter(team => team.id !== ownTeamId) ?? []
  // 대시보드는 팀 공간에만 있습니다(팀 업무·팀원별 현황).
  const visible = links.filter(([id]) => signedIn
    ? (showClients || id !== 'clients') && (showDashboard || id !== 'dashboard') && (orgAdmin || id !== 'admin')
    : id === 'portal' || id === 'workspace' || id === 'calendar' || id === 'reports')
  // 설정 화면에서 지금 보이는 부분. 관리자가 아니면 조직 관리는 열리지 않습니다(SettingsPage와 같은 규칙).
  const part = section && (section !== 'admin' || orgAdmin) ? section : orgAdmin ? 'admin' : 'profile'
  return <><aside className={`sw-sidebar ${open ? 'sw-sidebar-open' : ''}`} aria-label="워크스페이스 메뉴">
    <div className="sw-sidebar-brand"><button type="button" aria-label="홈" title="홈" onClick={() => { navigate('portal'); close() }}><Brand /></button>
    </div>
    {/* 팀/개인 전환은 캘린더의 팀·개인 버튼으로 합니다. 전사 조회 권한이 있으면 볼 팀을 여기서 고릅니다. */}
    {signedIn && <div className="sw-space-switch">
      <p className="sw-space-name"><i aria-hidden="true" />{personal ? '개인 캘린더 (' + (userName ?? '나') + ')' : teamName ?? '팀'}</p>
      {teams && teams.length > 1 && <label className="sw-team-select"><span>팀 선택</span>
        <select aria-label="팀 공간 선택" value={personal ? '' : currentTeamId ?? ''} onChange={event => selectTeam(Number(event.target.value))}>
          {(personal || currentTeamId === undefined) && <option value="" disabled>팀을 고르세요</option>}
          {own && <optgroup label="내 팀"><option value={own.id}>{own.name}</option></optgroup>}
          <optgroup label="다른 팀 (조회 전용)">{others.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</optgroup>
        </select></label>}
    </div>}
    <nav aria-label="업무 메뉴">{visible.map(([id, target, label, Icon]) => {
      // 업무에는 지연 건수만 붉게 붙입니다(오늘·완료 건수는 업무 안의 탭에 있음).
      const count = id === 'board' ? overdue : 0
      const current = id === 'board' ? workTabViews.includes(view)
        : id === 'admin' ? view === 'settings' && part === 'admin'
        : id === 'settings' ? view === 'settings' && part !== 'admin'
        : view === target
      return <button type="button" key={id} aria-current={current ? 'page' : undefined} onClick={() => {
        if (id === 'admin') setSettingsSection('admin')
        // 설정은 한 화면이라 늘 맨 위(내 정보)부터 엽니다.
        if (id === 'settings') setSettingsSection('profile')
        navigate(target); close()
      }}>
        <Icon size={20} /><span>{label}</span>{count > 0 && <b className="sw-nav-danger" title={`지연 ${count}건`}>{count}</b>}
      </button>
    })}</nav>
  </aside>{open && <button className="sw-sidebar-overlay" type="button" onClick={close} aria-label="메뉴 닫기" />}</>
}
