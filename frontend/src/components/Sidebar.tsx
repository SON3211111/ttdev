import { Building2, CalendarDays, ClipboardList, Columns3, Gauge, House, LayoutGrid, Network } from 'lucide-react'
import { Brand } from './TopHeader'
import { workTabViews, type View } from './smartwork-data'
import type { Team } from '../api/team'
import { setSettingsSection, useSettingsSection } from './settings-section'

// 오늘·지연·완료 업무와 알림은 '업무' 안의 탭(workTabViews)입니다. 위쪽 알림 종의 '알림 전체 보기'도 그 탭으로 갑니다.
// 대시보드(2026-12-17 다시 분리)는 팀 공간의 이번 주 현황, 팀이 없는 회사 관리자는 전사 현황.
const links = [
  ['portal', '홈', House], ['workspace', '워크스페이스', LayoutGrid], ['calendar', '캘린더', CalendarDays], ['board', '업무', Columns3], ['dashboard', '대시보드', Gauge],
  ['clients', '업체 관리', Building2], ['reports', '회의·보고서', ClipboardList], ['settings', '조직 관리', Network],
] as const
// 설정 메뉴는 2026-12-18에 머리글 프로필 메뉴(내 정보·화면 설정·보안·도움말)로 옮겼고, 사이드바에는 관리자용 '조직 관리'만 남깁니다.

// 와이어프레임처럼 사이드바 맨 위에서 팀 공간과 개인 공간을 전환합니다. 업체 관리는 영업형 팀에만, 보고서는 팀 공간에만 있습니다.
export default function Sidebar({ view, navigate, overdue, open, close, signedIn, personal, teamName, userName, showClients, showDashboard,
  teams, currentTeamId, ownTeamId, selectTeam, orgAdmin = false }: {
  view: View; navigate: (view: View) => void; overdue: number; open: boolean; close: () => void
  signedIn: boolean; personal: boolean; teamName?: string; userName?: string; showClients: boolean; showDashboard: boolean
  teams?: Team[]; currentTeamId?: number; ownTeamId?: number; selectTeam: (id: number) => void; orgAdmin?: boolean
}) {
  const section = useSettingsSection()
  const own = teams?.find(team => team.id === ownTeamId)
  const others = teams?.filter(team => team.id !== ownTeamId) ?? []
  // 대시보드는 팀 공간에만 있습니다(팀 업무·팀원별 현황).
  const visible = links.filter(([id]) => signedIn
    ? (showClients || id !== 'clients') && (showDashboard || id !== 'dashboard') && (orgAdmin || id !== 'settings')
    : id === 'portal' || id === 'workspace' || id === 'calendar' || id === 'reports')
  return <><aside className={`sw-sidebar ${open ? 'sw-sidebar-open' : ''}`} aria-label="워크스페이스 메뉴">
    <div className="sw-sidebar-brand"><button type="button" onClick={() => { navigate('portal'); close() }}><Brand short /></button>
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
    <nav aria-label="업무 메뉴">{visible.map(([id, label, Icon]) => {
      // 업무에는 지연 건수만 붉게 붙입니다(오늘·완료 건수는 업무 안의 탭에 있음).
      const count = id === 'board' ? overdue : 0
      const current = id === 'board' ? workTabViews.includes(view) : id === 'settings' ? view === id && (section ?? 'admin') === 'admin' : view === id
      return <button type="button" key={id} aria-current={current ? 'page' : undefined} onClick={() => {
        if (id === 'settings') setSettingsSection('admin')
        navigate(id); close()
      }}>
        <Icon size={17} aria-hidden="true" /><span>{label}</span>{count > 0 && <b className="sw-nav-danger" title={`지연 ${count}건`}>{count}</b>}
      </button>
    })}</nav>
  </aside>{open && <button className="sw-sidebar-overlay" type="button" onClick={close} aria-label="메뉴 닫기" />}</>
}
