import { useEffect, useRef, useState } from 'react'
import { usePhone } from './use-phone'
import { ArrowRightLeft, Building2, Check, Users, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { CategoryBadges } from './SharedBadges'
import { collabText, overdueDays, workCode, type Task, type WorkStatus } from './smartwork-data'

// 칸반 보드(2026-12-11): 고른 달의 업무를 상태별 칸 3개로 보여 준다.
// 카드를 다른 칸으로 끌어 놓거나 카드의 화살표 버튼으로 상태를 바꾼다(저장은 업무 수정과 같은 API라 권한·변경 이력이 그대로 적용됨).
// 바꿀 수 없는 업무(조회 전용)는 끌 수 없고 버튼도 없다.
// 팀원이 많을 때 읽기 쉽게(같은 날 사용자 요청):
// - 보기: 상태별(칸 3개) | 담당자별(사람마다 줄, 줄 안에 칸 3개). 담당자별에서는 같은 사람 줄 안에서만 옮긴다
//   (다른 사람 줄로 끌면 담당자를 바꾸는 셈이라 막음). 내 줄이 맨 위, 그다음 지연이 많은 사람 순. 줄은 접고 펼 수 있다.
// - 업체별(2026-12-14 사용자 요청): 업체마다 줄, 줄 안에 칸 3개. 같은 업체 줄 안에서만 옮긴다(다른 업체 줄로 끌면 업체를 바꾸는 셈이라 막음).
//   지연이 많은 업체, 미완료가 많은 업체, 이름 순. 업체가 비어 있는 업무는 맨 아래 '업체 미지정' 줄. 개인 업무 화면에서도 쓸 수 있다.
// - 카드: 크게 | 한 줄 | 요약(2026-12-14: 카드 없이 줄마다 대기·진행 중·완료·지연·합계 건수 표. 상태별 보기에서는 합계 한 줄).
// 고른 보기·카드 크기·접은 줄은 이 브라우저에 기억한다.
const columns: WorkStatus[] = ['대기', '진행 중', '완료']
// 칸 목록 스크롤 표시(2026-12-14): 스크롤바는 숨기고, 위·아래로 더 있을 때만 그쪽 끝을 흐리게(data-fade). 목록이 바뀌거나 크기가 바뀌어도 다시 잰다.
const setFade = (list: HTMLElement) => {
  const top = list.scrollTop > 1, bottom = list.scrollTop + list.clientHeight < list.scrollHeight - 1
  const fade = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : ''
  if (list.dataset.fade !== fade) list.dataset.fade = fade
}
const watchFade = (list: HTMLUListElement | null) => {
  if (!list) return
  setFade(list)
  const onScroll = () => setFade(list)
  const resize = new ResizeObserver(onScroll), mutation = new MutationObserver(onScroll)
  resize.observe(list)
  mutation.observe(list, { childList: true, subtree: true })
  list.addEventListener('scroll', onScroll, { passive: true })
  return () => { resize.disconnect(); mutation.disconnect(); list.removeEventListener('scroll', onScroll) }
}
// 휴대폰(2026-12-14): 손가락으로는 끌어 놓기가 안 되므로, 상태 탭으로 한 칸씩 보고 카드의 '옮기기'(또는 길게 누르기)로 아래 선택창에서 상태를 고른다.
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type Layout = 'status' | 'person' | 'company'
const noCompany = '업체 미지정'
type Lane = { key: string; name: string; mine: boolean; last: boolean; has: (task: Task) => boolean; tasks: Task[]; overdue: number; open: number }
type Density = 'card' | 'line' | 'count'
const stored = <T extends string>(key: string, values: readonly T[], fallback: T): T => {
  const value = localStorage.getItem(key)
  return values.includes(value as T) ? value as T : fallback
}

export default function KanbanBoard({ tasks, today, open, canEdit, changeStatus, pendingId, groupable, myId, openCompany }: {
  tasks: Task[]; today: string; open: (task: Task) => void
  canEdit: (task: Task) => boolean; changeStatus: (task: Task, status: WorkStatus) => void; pendingId?: string
  groupable: boolean; myId?: number
  // 업체별 보기에서 업체 줄의 '업체 정보'(업체 관리 상세). 업체 관리가 있는 영업팀에서만 준다(2026-12-15).
  openCompany?: (name: string) => void
}) {
  const [layoutChoice, setLayoutChoice] = useState<Layout>(() => stored('ttech-board-layout', ['status', 'person', 'company'] as const, 'status'))
  const [density, setDensityState] = useState<Density>(() => stored('ttech-board-density', ['card', 'line', 'count'] as const, 'card'))
  const [folded, setFolded] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('ttech-board-folded') ?? '[]') } catch { return [] } })
  const [dragging, setDragging] = useState<Task>()
  // PC 담당자별·업체별(2026-12-17): 왼쪽 목록에서 고른 줄 하나만 오른쪽에 화면 높이로 보여 준다(페이지 스크롤 최소화).
  const [picked, setPicked] = useState<string>()
  const [over, setOver] = useState<string>()
  const phone = usePhone()
  const [phoneStatus, setPhoneStatus] = useState<WorkStatus>('대기')
  const [moving, setMoving] = useState<Task>()
  // PC 상태별: 왼쪽에서 고른 상태(전체 또는 하나). 이 브라우저에 기억한다.
  const [statusPick, setStatusPickState] = useState<WorkStatus | 'all'>(() => stored('ttech-board-status', ['all', ...columns] as const, 'all'))
  const setStatusPick = (value: WorkStatus | 'all') => { localStorage.setItem('ttech-board-status', value); setStatusPickState(value) }
  const press = useRef<{ timer: number; x: number; y: number }>(undefined)
  // 손가락 끌기: 카드를 0.45초 누르면 집어 들고, 위 상태 탭에 놓으면 그 상태로. 움직이지 않고 떼면 옮기기 선택창.
  const [touchDrag, setTouchDrag] = useState<{ task: Task; x: number; y: number; moved: boolean; target?: WorkStatus }>()
  const shown = phone ? [phoneStatus] : columns
  const dragTask = touchDrag?.task
  useEffect(() => {
    if (!dragTask) return
    const statusAt = (x: number, y: number) => (document.elementFromPoint(x, y)?.closest('[data-drop-status]') as HTMLElement | null)?.dataset.dropStatus as WorkStatus | undefined
    const move = (event: TouchEvent) => {
      event.preventDefault()
      const { clientX: x, clientY: y } = event.touches[0]
      setTouchDrag(current => current && { ...current, x, y, moved: current.moved || Math.hypot(x - current.x, y - current.y) > 10, target: statusAt(x, y) })
    }
    const end = () => setTouchDrag(current => {
      if (current) {
        if (current.target && current.target !== current.task.status) { changeStatus(current.task, current.target); setPhoneStatus(current.target) }
        else if (!current.moved) setMoving(current.task)
      }
      return undefined
    })
    document.addEventListener('touchmove', move, { passive: false })
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', end)
    return () => { document.removeEventListener('touchmove', move); document.removeEventListener('touchend', end); document.removeEventListener('touchcancel', end) }
  }, [dragTask, changeStatus])
  const layout: Layout = !groupable && layoutChoice === 'person' ? 'status' : layoutChoice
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

  const card = (task: Task, index: number, showOwner: boolean, showCompany: boolean) => {
    const late = overdueDays(task, today), editable = canEdit(task), busy = pendingId === task.id, done = task.status === '완료'
    const name = task.title || task.company
    const detail = [showCompany && task.company && task.title ? task.company : '', showOwner && task.assigneeName ? shortName(task.assigneeName) : '',
      done && task.completedDate ? task.completedDate + ' 완료' : '마감 ' + task.end].filter(Boolean).join(' · ')
    // 휴대폰: 누르고 있으면 집어 든다(그 전에 움직이면 스크롤로 보고 취소).
    const hold = phone && editable && !busy ? {
      onTouchStart: (event: React.TouchEvent) => {
        const { clientX: x, clientY: y } = event.touches[0]
        press.current = { x, y, timer: window.setTimeout(() => { navigator.vibrate?.(15); setTouchDrag({ task, x, y, moved: false }) }, 450) }
      },
      onTouchMove: (event: React.TouchEvent) => {
        const start = press.current, { clientX: x, clientY: y } = event.touches[0]
        if (start && Math.hypot(x - start.x, y - start.y) > 8) window.clearTimeout(start.timer)
      },
      onTouchEnd: () => window.clearTimeout(press.current?.timer),
      onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
    } : {}
    return <li key={task.id} className={`sw-board-card${density === 'line' ? ' sw-board-line' : ''}${late > 0 ? ' sw-board-late' : ''}${busy ? ' sw-board-busy' : ''}${dragTask?.id === task.id ? ' sw-board-lifted' : ''}`} {...hold}
      draggable={!phone && editable && !busy} onDragStart={event => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; setDragging(task) }}
      onDragEnd={() => { setDragging(undefined); setOver(undefined) }}>
      <button type="button" className="sw-board-open" onClick={() => open(task)} title={density === 'line' ? `${name} · ${detail}` : undefined}>
        {density === 'line' ? <>
          {late > 0 && <b className="sw-overdue-badge">D+{late}</b>}
          <strong>{!!task.collaborators?.length && <Users className="sw-collab-mark" size={12} aria-label="멤버가 있는 업무" />}{name}</strong>
          {showOwner && task.assigneeName && <small>{shortName(task.assigneeName)}</small>}
        </> : <>
          <span className="sw-board-meta"><CategoryBadges categories={task.categories} /><small>{workCode(task.id)}</small>{!!task.collaborators?.length && <span className="sw-collab-tag" title={collabText(task)}><Users size={11} aria-hidden="true" />멤버 {task.collaborators.length}</span>}{late > 0 && <b className="sw-overdue-badge">D+{late}</b>}</span>
          <strong>{name}</strong>
          <small>{detail}</small>
        </>}
      </button>
      {editable && phone && <button type="button" className="sw-board-sheet-open" disabled={busy} aria-label={`${name} 상태 옮기기`} onClick={() => setMoving(task)}>
        <ArrowRightLeft size={16} aria-hidden="true" /></button>}
      {editable && !phone && <span className="sw-board-move">
        {index > 0 && <button type="button" disabled={busy} aria-label={`${name}을(를) ${columns[index - 1]}(으)로`} onClick={() => changeStatus(task, columns[index - 1])}><ChevronLeft size={15} /></button>}
        {index < columns.length - 1 && <button type="button" disabled={busy} aria-label={`${name}을(를) ${columns[index + 1]}(으)로`} onClick={() => changeStatus(task, columns[index + 1])}><ChevronRight size={15} /></button>}
      </span>}
    </li>
  }

  // 놓을 수 있는 칸: 담당자별·업체별 보기에서는 끄는 카드가 속한 줄만.
  const column = (items: Task[], status: WorkStatus, index: number, lane?: Lane) => {
    const key = (lane?.key ?? 'all') + ':' + status
    const accepts = !!dragging && (lane === undefined || lane.has(dragging))
    const list = sorted(items, status)
    return <section key={key} role="listitem" className={`sw-board-column${accepts && over === key ? ' sw-board-over' : ''}`} aria-label={status}
      data-status={status}
      onDragOver={event => { if (accepts) { event.preventDefault(); setOver(key) } }} onDragLeave={() => setOver(current => current === key ? undefined : current)}
      onDrop={event => {
        event.preventDefault()
        setOver(undefined)
        const task = tasks.find(item => item.id === event.dataTransfer.getData('text/plain'))
        setDragging(undefined)
        if (task && accepts && task.status !== status && canEdit(task)) changeStatus(task, status)
      }}>
      {lane === undefined ? <h3>{status} <small>{list.length}건</small></h3> : <h4 className="sw-lane-col-head"><i className={'sw-stack-' + index} aria-hidden="true" />{status} <small>{list.length}</small></h4>}
      <ul ref={watchFade}>{list.map(task => card(task, index, groupable && layout !== 'person', layout !== 'company'))}</ul>
      {!list.length && <p className="sw-empty">{lane === undefined ? '업무가 없습니다.' : '—'}</p>}
    </section>
  }

  // 줄 만들기. 담당자별: 내 줄이 맨 위. 업체별: 업체 미지정이 맨 아래. 그다음 지연이 많은 줄, 미완료가 많은 줄, 이름 순.
  // 접은 줄 키는 담당자별이 예전처럼 사용자 id, 업체별은 'company:' + 업체명.
  const companyOf = (task: Task) => (task.company ?? '').trim()
  const groups: Omit<Lane, 'tasks' | 'overdue' | 'open'>[] = layout === 'company'
    ? [...new Set(tasks.map(companyOf))].map(company => ({ key: 'company:' + company, name: company || noCompany, mine: false, last: !company, has: (task: Task) => companyOf(task) === company }))
    : layout === 'person' ? [...new Map(tasks.map(task => [task.assigneeId, task.assigneeName ?? ''])).entries()].map(([id, name]) =>
      ({ key: String(id), name: shortName(name), mine: id === myId, last: false, has: (task: Task) => task.assigneeId === id })) : []
  const lanes: Lane[] = groups.map(group => {
    const own = tasks.filter(group.has)
    return { ...group, tasks: own, overdue: own.filter(task => overdueDays(task, today) > 0).length, open: own.filter(task => task.status !== '완료').length }
  }).sort((left, right) => Number(right.mine) - Number(left.mine) || Number(left.last) - Number(right.last) || right.overdue - left.overdue || right.open - left.open || left.name.localeCompare(right.name, 'ko'))

  // 요약 보기: 줄마다 상태별 누적 막대 + 건수·지연·합계 표. 줄 이름을 누르면 그 줄을 펼친 한 줄 카드 보기로 간다.
  // 막대 길이는 업무가 가장 많은 줄 기준(합계 줄은 자기 기준), 칸은 대기·진행 중·완료 순서이고 색은 범례와 같다.
  const maxLane = Math.max(1, ...lanes.map(lane => lane.tasks.length))
  const countCells = (items: Task[], overdue: number, max: number) => <>
    <td className="sw-stack-cell"><span className="sw-stack" style={{ width: `${items.length / max * 100}%` }}>
      {columns.map((status, index) => {
        const count = items.filter(task => task.status === status).length
        return count > 0 && <i key={status} className={'sw-stack-' + index} style={{ flexGrow: count }} title={`${status} ${count}건`} />
      })}
    </span></td>
    {columns.map(status => <td key={status}>{items.filter(task => task.status === status).length}</td>)}
    <td className={overdue > 0 ? 'sw-board-count-late' : undefined}>{overdue}</td>
    <td><strong>{items.length}</strong></td>
  </>
  const showLane = (key: string) => {
    const next = folded.filter(item => item !== key)
    localStorage.setItem('ttech-board-folded', JSON.stringify(next)); setFolded(next)
    setPicked(key)
    setDensity('line')
  }
  const split = !phone && layout !== 'status' && density !== 'count'
  const current = lanes.find(lane => lane.key === picked) ?? lanes[0]

  return <div className="sw-board-wrap">
    <div className="sw-board-options">
      <div className="sw-mode" role="group" aria-label="칸반 보기 방식">
        <button type="button" aria-pressed={layout === 'status'} onClick={() => setLayout('status')}>상태별</button>
        {groupable && <button type="button" aria-pressed={layout === 'person'} onClick={() => setLayout('person')}>담당자별</button>}
        <button type="button" aria-pressed={layout === 'company'} onClick={() => setLayout('company')}>업체별</button>
      </div>
      <div className="sw-mode" role="group" aria-label="카드 표시 방식">
        <button type="button" aria-pressed={density === 'card'} onClick={() => setDensity('card')}>크게</button>
        <button type="button" aria-pressed={density === 'line'} onClick={() => setDensity('line')}>한 줄</button>
        <button type="button" aria-pressed={density === 'count'} onClick={() => setDensity('count')}>요약</button>
      </div>
      {/* 모두 접기·펼치기: 줄이 여러 개인 담당자별·업체별 카드 보기에서만, 옵션 줄 오른쪽 끝에 작게. */}
      {density !== 'count' && !split && lanes.length > 1 && <button type="button" className="sw-board-foldall"
        onClick={() => {
          const keys = lanes.map(lane => lane.key), all = keys.every(key => folded.includes(key))
          const next = all ? folded.filter(key => !keys.includes(key)) : [...new Set([...folded, ...keys])]
          localStorage.setItem('ttech-board-folded', JSON.stringify(next)); setFolded(next)
        }}>
        {lanes.every(lane => folded.includes(lane.key)) ? <><ChevronsUpDown size={15} aria-hidden="true" />모두 펼치기</> : <><ChevronsDownUp size={15} aria-hidden="true" />모두 접기</>}</button>}
    </div>

    {phone && density !== 'count' && <div className={`sw-board-tabs${dragTask ? ' sw-board-tabs-drop' : ''}`} role="tablist" aria-label="상태">{columns.map((status, index) =>
      <button type="button" role="tab" key={status} className={`sw-board-tab-${index}${touchDrag?.target === status ? ' sw-board-tab-over' : ''}`} data-drop-status={status}
        aria-selected={phoneStatus === status} onClick={() => setPhoneStatus(status)}><i aria-hidden="true" />{status}<small>{tasks.filter(task => task.status === status).length}</small></button>)}</div>}
    {touchDrag?.moved && <div className="sw-board-ghost" aria-hidden="true" style={{ left: touchDrag.x, top: touchDrag.y }}>
      {touchDrag.task.title || touchDrag.task.company}<small>{touchDrag.target ? touchDrag.target + '(으)로 옮기기' : '위 탭에 놓으세요'}</small></div>}

    {density === 'count' ? <div className="sw-table-scroll sw-board-counts">
      <p className="sw-legend" aria-hidden="true">{columns.map((status, index) => <span key={status}><i className={'sw-stack-' + index} />{status}</span>)}</p>
      <table className="sw-table sw-dash-table">
        <thead><tr>
          <th scope="col">{layout === 'person' ? '담당자' : layout === 'company' ? '업체' : '구분'}</th>
          <th scope="col" className="sw-dash-text">구성</th>
          {columns.map(status => <th key={status} scope="col">{status}</th>)}
          <th scope="col">지연</th><th scope="col">합계</th>
        </tr></thead>
        <tbody>{lanes.map(lane => <tr key={lane.key} className={lane.mine ? 'sw-dash-current' : undefined}>
          <th scope="row"><button type="button" className="sw-board-count-name" title="이 줄을 한 줄 카드로 보기" onClick={() => showLane(lane.key)}>
            {lane.name}{lane.mine && <b className="sw-dash-chip">나</b>}</button></th>
          {countCells(lane.tasks, lane.overdue, maxLane)}
        </tr>)}</tbody>
        <tfoot><tr><th scope="row">합계</th>{countCells(tasks, tasks.filter(task => overdueDays(task, today) > 0).length, Math.max(1, tasks.length))}</tr></tfoot>
      </table>
      {!tasks.length && <p className="sw-empty">업무가 없습니다.</p>}
    </div>
    : layout === 'status' && phone ? <div className="sw-board sw-board-phone" role="list" aria-label="칸반">{shown.map(status => column(tasks, status, columns.indexOf(status)))}</div>
    // 상태별(2026-12-22 사용자 요청): 담당자별처럼 왼쪽 목록에서 고른 상태 하나만 오른쪽에 넓게(카드를 여러 줄로) 보인다.
    // '전체'는 칸 3개. 카드를 왼쪽 상태 버튼에 끌어 놓아도 그 상태로 옮긴다.
    // 배치·모양은 담당자별·업체별과 같다(왼쪽 머리줄+목록, 오른쪽 머리줄+칸).
    : layout === 'status' ? <div className="sw-board-split">
        <div className="sw-board-picker-side">
        <header className="sw-board-picker-head"><strong>상태</strong><span>{columns.length}칸</span></header>
        <nav className="sw-board-picker sw-board-picker-status" aria-label="상태 선택">
          {(['all', ...columns] as const).map(status => {
            const own = status === 'all' ? tasks : tasks.filter(task => task.status === status), late = own.filter(task => overdueDays(task, today) > 0).length
            const drop = status !== 'all' && !!dragging && dragging.status !== status
            return <button type="button" key={status} aria-current={statusPick === status || undefined} onClick={() => setStatusPick(status)}
              className={drop && over === 'pick:' + status ? 'sw-board-over' : undefined}
              onDragOver={event => { if (drop) { event.preventDefault(); setOver('pick:' + status) } }} onDragLeave={() => setOver(current => current === 'pick:' + status ? undefined : current)}
              onDrop={event => {
                event.preventDefault(); setOver(undefined); setDragging(undefined)
                const task = tasks.find(item => item.id === event.dataTransfer.getData('text/plain'))
                if (status !== 'all' && task && task.status !== status && canEdit(task)) changeStatus(task, status)
              }}>
              <strong>{status !== 'all' && <i className={'sw-stack-' + columns.indexOf(status)} aria-hidden="true" />}{status === 'all' ? '전체' : status}</strong>
              <small>{own.length}건</small>
              {late > 0 && <b className="sw-overdue-badge">지연 {late}</b>}
            </button>
          })}
        </nav>
        </div>
        {(() => {
          const own = statusPick === 'all' ? tasks : tasks.filter(task => task.status === statusPick), late = own.filter(task => overdueDays(task, today) > 0).length
          const all: Lane = { key: 'status', name: '전체', mine: false, last: false, has: () => true, tasks, overdue: late, open: 0 }
          return <section className="sw-board-picked" aria-label={(statusPick === 'all' ? '전체' : statusPick) + ' 업무'}>
            <header><strong>{statusPick === 'all' ? '전체' : statusPick}</strong><span>{own.length}건</span>
              {late > 0 && <b className="sw-overdue-badge">지연 {late}</b>}</header>
            {statusPick === 'all' ? <div className="sw-board" role="list" aria-label="칸반">{columns.map((status, index) => column(tasks, status, index, all))}</div>
              : <div className="sw-board sw-board-single" role="list" aria-label="칸반">{column(tasks, statusPick, columns.indexOf(statusPick), all)}</div>}
          </section>
        })()}
      </div>
      : split ? <div className="sw-board-split">
        <div className="sw-board-picker-side">
        <header className="sw-board-picker-head"><strong>{layout === 'company' ? '업체' : '담당자'}</strong><span>{lanes.length}{layout === 'company' ? '곳' : '명'}</span></header>
        <nav className="sw-board-picker" aria-label={layout === 'company' ? '업체 목록' : '담당자 목록'}>
          {lanes.map(lane => <button type="button" key={lane.key} aria-current={lane.key === current?.key || undefined} onClick={() => setPicked(lane.key)}>
            <strong>{lane.name}{lane.mine && <b className="sw-dash-chip">나</b>}</strong>
            <small>미완료 {lane.open} · 전체 {lane.tasks.length}</small>
            {lane.overdue > 0 && <b className="sw-overdue-badge">지연 {lane.overdue}</b>}
          </button>)}
          {!lanes.length && <p className="sw-empty">업무가 없습니다.</p>}
        </nav>
        </div>
        {current && <section className="sw-board-picked" aria-label={current.name + ' 업무'}>
          <header><strong>{current.name}</strong><span>{current.tasks.length}건</span>
            {current.overdue > 0 && <b className="sw-overdue-badge">지연 {current.overdue}</b>}
            {layout === 'company' && openCompany && !current.last && <button type="button" className="sw-board-picked-info" onClick={() => openCompany(current.name)}
              aria-label={`${current.name} 업체 정보`}><Building2 size={13} aria-hidden="true" />업체 정보</button>}
          </header>
          <div className="sw-board" role="list">{columns.map((status, index) => column(current.tasks, status, index, current))}</div>
        </section>}
      </div>
      : <div className="sw-board-lanes">
        {lanes.map(lane => {
          const closed = folded.includes(lane.key)
          return <section key={lane.key} className={`sw-board-lane${lane.mine ? ' sw-board-lane-mine' : ''}`} aria-label={lane.name + ' 업무'}>
            <button type="button" className="sw-board-lane-title" aria-expanded={!closed} onClick={() => toggleFold(lane.key)}>
              <ChevronDown size={16} className={closed ? 'sw-board-fold' : undefined} aria-hidden="true" />
              <strong>{lane.name}{lane.mine && <b className="sw-dash-chip">나</b>}</strong>
              <span>{lane.tasks.length}건</span>
              {lane.overdue > 0 && <b className="sw-overdue-badge">지연 {lane.overdue}</b>}
            </button>
            {layout === 'company' && openCompany && !lane.last && <button type="button" className="sw-board-lane-info" onClick={() => openCompany(lane.name)}
              aria-label={`${lane.name} 업체 정보`}><Building2 size={13} aria-hidden="true" />업체 정보</button>}
            {!closed && <div className={`sw-board${phone ? ' sw-board-phone' : ''}`} role="list">{shown.map(status => column(lane.tasks, status, columns.indexOf(status), lane))}</div>}
          </section>
        })}
        {!lanes.length && <p className="sw-empty">업무가 없습니다.</p>}
      </div>}

    {moving && <div className="sw-sheet-backdrop" onClick={() => setMoving(undefined)}>
      <div className="sw-sheet" role="dialog" aria-modal="true" aria-label="상태 옮기기" onClick={event => event.stopPropagation()}>
        <i className="sw-sheet-grip" aria-hidden="true" />
        <p className="sw-sheet-title"><strong>{moving.title || moving.company}</strong><small>어디로 옮길까요?</small></p>
        {columns.map(status => <button type="button" key={status} className="sw-sheet-option" aria-current={moving.status === status || undefined}
          onClick={() => { if (moving.status !== status) { changeStatus(moving, status); setPhoneStatus(status) } setMoving(undefined) }}>
          <i className={'sw-stack-' + columns.indexOf(status)} aria-hidden="true" />{status}{moving.status === status && <Check size={18} aria-label="지금 상태" />}
        </button>)}
        <button type="button" className="sw-sheet-cancel" onClick={() => setMoving(undefined)}>취소</button>
      </div>
    </div>}
  </div>
}
