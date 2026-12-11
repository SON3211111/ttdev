import { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { CategoryBadge } from './SharedBadges'
import { overdueDays, workCode, type Task, type WorkStatus } from './smartwork-data'

// 칸반 보드(2026-12-11): 고른 달의 업무를 상태별 칸 3개로 보여 준다.
// 카드를 다른 칸으로 끌어 놓거나 카드의 화살표 버튼으로 상태를 바꾼다(저장은 업무 수정과 같은 API라 권한·변경 이력이 그대로 적용됨).
// 바꿀 수 없는 업무(담당자·팀장이 아님, 조회 전용)는 끌 수 없고 버튼도 없다.
// 팀원이 많을 때 읽기 쉽게(같은 날 사용자 요청):
// - 보기: 상태별(칸 3개) | 담당자별(사람마다 줄, 줄 안에 칸 3개). 담당자별에서는 같은 사람 줄 안에서만 옮긴다
//   (다른 사람 줄로 끌면 담당자를 바꾸는 셈이라 막음). 내 줄이 맨 위, 그다음 지연이 많은 사람 순. 줄은 접고 펼 수 있다.
// - 카드: 크게 | 한 줄.
// 고른 보기·카드 크기·접은 줄은 이 브라우저에 기억한다.
const columns: WorkStatus[] = ['대기', '진행 중', '완료']
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type Layout = 'status' | 'person'
type Density = 'card' | 'line'
const stored = <T extends string>(key: string, values: readonly T[], fallback: T): T => {
  const value = localStorage.getItem(key)
  return values.includes(value as T) ? value as T : fallback
}

export default function KanbanBoard({ tasks, today, open, canEdit, changeStatus, pendingId, groupable, myId }: {
  tasks: Task[]; today: string; open: (task: Task) => void
  canEdit: (task: Task) => boolean; changeStatus: (task: Task, status: WorkStatus) => void; pendingId?: string
  groupable: boolean; myId?: number
}) {
  const [layoutChoice, setLayoutChoice] = useState<Layout>(() => stored('ttech-board-layout', ['status', 'person'] as const, 'status'))
  const [density, setDensityState] = useState<Density>(() => stored('ttech-board-density', ['card', 'line'] as const, 'card'))
  const [folded, setFolded] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('ttech-board-folded') ?? '[]') } catch { return [] } })
  const [dragging, setDragging] = useState<Task>()
  const [over, setOver] = useState<string>()
  const layout = groupable ? layoutChoice : 'status'
  const setLayout = (value: Layout) => { localStorage.setItem('ttech-board-layout', value); setLayoutChoice(value) }
  const setDensity = (value: Density) => { localStorage.setItem('ttech-board-density', value); setDensityState(value) }
  const toggleFold = (key: string) => setFolded(current => {
    const next = current.includes(key) ? current.filter(item => item !== key) : [...current, key]
    localStorage.setItem('ttech-board-folded', JSON.stringify(next))
    return next
  })

  // 지연된 것부터, 그다음 마감이 이른 순서. 완료 칸은 최근에 끝낸 것부터.
  const sorted = (items: Task[], status: WorkStatus) => items.filter(task => task.status === status).sort((left, right) => status === '완료'
    ? (right.completedDate ?? '').localeCompare(left.completedDate ?? '') || right.end.localeCompare(left.end)
    : overdueDays(right, today) - overdueDays(left, today) || left.end.localeCompare(right.end) || left.id.localeCompare(right.id))

  const card = (task: Task, index: number, showOwner: boolean) => {
    const late = overdueDays(task, today), editable = canEdit(task), busy = pendingId === task.id, done = task.status === '완료'
    const name = task.title || task.company
    const detail = [task.company && task.title ? task.company : '', showOwner && task.assigneeName ? shortName(task.assigneeName) : '',
      done && task.completedDate ? task.completedDate + ' 완료' : '마감 ' + task.end].filter(Boolean).join(' · ')
    return <li key={task.id} className={`sw-board-card${density === 'line' ? ' sw-board-line' : ''}${late > 0 ? ' sw-board-late' : ''}${busy ? ' sw-board-busy' : ''}`}
      draggable={editable && !busy} onDragStart={event => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; setDragging(task) }}
      onDragEnd={() => { setDragging(undefined); setOver(undefined) }}>
      <button type="button" className="sw-board-open" onClick={() => open(task)} title={density === 'line' ? `${name} · ${detail}` : undefined}>
        {density === 'line' ? <>
          {late > 0 && <b className="sw-overdue-badge">D+{late}</b>}
          <strong>{name}</strong>
          {showOwner && task.assigneeName && <small>{shortName(task.assigneeName)}</small>}
        </> : <>
          <span className="sw-board-meta"><CategoryBadge category={task.category} /><small>{workCode(task.id)}</small>{late > 0 && <b className="sw-overdue-badge">D+{late}</b>}</span>
          <strong>{name}</strong>
          <small>{detail}</small>
        </>}
      </button>
      {editable && <span className="sw-board-move">
        {index > 0 && <button type="button" disabled={busy} aria-label={`${name}을(를) ${columns[index - 1]}(으)로`} onClick={() => changeStatus(task, columns[index - 1])}><ChevronLeft size={15} /></button>}
        {index < columns.length - 1 && <button type="button" disabled={busy} aria-label={`${name}을(를) ${columns[index + 1]}(으)로`} onClick={() => changeStatus(task, columns[index + 1])}><ChevronRight size={15} /></button>}
      </span>}
    </li>
  }

  // 놓을 수 있는 칸: 담당자별 보기에서는 끄는 카드의 담당자 줄만.
  const column = (items: Task[], status: WorkStatus, index: number, lane?: number) => {
    const key = (lane ?? 'all') + ':' + status
    const accepts = !!dragging && (lane === undefined || dragging.assigneeId === lane)
    const list = sorted(items, status)
    return <section key={key} role="listitem" className={`sw-board-column${accepts && over === key ? ' sw-board-over' : ''}`} aria-label={status}
      onDragOver={event => { if (accepts) { event.preventDefault(); setOver(key) } }} onDragLeave={() => setOver(current => current === key ? undefined : current)}
      onDrop={event => {
        event.preventDefault()
        setOver(undefined)
        const task = tasks.find(item => item.id === event.dataTransfer.getData('text/plain'))
        setDragging(undefined)
        if (task && accepts && task.status !== status && canEdit(task)) changeStatus(task, status)
      }}>
      {lane === undefined ? <h3>{status} <small>{list.length}건</small></h3> : <h4 className="sr-only">{status} {list.length}건</h4>}
      <ul>{list.map(task => card(task, index, lane === undefined && groupable))}</ul>
      {!list.length && <p className="sw-empty">{lane === undefined ? '업무가 없습니다.' : '—'}</p>}
    </section>
  }

  // 담당자별 줄: 내 줄이 맨 위, 그다음 지연이 많은 사람, 미완료가 많은 사람, 이름 순.
  const lanes = [...new Map(tasks.map(task => [task.assigneeId, task.assigneeName ?? ''])).entries()].map(([id, name]) => {
    const mine = tasks.filter(task => task.assigneeId === id)
    return { id, name, tasks: mine, overdue: mine.filter(task => overdueDays(task, today) > 0).length, open: mine.filter(task => task.status !== '완료').length }
  }).sort((left, right) => Number(right.id === myId) - Number(left.id === myId) || right.overdue - left.overdue || right.open - left.open || left.name.localeCompare(right.name, 'ko'))

  return <div className="sw-board-wrap">
    <div className="sw-board-options">
      {groupable && <div className="sw-mode" role="group" aria-label="칸반 보기 방식">
        <button type="button" aria-pressed={layout === 'status'} onClick={() => setLayout('status')}>상태별</button>
        <button type="button" aria-pressed={layout === 'person'} onClick={() => setLayout('person')}>담당자별</button>
      </div>}
      <div className="sw-mode" role="group" aria-label="카드 크기">
        <button type="button" aria-pressed={density === 'card'} onClick={() => setDensity('card')}>크게</button>
        <button type="button" aria-pressed={density === 'line'} onClick={() => setDensity('line')}>한 줄</button>
      </div>
      {layout === 'person' && lanes.length > 1 && <button type="button" className="sw-secondary sw-dash-link"
        onClick={() => { const all = lanes.every(lane => folded.includes(String(lane.id))); const next = all ? [] : lanes.map(lane => String(lane.id)); localStorage.setItem('ttech-board-folded', JSON.stringify(next)); setFolded(next) }}>
        {lanes.every(lane => folded.includes(String(lane.id))) ? '모두 펼치기' : '모두 접기'}</button>}
    </div>

    {layout === 'status' ? <div className="sw-board" role="list" aria-label="칸반 보드">{columns.map((status, index) => column(tasks, status, index))}</div>
      : <div className="sw-board-lanes">
        <div className="sw-board-lane-head" aria-hidden="true">{columns.map(status => <span key={status}>{status} <small>{tasks.filter(task => task.status === status).length}</small></span>)}</div>
        {lanes.map(lane => {
          const closed = folded.includes(String(lane.id))
          const count = (status: WorkStatus) => lane.tasks.filter(task => task.status === status).length
          return <section key={lane.id} className={`sw-board-lane${lane.id === myId ? ' sw-board-lane-mine' : ''}`} aria-label={shortName(lane.name) + ' 업무'}>
            <button type="button" className="sw-board-lane-title" aria-expanded={!closed} onClick={() => toggleFold(String(lane.id))}>
              <ChevronDown size={16} className={closed ? 'sw-board-fold' : undefined} aria-hidden="true" />
              <strong>{shortName(lane.name)}{lane.id === myId && <b className="sw-dash-chip">나</b>}</strong>
              <span>대기 {count('대기')} · 진행 {count('진행 중')} · 완료 {count('완료')}</span>
              {lane.overdue > 0 && <b className="sw-overdue-badge">지연 {lane.overdue}</b>}
            </button>
            {!closed && <div className="sw-board" role="list">{columns.map((status, index) => column(lane.tasks, status, index, lane.id))}</div>}
          </section>
        })}
        {!lanes.length && <p className="sw-empty">업무가 없습니다.</p>}
      </div>}
  </div>
}
