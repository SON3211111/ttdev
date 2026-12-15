import type { ReactNode } from 'react'
import { BellRing, CalendarDays, CircleAlert, CircleCheck, ClipboardList, PartyPopper, Plus } from 'lucide-react'
import { CategoryBadge } from './SharedBadges'
import { overdueDays, plainMemo, workCode, type Task, type View } from './smartwork-data'

// 오늘의 업무·알림·지연 업무·완료 업무 페이지(2026-12-10): 맨 위 요약 → 묶음별 목록 → 읽기 쉬운 한 줄. 데이터는 화면이 이미 가진 목록만 씁니다.
export type WorkPageKind = 'today' | 'notifications' | 'overdue' | 'completed'
type Group = { key: string; title: string; note?: string; tone?: string; tasks: Task[] }

const weekdays = ['일', '월', '화', '수', '목', '금', '토']
const dayLabel = (date: string) => `${+date.slice(5, 7)}월 ${+date.slice(8, 10)}일 (${weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]})`
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const personName = (name?: string) => (name ?? '').replace(/\s*\([^)]*\)$/u, '')
const statusClass = { '대기': 'waiting', '진행 중': 'progress', '완료': 'done' } as const

function groupsOf(kind: WorkPageKind, tasks: Task[], today: string): Group[] {
  const by = (entries: [string, string, (task: Task) => boolean, string?, string?][]) => entries
    .map(([key, title, test, note, tone]) => ({ key, title, note, tone, tasks: tasks.filter(test) })).filter(group => group.tasks.length)
  if (kind === 'today') {
    const sorted = [...tasks].sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
    tasks = sorted
    return by([['am', '오전', task => !!task.time && task.time < '12:00'], ['pm', '오후', task => !!task.time && task.time >= '12:00'], ['none', '시간 미정', task => !task.time]])
  }
  if (kind === 'notifications') {
    tasks = [...tasks].sort((a, b) => a.start.localeCompare(b.start) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
    const offset = (task: Task) => daysBetween(today, task.start)
    return by([['started', '이미 시작', task => offset(task) < 0, '진행 기간 중 반복 알림'], ['today', '오늘 시작', task => offset(task) === 0],
      ['tomorrow', '내일 시작', task => offset(task) === 1], ['week', '이번 주 시작', task => offset(task) >= 2 && offset(task) <= 7], ['later', '그 뒤', task => offset(task) > 7]])
  }
  if (kind === 'overdue') {
    tasks = [...tasks].sort((a, b) => overdueDays(b, today) - overdueDays(a, today))
    const days = (task: Task) => overdueDays(task, today)
    return by([['long', '8일 이상 지연', task => days(task) >= 8, '먼저 확인이 필요해요', 'danger'],
      ['mid', '4~7일 지연', task => days(task) >= 4 && days(task) <= 7, undefined, 'warning'], ['short', '1~3일 지연', task => days(task) <= 3, undefined, 'mild']])
  }
  const done = [...tasks].sort((a, b) => b.completedDate!.localeCompare(a.completedDate!))
  const dates = [...new Set(done.map(task => task.completedDate!))]
  return dates.map(date => ({ key: date, title: dayLabel(date), note: date === today ? '오늘' : undefined, tasks: done.filter(task => task.completedDate === date) }))
}

function Summary({ kind, tasks, today, previousCount, month }: { kind: WorkPageKind; tasks: Task[]; today: string; previousCount?: number; month?: string }) {
  const stat = (label: string, value: ReactNode, tone = '') => <div className={'sw-page-stat ' + tone} key={label}><span>{label}</span><strong>{value}</strong></div>
  if (kind === 'today') {
    const done = tasks.filter(task => task.status === '완료').length
    const rate = tasks.length ? Math.round(done / tasks.length * 100) : 0
    const now = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' }).format(new Date())
    const next = tasks.filter(task => task.status !== '완료' && task.time && task.time >= now).sort((a, b) => a.time!.localeCompare(b.time!))[0]
    return <div className="sw-page-summary">
      <div className="sw-page-progress"><p><strong>{tasks.length}건 중 {done}건 완료</strong><span>{rate}%</span></p>
        <div className="sw-progress-track" role="progressbar" aria-label="오늘 업무 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={rate}><i style={{ width: rate + '%' }} /></div></div>
      {stat('남은 업무', `${tasks.length - done}건`)}
      {stat('다음 일정', next ? `${next.time} · ${next.title || next.company}` : '없음')}
    </div>
  }
  if (kind === 'notifications') {
    const offset = (task: Task) => daysBetween(today, task.start)
    return <div className="sw-page-summary">
      {stat('오늘 시작', `${tasks.filter(task => offset(task) === 0).length}건`, 'is-accent')}
      {stat('내일 시작', `${tasks.filter(task => offset(task) === 1).length}건`)}
      {stat('이번 주 시작', `${tasks.filter(task => offset(task) >= 2 && offset(task) <= 7).length}건`)}
      {stat('진행 중 반복', `${tasks.filter(task => offset(task) < 0).length}건`)}
    </div>
  }
  if (kind === 'overdue') {
    const days = (task: Task) => overdueDays(task, today)
    const oldest = [...tasks].sort((a, b) => days(b) - days(a))[0]
    return <div className="sw-page-summary">
      {stat('8일 이상', `${tasks.filter(task => days(task) >= 8).length}건`, 'is-danger')}
      {stat('4~7일', `${tasks.filter(task => days(task) >= 4 && days(task) <= 7).length}건`, 'is-warning')}
      {stat('1~3일', `${tasks.filter(task => days(task) <= 3).length}건`)}
      {stat('가장 오래된 업무', oldest ? `D+${days(oldest)} · ${oldest.title || oldest.company}` : '없음')}
    </div>
  }
  // 완료: 선택한 달의 주별 막대(1~7일, 8~14일 …)와 지난달 대비
  const weeks = month ? Array.from({ length: 5 }, (_, i) => tasks.filter(task => Math.floor((+task.completedDate!.slice(8, 10) - 1) / 7) === i).length) : []
  const top = Math.max(1, ...weeks)
  const diff = previousCount === undefined ? undefined : tasks.length - previousCount
  return <div className="sw-page-summary">
    {stat(month ? `${+month.slice(5, 7)}월 완료` : '전체 완료', `${tasks.length}건`, 'is-success')}
    {diff !== undefined && stat('지난달 대비', diff === 0 ? '같음' : `${diff > 0 ? '+' : ''}${diff}건`, diff > 0 ? 'is-success' : diff < 0 ? 'is-warning' : '')}
    {month && <div className="sw-page-stat sw-week-bars"><span>주별 완료</span>
      <ol aria-label="주별 완료 건수">{weeks.map((count, i) => <li key={i} title={`${i + 1}주차 ${count}건`}>
        <i style={{ height: Math.max(4, count / top * 36) + 'px' }} /><small>{i + 1}주</small><span className="sr-only">{i + 1}주차 {count}건</span></li>)}</ol></div>}
  </div>
}

function Row({ task, kind, today, open, toggle, canEdit, pending }: { task: Task; kind: WorkPageKind; today: string; open: (task: Task) => void; toggle: (task: Task) => void; canEdit: boolean; pending: boolean }) {
  const days = overdueDays(task, today)
  const lead = kind === 'overdue' ? <span className="sw-row-lead is-danger">D+{days}</span>
    : kind === 'completed' ? <span className="sw-row-lead is-success"><CircleCheck size={18} aria-hidden="true" /></span>
    : <span className="sw-row-lead">{task.time ?? '—'}</span>
  const sub = kind === 'notifications' ? task.alerts.join(' · ') + ' 알림' : plainMemo(task.notes)
  const name = personName(task.assigneeName)
  return <li className={task.status === '완료' ? 'is-done' : undefined}>
    <button type="button" className="sw-row" onClick={() => open(task)}>
      {lead}
      <span className="sw-row-body">
        <strong>{task.title || task.company}</strong>
        <span className="sw-row-tags"><CategoryBadge category={task.category} />{task.company && task.title && <span className="sw-row-company">{task.company}</span>}
          <span>{workCode(task.id)}</span><span>{task.start === task.end ? task.start : `${task.start} ~ ${task.end}`}</span>
          {kind === 'completed' && task.completedDate && <span>{task.completedDate} 완료</span>}</span>
        {sub && <small>{sub}</small>}
      </span>
      <span className="sw-row-side">
        <span className={`sw-status-pill sw-status-${statusClass[task.status]}`}>{task.status}</span>
        {name && <span className="sw-avatar" title={'담당 ' + task.assigneeName} aria-label={'담당 ' + task.assigneeName}>{name.slice(0, 1)}</span>}
      </span>
    </button>
    {kind === 'today' && canEdit && <button type="button" className="sw-icon-button sw-row-check" aria-label={`${task.company || task.title} 완료 상태 전환`} disabled={pending}
      aria-pressed={task.status === '완료'} onClick={() => toggle(task)}><CircleCheck size={22} /></button>}
  </li>
}

const empties: Record<WorkPageKind, { icon: typeof ClipboardList; title: string; text: string }> = {
  today: { icon: ClipboardList, title: '오늘 잡힌 업무가 없어요', text: '새 업무를 등록하거나 캘린더에서 이번 주 일정을 확인해 보세요.' },
  notifications: { icon: BellRing, title: '오늘 울릴 알림이 없어요', text: '업무에 알림을 켜 두면 시작 전에 여기에 모입니다.' },
  overdue: { icon: PartyPopper, title: '밀린 업무가 없어요', text: '마감이 지난 미완료 업무가 하나도 없습니다.' },
  completed: { icon: CircleCheck, title: '이 기간에 완료한 업무가 없어요', text: '완료 월을 바꿔 다른 달을 볼 수 있습니다.' },
}
const icons = { today: ClipboardList, notifications: BellRing, overdue: CircleAlert, completed: CircleCheck }

export function WorkPage({ kind, title, tasks, loading, today, month, setMonth, previousCount, open, toggle, canEdit, pendingId, create, navigate }: {
  kind: WorkPageKind; title: string; tasks: Task[]; loading: boolean; today: string; month?: string; setMonth?: (month: string) => void; previousCount?: number
  open: (task: Task) => void; toggle: (task: Task) => void; canEdit: (task: Task) => boolean; pendingId?: string; create?: () => void; navigate: (view: View) => void
}) {
  const shown = kind === 'completed' ? tasks.filter(task => task.status === '완료' && task.completedDate && (!month || task.completedDate.startsWith(month))) : tasks
  const thisMonth = today.slice(0, 7)
  const [year, number] = thisMonth.split('-').map(Number)
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(year, number - 1 - i, 1)).toISOString().slice(0, 7))
  const Icon = icons[kind]
  const empty = empties[kind]
  const EmptyIcon = empty.icon
  return <>
    <header className={`sw-page-head sw-page-head-${kind}`}>
      <span className="sw-page-icon" aria-hidden="true"><Icon size={22} /></span>
      <div><h2 className="sw-page-title">{title} {!loading && <span className="sw-page-count">{shown.length}건</span>}</h2>
        <p>{kind === 'completed' ? (month ? `${+month.slice(0, 4)}년 ${+month.slice(5, 7)}월에 완료한 업무` : '전체 기간에 완료한 업무') : dayLabel(today) + ' 기준'}</p></div>
      {kind === 'completed' && setMonth && <label className="sw-done-filter">완료 월
        <select value={month} onChange={event => setMonth(event.target.value)}>
          {months.map(value => <option key={value} value={value}>{value === thisMonth ? `이번 달 (${value})` : value}</option>)}
          <option value="">전체 기간</option>
        </select></label>}
    </header>
    {loading ? <div className="sw-page-loading" role="status"><span className="sr-only">업무를 불러오는 중입니다.</span>{[0, 1, 2].map(i => <i key={i} />)}</div>
      : !shown.length ? <div className={`sw-page-empty sw-page-empty-${kind}`}>
        <span aria-hidden="true"><EmptyIcon size={30} /></span><strong>{empty.title}</strong><p>{empty.text}</p>
        <div className="sw-buttons">{kind === 'today' && create && <button type="button" className="sw-primary sw-create" onClick={create}><Plus size={16} /><span>새 업무 등록</span></button>}
          <button type="button" className="sw-secondary" onClick={() => navigate('calendar')}><CalendarDays size={16} />캘린더 보기</button></div>
      </div>
      : <>
        <Summary kind={kind} tasks={shown} today={today} previousCount={previousCount} month={month} />
        {groupsOf(kind, shown, today).map(group => <section key={group.key} className={'sw-page-group' + (group.tone ? ' is-' + group.tone : '')} aria-labelledby={'sw-group-' + group.key}>
          <h2 id={'sw-group-' + group.key}>{group.title}<span>{group.tasks.length}건</span>{group.note && <small>{group.note}</small>}</h2>
          <ul className={`sw-rows sw-rows-${kind}`}>{group.tasks.map(task => <Row key={task.id} task={task} kind={kind} today={today} open={open} toggle={toggle}
            canEdit={canEdit(task)} pending={pendingId === task.id} />)}</ul>
        </section>)}
      </>}
  </>
}
