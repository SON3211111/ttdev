import type { ReactNode } from 'react'
import { BellRing, CalendarDays, CircleAlert, CircleCheck, ClipboardList, PartyPopper, Plus } from 'lucide-react'
import { CategoryBadges } from './SharedBadges'
import { companyId, overdueDays, plainMemo, workCode, type Task, type View } from './smartwork-data'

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
      ['tomorrow', '내일 시작', task => offset(task) === 1], ['week', '7일 안에 시작', task => offset(task) >= 2 && offset(task) <= 7], ['later', '그 뒤', task => offset(task) > 7]])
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

// 업무 목록 위 '한눈에 보기' 카드(2026-12-15): 숫자 칸 대신 진행률 원·오늘 시간표·7일 막대·지연 기간 막대·담당자/업체 막대.
// 모든 그래프는 숫자를 함께 적고(색만으로 읽지 않게) 화면 읽기용 목록을 둔다. 데이터는 화면이 이미 가진 목록만 쓴다.
type Count = { name: string; count: number }
const countBy = (tasks: Task[], key: (task: Task) => string) => {
  const map = new Map<string, Count>()
  for (const task of tasks) {
    const name = key(task), row = map.get(companyId(name))
    if (row) row.count++
    else if (name) map.set(companyId(name), { name, count: 1 })
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'))
}

function Card({ title, note, className = '', children }: { title: string; note?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={'sw-insight ' + className}><h3>{title}{note && <small>{note}</small>}</h3>{children}</section>
}

function Bars({ rows, tone, unit = '건', limit = 5 }: { rows: Count[]; tone: string; unit?: string; limit?: number }) {
  if (!rows.length) return <p className="sw-insight-empty">없음</p>
  const top = Math.max(...rows.map(row => row.count))
  const shown = rows.slice(0, limit)
  return <>
    <ol className={'sw-insight-bars is-' + tone}>{shown.map(row => <li key={row.name}>
      <span className="sw-insight-name" title={row.name}>{row.name}</span>
      <span className="sw-insight-track"><i style={{ width: Math.max(4, row.count / top * 100) + '%' }} /></span>
      <b>{row.count}{unit}</b>
    </li>)}</ol>
    {rows.length > limit && <p className="sw-insight-more">외 {rows.length - limit}곳 · {rows.slice(limit).reduce((sum, row) => sum + row.count, 0)}{unit}</p>}
  </>
}

function Ring({ value, total }: { value: number; total: number }) {
  const rate = total ? value / total : 0
  const length = 2 * Math.PI * 42
  return <svg className="sw-ring" viewBox="0 0 100 100" role="img" aria-label={`${total}건 중 ${value}건 완료, ${Math.round(rate * 100)}%`}>
    <circle cx="50" cy="50" r="42" className="sw-ring-track" />
    {value > 0 && <circle cx="50" cy="50" r="42" className="sw-ring-value" strokeDasharray={`${rate * length} ${length}`} />}
    <text x="50" y="50" className="sw-ring-rate">{Math.round(rate * 100)}%</text>
    <text x="50" y="66" className="sw-ring-caption">완료</text>
  </svg>
}

const minutes = (time: string) => +time.slice(0, 2) * 60 + +time.slice(3, 5)

function Timeline({ tasks, now }: { tasks: Task[]; now: string }) {
  const timed = tasks.filter(task => task.time).sort((a, b) => a.time!.localeCompare(b.time!))
  const first = Math.min(9, ...timed.map(task => Math.floor(minutes(task.time!) / 60)))
  const last = Math.max(18, ...timed.map(task => Math.floor(minutes(task.time!) / 60) + 1))
  const at = (time: string) => (minutes(time) - first * 60) / ((last - first) * 60) * 100
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((_, i, all) => all.length <= 10 || i % 2 === 0 || i === all.length - 1)
  const nowAt = at(now)
  return <>
    <div className="sw-timeline" aria-hidden="true">
      <div className="sw-timeline-line" />
      {nowAt >= 0 && nowAt <= 100 && <span className="sw-timeline-now" style={{ left: nowAt + '%' }}><small>지금</small></span>}
      {/* 같은 시각 일정은 점 하나에 건수를 적는다 */}
      {[...new Set(timed.map(task => task.time!))].map(time => {
        const here = timed.filter(task => task.time === time)
        return <span key={time} className={'sw-timeline-dot' + (here.every(task => task.status === '완료') ? ' is-done' : '') + (here.length > 1 ? ' is-many' : '')} style={{ left: at(time) + '%' }}
          title={here.map(task => `${time} · ${task.title || task.company}${task.status === '완료' ? ' (완료)' : ''}`).join('\n')}>{here.length > 1 ? here.length : ''}</span>
      })}
      {hours.map(hour => <small key={hour} className="sw-timeline-hour" style={{ left: (hour - first) / (last - first) * 100 + '%' }}>{hour}시</small>)}
    </div>
    <ol className="sr-only">{timed.map(task => <li key={task.id}>{task.time} {task.title || task.company} {task.status}</li>)}</ol>
  </>
}

function Summary({ kind, tasks, today, previousCount, month }: { kind: WorkPageKind; tasks: Task[]; today: string; previousCount?: number; month?: string }) {
  const people = countBy(tasks, task => personName(task.assigneeName) || '담당 없음')
  if (kind === 'today') {
    const done = tasks.filter(task => task.status === '완료').length
    const now = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul' }).format(new Date())
    const next = tasks.filter(task => task.status !== '완료' && task.time && task.time >= now).sort((a, b) => a.time!.localeCompare(b.time!))[0]
    const untimed = tasks.filter(task => !task.time).length
    return <div className="sw-insights">
      <Card title="오늘 진행률" className="sw-insight-ring">
        <div className="sw-ring-wrap"><Ring value={done} total={tasks.length} />
          <dl><div><dt>전체</dt><dd>{tasks.length}건</dd></div><div><dt>완료</dt><dd className="is-done">{done}건</dd></div><div><dt>남음</dt><dd>{tasks.length - done}건</dd></div></dl></div>
      </Card>
      <Card title="오늘 일정" note={untimed ? `시간 미정 ${untimed}건` : undefined} className="sw-insight-wide">
        <Timeline tasks={tasks} now={now} />
        <p className="sw-insight-next">{next ? <><b>다음</b>{next.time} · {next.title || next.company}</> : tasks.length - done ? `남은 시각 일정은 없어요 · 미완료 ${tasks.length - done}건` : '오늘 업무를 모두 마쳤어요'}</p>
      </Card>
      {people.length > 1 && <Card title="담당자별"><Bars rows={people} tone="blue" /></Card>}
    </div>
  }
  if (kind === 'notifications') {
    const offset = (task: Task) => daysBetween(today, task.start)
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(Date.parse(today) + i * 86_400_000).toISOString().slice(0, 10)
      return { date, label: i === 0 ? '오늘' : i === 1 ? '내일' : weekdays[new Date(date + 'T00:00:00Z').getUTCDay()], count: tasks.filter(task => offset(task) === i).length }
    })
    const top = Math.max(1, ...days.map(day => day.count))
    const started = tasks.filter(task => offset(task) < 0).length
    return <div className="sw-insights">
      <Card title="앞으로 7일 시작" note={started ? `이미 시작해 반복 알림 ${started}건` : undefined} className="sw-insight-wide">
        <ol className="sw-week-columns" aria-label="날짜별 시작 업무 수">{days.map((day, i) => <li key={day.date} className={i === 0 ? 'is-today' : undefined}>
          <b>{day.count}</b><span className="sw-week-col"><i style={{ height: day.count ? Math.max(6, day.count / top * 100) + '%' : '0' }} /></span>
          <small>{day.label}</small><span className="sr-only">{day.date} {day.count}건</span></li>)}</ol>
      </Card>
      {people.length > 1 && <Card title="담당자별"><Bars rows={people} tone="amber" /></Card>}
    </div>
  }
  if (kind === 'overdue') {
    const days = (task: Task) => overdueDays(task, today)
    const buckets = [
      { key: 'long', label: '8일 이상', count: tasks.filter(task => days(task) >= 8).length },
      { key: 'mid', label: '4~7일', count: tasks.filter(task => days(task) >= 4 && days(task) <= 7).length },
      { key: 'short', label: '1~3일', count: tasks.filter(task => days(task) <= 3).length },
    ]
    const oldest = [...tasks].sort((a, b) => days(b) - days(a))[0]
    const average = tasks.length ? Math.round(tasks.reduce((sum, task) => sum + days(task), 0) / tasks.length) : 0
    return <div className="sw-insights">
      <Card title="지연 기간" note={`평균 ${average}일`} className="sw-insight-wide">
        <div className="sw-severity" role="img" aria-label={buckets.map(bucket => `${bucket.label} ${bucket.count}건`).join(', ')}>
          {buckets.filter(bucket => bucket.count).map(bucket => <i key={bucket.key} className={'is-' + bucket.key} style={{ flexGrow: bucket.count }} title={`${bucket.label} ${bucket.count}건`} />)}
        </div>
        <ul className="sw-severity-legend">{buckets.map(bucket => <li key={bucket.key}><i className={'is-' + bucket.key} />{bucket.label}<b>{bucket.count}건</b>
          <small>{tasks.length ? Math.round(bucket.count / tasks.length * 100) : 0}%</small></li>)}</ul>
        {oldest && <p className="sw-insight-next is-danger"><b>가장 오래됨</b>D+{days(oldest)} · {oldest.title || oldest.company}</p>}
      </Card>
      {people.length > 1 && <Card title="담당자별 지연"><Bars rows={people} tone="red" /></Card>}
      <Card title="업체별 지연"><Bars rows={countBy(tasks, task => (task.company ?? '').trim())} tone="red" /></Card>
    </div>
  }
  // 완료: 선택한 달의 주별 막대(1~7일, 8~14일 …), 지난달 대비, 담당자별
  const weeks = month ? Array.from({ length: 5 }, (_, i) => tasks.filter(task => Math.floor((+task.completedDate!.slice(8, 10) - 1) / 7) === i).length) : []
  const top = Math.max(1, ...weeks)
  const diff = previousCount === undefined ? undefined : tasks.length - previousCount
  return <div className="sw-insights">
    <Card title={month ? `${+month.slice(5, 7)}월 완료` : '전체 완료'} className="sw-insight-hero">
      <strong className="sw-hero-number">{tasks.length}<small>건</small></strong>
      {diff !== undefined && <p className={'sw-delta ' + (diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : '')}>
        {diff === 0 ? '지난달과 같음' : `지난달보다 ${diff > 0 ? '+' : ''}${diff}건`}<small>지난달 {previousCount}건</small></p>}
    </Card>
    {month && <Card title="주별 완료" className="sw-insight-wide">
      <ol className="sw-week-columns is-green" aria-label="주별 완료 건수">{weeks.map((count, i) => <li key={i}>
        <b>{count}</b><span className="sw-week-col"><i style={{ height: count ? Math.max(6, count / top * 100) + '%' : '0' }} /></span>
        <small>{i * 7 + 1}~{i === 4 ? '말' : i * 7 + 7}일</small><span className="sr-only">{i + 1}주차 {count}건</span></li>)}</ol>
    </Card>}
    {people.length > 1 && <Card title="담당자별 완료"><Bars rows={people} tone="green" /></Card>}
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
        <span className="sw-row-tags"><CategoryBadges categories={task.categories} />{task.company && task.title && <span className="sw-row-company">{task.company}</span>}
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
  today: { icon: ClipboardList, title: '오늘 할 일이 없어요', text: '새 업무를 등록하거나 캘린더에서 이번 주 일정을 확인해 보세요.' },
  notifications: { icon: BellRing, title: '오늘 울릴 알림이 없어요', text: '업무에 알림을 켜 두면 시작 전에 여기에 모입니다.' },
  overdue: { icon: PartyPopper, title: '밀린 업무가 없어요', text: '마감이 지난 미완료 업무가 하나도 없습니다.' },
  completed: { icon: CircleCheck, title: '이 기간에 완료한 업무가 없어요', text: '완료 월을 바꿔 다른 달을 볼 수 있습니다.' },
}
const icons = { today: ClipboardList, notifications: BellRing, overdue: CircleAlert, completed: CircleCheck }

