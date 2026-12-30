// 알림 센터(2026-12-11): 서버 알림(GET notifications)을 종 버튼 목록과 알림 화면에 보여 줍니다.
// 항목을 누르면 읽음으로 바꾸고 그 업무·회의록·화면으로 갑니다. 1분마다, 그리고 탭으로 돌아올 때 새로 읽습니다.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCheck } from 'lucide-react'
import { AddPersonIcon, AlertIcon, ApprovedIcon, BellIcon, EditIcon, ReportIcon, TaskIcon } from './menu-icons'
import type { Notice, Notices } from './notifications'


const icons: Record<string, ReactNode> = {
  ASSIGNED: <AddPersonIcon size={18} />, COLLAB: <AddPersonIcon size={18} />, CHANGED: <EditIcon size={18} />, APPROVAL: <TaskIcon size={18} />, APPROVED: <ApprovedIcon size={18} />,
  REPORT: <ReportIcon size={18} />, OVERDUE: <AlertIcon size={18} />, REMINDER: <BellIcon size={18} />, BACKUP_FAILED: <AlertIcon size={18} />, BACKUP_STALE: <AlertIcon size={18} />,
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
  return <ul className="sw-notice-list">{items.slice(0, limit).map(item => <li key={item.id} className={[item.readAt ? '' : 'is-unread', item.gone ? 'is-gone' : ''].join(' ').trim() || undefined}>
    <button type="button" onClick={() => go(item)} title={item.gone ? '지워졌거나 더는 볼 수 없는 업무라 열 수 없어요' : undefined}>
      <span className={`sw-notice-icon is-${item.kind.toLowerCase()}`} aria-hidden="true">{icons[item.kind] ?? <BellIcon size={18} />}</span>
      <span className="sw-notice-text"><strong>{item.title}</strong>{item.body && <small>{item.body}</small>}{item.gone && <em className="sw-notice-gone">삭제됐거나 볼 수 없는 업무</em>}</span>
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
      <BellIcon size={22} />{notices.unread > 0 && <b>{notices.unread > 99 ? '99+' : notices.unread}</b>}
    </button>
    {open && <div className="sw-alert-panel sw-notice-panel" role="dialog" aria-label="알림 목록">
      <header><strong>알림</strong><span>안 읽음 {notices.unread}건</span>
        {notices.unread > 0 && <button type="button" className="sw-notice-readall" onClick={() => notices.read()}>모두 읽음</button>}</header>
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

// 알림 센터 화면(2026-12-17 다듬음): 종류 칩(업무 변경·지연·업무 알림·주간보고·기타)과 안 읽음만 보기로 거르고,
// 오늘·어제·최근 7일·이전으로 묶어 보여 준다. 업무 카드 안(알림 탭)에 들어가므로 따로 카드 테두리는 없다.
const kinds: { key: string; label: string; has: (kind: string) => boolean }[] = [
  { key: 'work', label: '업무 변경', has: kind => kind === 'ASSIGNED' || kind === 'CHANGED' || kind === 'COLLAB' },
  { key: 'overdue', label: '지연', has: kind => kind === 'OVERDUE' },
  { key: 'reminder', label: '업무 알림', has: kind => kind === 'REMINDER' },
  { key: 'report', label: '주간보고', has: kind => kind === 'REPORT' },
  { key: 'etc', label: '기타', has: kind => !['ASSIGNED', 'CHANGED', 'COLLAB', 'OVERDUE', 'REMINDER', 'REPORT'].includes(kind) },
]
const seoulDay = (value: string | number) => new Date(value).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })
function dayGroup(value: string) {
  const days = Math.round((Date.parse(seoulDay(Date.now())) - Date.parse(seoulDay(value))) / 86_400_000)
  return days <= 0 ? '오늘' : days === 1 ? '어제' : days < 7 ? '최근 7일' : '이전'
}

function NoticeCenter({ notices }: { notices: Notices }) {
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [kind, setKind] = useState('')
  const ofKind = kind ? notices.items.filter(item => kinds.find(entry => entry.key === kind)?.has(item.kind)) : notices.items
  const shown = unreadOnly ? ofKind.filter(item => !item.readAt) : ofKind
  const groups = ['오늘', '어제', '최근 7일', '이전'].map(name => ({ name, items: shown.filter(item => dayGroup(item.createdAt) === name) })).filter(group => group.items.length)
  const present = kinds.map(entry => ({ ...entry, count: notices.items.filter(item => entry.has(item.kind)).length })).filter(entry => entry.count)
  return <section className="sw-notice-page" aria-label="알림 센터">
    <header className="sw-notice-bar">
      <div className="sw-notice-kinds" role="group" aria-label="알림 종류">
        <button type="button" aria-pressed={!kind} onClick={() => setKind('')}>전체 <small>{notices.items.length}</small></button>
        {present.map(entry => <button type="button" key={entry.key} aria-pressed={kind === entry.key} className={'is-' + entry.key} onClick={() => setKind(entry.key)}>
          <i aria-hidden="true" />{entry.label} <small>{entry.count}</small></button>)}
      </div>
      <label className="sw-notice-unread"><input type="checkbox" checked={unreadOnly} onChange={event => setUnreadOnly(event.target.checked)} />안 읽은 것만 <small>{notices.unread}</small></label>
      <button type="button" className="sw-notice-readall-page" disabled={!notices.unread} onClick={() => notices.read()}><CheckCheck size={15} aria-hidden="true" />모두 읽음</button>
    </header>
    {groups.length ? groups.map(group => <div key={group.name} className="sw-notice-group">
      <h3>{group.name} <small>{group.items.length}</small></h3>
      <NoticeList items={group.items} go={notices.go} />
    </div>)
      : <p className="sw-notice-none" role="status"><BellIcon size={24} />{!notices.loaded ? '알림을 불러오는 중…' : unreadOnly ? '안 읽은 알림이 없어요.' : '알림이 없어요.'}</p>}
    <p className="sw-notice-foot">업무 배정·변경, 지연, 업무 알림, 주간보고를 모아 봅니다. 30일이 지나면 지워져요.</p>
  </section>
}
