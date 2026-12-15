// 알림 센터(2026-12-11): 서버 알림(GET notifications)을 종 버튼 목록과 알림 화면에 보여 줍니다.
// 항목을 누르면 읽음으로 바꾸고 그 업무·회의록·화면으로 갑니다. 1분마다, 그리고 탭으로 돌아올 때 새로 읽습니다.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BadgeCheck, Bell, CheckCheck, CircleAlert, ClipboardList, FileSignature, PencilLine, UserPlus } from 'lucide-react'
import type { Notice, Notices } from './notifications'


const icons: Record<string, ReactNode> = {
  ASSIGNED: <UserPlus size={16} />, CHANGED: <PencilLine size={16} />, APPROVAL: <FileSignature size={16} />, APPROVED: <BadgeCheck size={16} />,
  REPORT: <ClipboardList size={16} />, OVERDUE: <CircleAlert size={16} />, REMINDER: <Bell size={16} />, BACKUP_FAILED: <CircleAlert size={16} />, BACKUP_STALE: <CircleAlert size={16} />,
}

function when(value: string) {
  const minutes = Math.floor((Date.now() - Date.parse(value)) / 60_000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return `${minutes}분 전`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}시간 전`
  if (minutes < 48 * 60) return '어제'
  return new Date(value).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })
}

function NoticeList({ items, go, limit }: { items: Notice[]; go: (notice: Notice) => void; limit?: number }) {
  return <ul className="sw-notice-list">{items.slice(0, limit).map(item => <li key={item.id} className={item.readAt ? undefined : 'is-unread'}>
    <button type="button" onClick={() => go(item)}>
      <span className={`sw-notice-icon is-${item.kind.toLowerCase()}`} aria-hidden="true">{icons[item.kind] ?? <Bell size={16} />}</span>
      <span className="sw-notice-text"><strong>{item.title}</strong>{item.body && <small>{item.body}</small>}</span>
      <time dateTime={item.createdAt}>{when(item.createdAt)}</time>
      {!item.readAt && <i className="sw-notice-dot" aria-label="안 읽음" />}
    </button>
  </li>)}</ul>
}

// 종 버튼: 최근 알림 8개. 바깥을 누르거나 Esc로 닫습니다.
export function NotificationMenu({ notices, showAll, current }: { notices: Notices; showAll: () => void; current: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  return <div className="sw-alert-menu" ref={ref}>
    <button className="sw-icon-button sw-bell" type="button" aria-label={`알림, 안 읽은 알림 ${notices.unread}건`} aria-expanded={open} aria-current={current ? 'page' : undefined} onClick={() => setOpen(value => !value)}>
      <Bell size={20} />{notices.unread > 0 && <b>{notices.unread > 99 ? '99+' : notices.unread}</b>}
    </button>
    {open && <div className="sw-alert-panel sw-notice-panel" role="dialog" aria-label="알림 목록">
      <header><strong>알림</strong><span>안 읽음 {notices.unread}건</span>
        {notices.unread > 0 && <button type="button" className="sw-notice-readall" onClick={() => notices.read()}><CheckCheck size={14} />모두 읽음</button>}</header>
      {notices.items.length ? <NoticeList items={notices.items} limit={8} go={notice => { setOpen(false); notices.go(notice) }} />
        : <p className="sw-alert-empty">{notices.loaded ? '알림이 없습니다.' : '알림을 불러오는 중…'}</p>}
      <footer><button type="button" onClick={() => { setOpen(false); showAll() }}>알림 전체 보기</button></footer>
    </div>}
  </div>
}

// 알림 화면: [알림 센터 | 오늘 알림 업무] 탭. 알림 센터는 최근 30일 알림([전체 | 안 읽음] 거르기),
// 오늘 알림 업무는 예전 화면 그대로(지금 공간에서 오늘 알림이 울린 업무 카드, 팀원 업무 포함). 고른 탭은 이 브라우저 탭에 기억합니다.
export function NotificationPage({ notices, taskCount, tasks }: { notices: Notices; taskCount: number; tasks: ReactNode }) {
  const [tab, setTab] = useState(() => sessionStorage.getItem('ttech-notice-tab') === 'tasks' ? 'tasks' : 'center')
  const choose = (value: 'center' | 'tasks') => { sessionStorage.setItem('ttech-notice-tab', value); setTab(value) }
  return <>
    <div className="sw-rp-tabs sw-notice-tabs" role="group" aria-label="알림 보기">
      <button type="button" aria-pressed={tab === 'center'} onClick={() => choose('center')}>알림 센터{notices.unread > 0 && <small>{notices.unread}</small>}</button>
      <button type="button" aria-pressed={tab === 'tasks'} onClick={() => choose('tasks')}>오늘 알림 업무{taskCount > 0 && <small>{taskCount}</small>}</button>
    </div>
    {tab === 'tasks' ? tasks : <NoticeCenter notices={notices} />}
  </>
}

function NoticeCenter({ notices }: { notices: Notices }) {
  const [unreadOnly, setUnreadOnly] = useState(false)
  const shown = unreadOnly ? notices.items.filter(item => !item.readAt) : notices.items
  return <section className="sw-card sw-module sw-notice-page" aria-labelledby="notice-title">
    <header className="sw-notice-head">
      <div><h2 id="notice-title">알림</h2><p>업무 배정·변경, 주간보고, 업무 알림을 모아 봅니다. 30일이 지나면 지워져요.</p></div>
      <div className="sw-board-options">
        <div className="sw-mode" role="group" aria-label="알림 거르기">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>전체 {notices.items.length}</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>안 읽음 {notices.unread}</button>
        </div>
        <button type="button" className="sw-secondary sw-dash-link" disabled={!notices.unread} onClick={() => notices.read()}><CheckCheck size={15} />모두 읽음</button>
      </div>
    </header>
    {shown.length ? <NoticeList items={shown} go={notices.go} />
      : <p className="sw-empty" role="status">{!notices.loaded ? '알림을 불러오는 중…' : unreadOnly ? '안 읽은 알림이 없어요.' : '알림이 없어요.'}</p>}
  </section>
}
