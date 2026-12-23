import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, ChevronDown, ChevronRight, CircleHelp, LayoutGrid, LogOut, Menu, Palette, Search, ShieldCheck, UserRound, X } from 'lucide-react'
import { todayOpenLabel, type View, type WorkDetailLocation } from './smartwork-data'
import TrashButton from './TrashDialog'
import { NotificationMenu } from './NotificationCenter'
import type { Notices } from './notifications'
import BackButton from './BackButton'
import { titleLabel, type TeamUser } from '../api/team'
import { setSettingsSection, settingsTitles, useSettingsSection, type SettingsSection } from './settings-section'

// 프로필 메뉴에서 바로 여는 설정(2026-12-18). 조직 관리는 사이드바에 있습니다.
const profileLinks = [['profile', UserRound], ['display', Palette], ['security', ShieldCheck], ['help', CircleHelp]] as const

export function Brand({ short = false }: { short?: boolean }) {
  return <span className="sw-brand"><span className="sw-brand-mark"><Box size={22} aria-hidden="true" /></span>
    <span><strong>{short ? 'T&T SALES SCHEDULE' : '(주)티앤테크'}</strong><small>{short ? '업무 스케줄 관리' : '스마트워크 포털'}</small></span>
  </span>
}

// 휴대폰 윗줄에 보이는 화면 이름(본문 큰 제목은 휴대폰에서 숨김).
const pageTitles: Partial<Record<View, string>> = { workspace: '워크스페이스', calendar: '캘린더', board: '업무', dashboard: '대시보드', today: todayOpenLabel,
  notifications: '알림', overdue: '지연 업무', completed: '완료 업무', clients: '업체 관리', reports: '회의·보고서', settings: '설정' }

export default function TopHeader({ portal, view, navigate, openWorkspace, search, setSearch, notices, onMenu, user, logout, spaceName, openWork, back, picker }: {
  portal: boolean; view: View; navigate: (view: View) => void; openWorkspace: () => void
  search: string; setSearch: (value: string) => void; notices: Notices; onMenu: () => void
  user?: TeamUser | null; logout: () => void; spaceName?: string
  openWork?: (route: WorkDetailLocation) => void
  back?: { run: () => void; fallback: string }
  /** 휴대폰 캘린더: 화면 이름 아래 공간 이름 대신 놓는 캘린더 목록 */
  picker?: ReactNode
}) {
  // 휴대폰: 검색창 대신 공간 이름과 검색 아이콘을 보여 주고, 아이콘을 누르면 검색창이 윗줄 전체로 열립니다(Smartwork.css 720px).
  const [searching, setSearching] = useState(false)
  // 프로필 메뉴는 바깥을 누르거나 Esc로도 닫습니다(details는 스스로 닫히지 않음). 누른 곳이 이벤트를 막아도 닫히게 capture로 듣습니다.
  const profile = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (profile.current?.open && !profile.current.contains(event.target as Node)) profile.current.open = false }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !profile.current?.open) return
      profile.current.open = false
      profile.current.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape) }
  }, [])
  const section = useSettingsSection()
  const openSettings = (next: SettingsSection) => { setSettingsSection(next); navigate('settings') }
  // 설정 화면은 조직 관리(관리자)와 '설정' 한 화면(내 정보·화면 설정·보안·도움말, 2026-12-21) 둘뿐입니다.
  const orgAdminPart = !!user?.isAdmin && (section ?? 'admin') === 'admin'
  const title = view === 'settings' ? (orgAdminPart ? settingsTitles.admin : '설정') : pageTitles[view]
  return <header className={`sw-top ${portal ? 'sw-portal-top' : ''}${searching ? ' sw-top-searching' : ''}`}>
    <button className="sw-icon-button sw-mobile-menu" type="button" aria-label="메뉴 열기" onClick={onMenu}><Menu size={20} /></button>
    {portal ? <>
      <button className="sw-brand-button" type="button" onClick={() => navigate('portal')} aria-label="홈"><Brand /></button>
      {/* 캘린더·워크스페이스·회의·보고서는 아래 바로가기 카드와 겹쳐 상단 메뉴에서는 뺐습니다. */}
    </> : <>
      {back && <span className="sw-top-back"><BackButton onBack={back.run} fallback={back.fallback} /></span>}
      <div className="sw-top-title"><strong>{title ?? 'T&T'}</strong>{picker ?? (spaceName && <small>{spaceName}</small>)}</div>
      {spaceName && <p className="sw-breadcrumb"><span>{spaceName}</span><ChevronRight size={14} aria-hidden="true" /><strong><i aria-hidden="true" />스케줄 관리</strong></p>}
      <form className="sw-search" onSubmit={event => { event.preventDefault(); navigate('calendar') }}>
        <Search size={17} aria-hidden="true" /><input aria-label="전역 업무 검색" placeholder="업체명, 업무 내용으로 검색…" value={search} onChange={event => setSearch(event.target.value)}
          autoFocus={searching} />
        <button type="button" className="sw-search-close" aria-label="검색 닫기" onClick={() => { setSearch(''); setSearching(false) }}><X size={18} /></button>
      </form>
      <button type="button" className="sw-icon-button sw-search-open" aria-label="검색" onClick={() => setSearching(true)}><Search size={20} /></button>
    </>}
    <div className="sw-top-actions">
      {user && <NotificationMenu notices={notices} showAll={() => navigate('notifications')} current={view === 'notifications'} />}
      {user ? <details className="sw-profile" ref={profile}>
        <summary aria-label={user.name + ' 프로필'}><span className="sw-avatar">{user.name[0]}</span><span><strong>{user.name}</strong><small>{user.membershipTeamId ? user.teamName : '회사'} · {titleLabel(user)}</small></span><ChevronDown size={14} /></summary>
        {/* 메뉴 항목을 고르면 드롭다운을 닫습니다. 같은 화면 틀 안에서 이동하면 열린 메뉴가 다음 화면을 가리기 때문입니다. */}
        <div onClick={event => event.currentTarget.closest('details')?.removeAttribute('open')}>
          {profileLinks.map(([id, Icon]) => <button key={id} type="button" aria-current={view === 'settings' && section === id ? 'page' : undefined}
            onClick={() => openSettings(id)}><Icon size={16} aria-hidden="true" />{settingsTitles[id]}</button>)}
          {/* 휴지통(2026-12-22 사용자 결정): 내가 담당한 지운 업무를 팝업으로. 관리자는 업무를 맡지 않아 숨긴다. */}
          {!user.isAdmin && openWork && <TrashButton openDetail={openWork} />}
          <hr />
          <button type="button" onClick={openWorkspace}><LayoutGrid size={16} aria-hidden="true" />내 워크스페이스</button>
          <button type="button" onClick={logout}><LogOut size={16} aria-hidden="true" />로그아웃</button>
        </div>
      </details> : <button type="button" className="sw-secondary" onClick={openWorkspace}>로그인</button>}
    </div>
  </header>
}
