import { CalendarDays, ClipboardList, Columns3, House, LayoutList } from 'lucide-react'
import { workTabViews, type View } from './smartwork-data'

// 휴대폰 아래 탭 바(720px 이하에서만 보임, Smartwork.css). 앱처럼 자주 쓰는 화면을 엄지로 바로 오가고,
// 나머지 메뉴(업체·설정 등)는 '전체'에서 메뉴 서랍으로 엽니다. 오늘·지연·완료 업무는 '업무' 안의 탭이고, 대시보드는 '전체' 메뉴에 있습니다.
const tabs = [
  ['portal', '홈', House], ['calendar', '캘린더', CalendarDays], ['board', '업무', Columns3], ['reports', '회의·보고', ClipboardList],
] as const

export default function MobileTabBar({ view, navigate, openMenu, menuOpen, badge }: {
  view: View; navigate: (view: View) => void; openMenu: () => void; menuOpen: boolean; badge?: number
}) {
  const here = (id: View) => id === 'board' ? workTabViews.includes(view) : id === view
  const inTabs = tabs.some(([id]) => here(id))
  return <nav className="sw-tabbar" aria-label="주요 화면">
    {tabs.map(([id, label, Icon]) => <button type="button" key={id} aria-current={here(id) && !menuOpen ? 'page' : undefined} onClick={() => navigate(id)}>
      <Icon size={22} aria-hidden="true" /><span>{label}</span>{id === 'board' && !!badge && <b aria-label={`지연 ${badge}건`}>{badge > 99 ? '99+' : badge}</b>}
    </button>)}
    <button type="button" aria-current={(!inTabs || menuOpen) ? 'page' : undefined} aria-expanded={menuOpen} onClick={openMenu}>
      <LayoutList size={22} aria-hidden="true" /><span>전체</span>
    </button>
  </nav>
}