export function WorkPage({ kind, title, tasks, loading, today, month, setMonth, previousCount, open, toggle, canEdit, pendingId, create, navigate }: {
  kind: WorkPageKind; title: string; tasks: Task[]; loading: boolean; today: string; month?: string; setMonth?: (month: string) => void; previousCount?: number
  open: (task: Task) => void; toggle: (task: Task) => void; canEdit: (task: Task) => boolean; pendingId?: string; create?: () => void; navigate: (view: View) => void
}) {
  const shown = kind === 'completed' ? tasks.filter(task => task.status === '완료' && task.completedDate && (!month || task.completedDate.startsWith(month)))
    : kind === 'today' ? tasks.filter(task => task.status !== '완료') : tasks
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
    {!loading && kind === 'today' && tasks.length > 0 && <Summary kind={kind} tasks={tasks} today={today} />}
    {loading ? <div className="sw-page-loading" role="status"><span className="sr-only">업무를 불러오는 중입니다.</span>{[0, 1, 2].map(i => <i key={i} />)}</div>
      : !shown.length ? <div className={`sw-page-empty sw-page-empty-${kind}`}>
        <span aria-hidden="true"><EmptyIcon size={30} /></span><strong>{empty.title}</strong><p>{empty.text}</p>
        <div className="sw-buttons">{kind === 'today' && create && <button type="button" className="sw-primary sw-create" aria-label="새 업무 등록" title="새 업무 등록" onClick={create}><Plus size={20} aria-hidden="true" /></button>}
          <button type="button" className="sw-secondary" onClick={() => navigate('calendar')}><CalendarDays size={16} />캘린더 보기</button></div>
      </div>
      : <>
        {kind !== 'today' && <Summary kind={kind} tasks={shown} today={today} previousCount={previousCount} month={month} />}
        {groupsOf(kind, shown, today).map(group => <section key={group.key} className={'sw-page-group' + (group.tone ? ' is-' + group.tone : '')} aria-labelledby={'sw-group-' + group.key}>
          <h2 id={'sw-group-' + group.key}>{group.title}<span>{group.tasks.length}건</span>{group.note && <small>{group.note}</small>}</h2>
          <ul className={`sw-rows sw-rows-${kind}`}>{group.tasks.map(task => <Row key={task.id} task={task} kind={kind} today={today} open={open} toggle={toggle}
            canEdit={canEdit(task)} pending={pendingId === task.id} />)}</ul>
        </section>)}
      </>}
  </>
}
