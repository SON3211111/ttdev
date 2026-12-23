import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { usePhone } from './use-phone'
import { ArrowRight, Building2, Columns3, LayoutList, List, RotateCcw, Table2, UserRound, Users, ChevronDown, ChevronsDownUp, ChevronsUpDown, X } from 'lucide-react'
import { UNDO_MS } from './trash-store'
import PickMenu from './PickMenu'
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
// 휴대폰(2026-12-23 다시 배치): 상태 탭으로 한 칸씩 보고, 카드를 길게 누르면 아래(엄지 닿는 곳)에 상태 칸 3개가 올라온다.
// 그대로 끌어다 놓거나, 손을 뗀 뒤 칸을 눌러 옮긴다. 옮기면 '되돌리기' 띠가 잠깐 뜬다.
const HOLD_HINT = 'ttech-board-hold-hint'
const toStatus: Record<WorkStatus, string> = { 대기: '대기로', '진행 중': '진행 중으로', 완료: '완료로' }
const dropAt = (touch: Touch) => (document.elementFromPoint(touch.clientX, touch.clientY)?.closest('[data-drop-status]') as HTMLElement | null)?.dataset.dropStatus as WorkStatus | undefined
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
type Layout = 'status' | 'person' | 'company'
const noCompany = '업체 미지정'
type Lane = { key: string; name: string; mine: boolean; last: boolean; has: (task: Task) => boolean; tasks: Task[]; overdue: number; open: number }
type Density = 'card' | 'line' | 'count'
const stored = <T extends string>(key: string, values: readonly T[], fallback: T): T => {
  const value = localStorage.getItem(key)
  return values.includes(value as T) ? value as T : fallback
}

export default function KanbanBoard({ tasks, today, open, canEdit, changeStatus, pendingId, groupable, myId, openCompany, loading, head }: {
  tasks: Task[]; today: string; open: (task: Task) => void
  canEdit: (task: Task) => boolean; changeStatus: (task: Task, status: WorkStatus) => Promise<boolean>; pendingId?: string
  groupable: boolean; myId?: number
  // 업체별 보기에서 업체 줄의 '업체 정보'(업체 관리 상세). 업체 관리가 있는 영업팀에서만 준다(2026-12-15).
  openCompany?: (name: string) => void
  // 도구 줄(2026-12-23): 달 이동·담당자·보기 단추를 한 줄에 두려고 보기 단추(modes)를 넘겨 부르는 쪽이 줄을 만든다. 불러오는 동안에도 줄은 남는다.
  loading?: boolean; head: (modes: ReactNode) => ReactNode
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
  // 손가락 끌기: 카드를 0.45초 누르면 집어 든다(held). 움직이면 drag, 움직이지 않고 떼면 칸을 눌러 고르게 남겨 둔다(moving).
  const [held, setHeld] = useState<{ task: Task; x: number; y: number }>()
  const [drag, setDrag] = useState<{ x: number; y: number; target?: WorkStatus }>()
  const [moved, setMoved] = useState<{ task: Task; from: WorkStatus; to: WorkStatus }>()
  const [hint, setHint] = useState(() => !localStorage.getItem(HOLD_HINT))
  const hideHint = () => { localStorage.setItem(HOLD_HINT, '1'); setHint(false) }
  const shown = phone ? [phoneStatus] : columns
  const dropTask = held?.task ?? moving
  const cancelMove = () => { setHeld(undefined); setDrag(undefined); setMoving(undefined) }
  const moveTo = async (task: Task, status: WorkStatus) => {
    cancelMove()
    if (task.status === status) return
    setMoved(undefined)
    if (!await changeStatus(task, status)) return
    setPhoneStatus(status)
    setMoved({ task, from: task.status, to: status })
  }
  const undoMove = async () => {
    if (!moved) return
    const latest = tasks.find(item => item.id === moved.task.id) ?? { ...moved.task, status: moved.to }
    setMoved(undefined)
    if (await changeStatus(latest, moved.from)) setPhoneStatus(moved.from)
  }
  const release = useEffectEvent((task: Task, status: WorkStatus) => void moveTo(task, status))
  useEffect(() => {
    if (!held) return
    // 칸이 손가락 밑에 올라올 수 있어, 집은 자리에서 24px 넘게 움직여야 끌기로 본다.
    const far = (touch: Touch) => Math.hypot(touch.clientX - held.x, touch.clientY - held.y) > 24
    const move = (event: TouchEvent) => {
      event.preventDefault()
      const touch = event.touches[0]
      setDrag(current => current || far(touch) ? { x: touch.clientX, y: touch.clientY, target: dropAt(touch) } : undefined)
    }
    const end = (event: TouchEvent) => {
      event.preventDefault() // 뗀 뒤 따라오는 클릭이 업무 상세나 칸을 누르지 않게.
      const touch = event.changedTouches[0], target = dropAt(touch)
      setHeld(undefined)
      setDrag(undefined)
      if (!far(touch)) setMoving(held.task)
      else if (target) release(held.task, target)
    }
    const cancel = () => { setHeld(undefined); setDrag(undefined) }
    document.addEventListener('touchmove', move, { passive: false })
    document.addEventListener('touchend', end, { passive: false })
    document.addEventListener('touchcancel', cancel)
    return () => { document.removeEventListener('touchmove', move); document.removeEventListener('touchend', end); document.removeEventListener('touchcancel', cancel) }
  }, [held])
  useEffect(() => {
    if (!moving) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMoving(undefined) }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [moving])
  useEffect(() => {
    if (!moved) return
    const timer = window.setTimeout(() => setMoved(undefined), UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [moved])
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

  const card = (task: Task, showOwner: boolean, showCompany: boolean) => {
    const late = overdueDays(task, today), editable = canEdit(task), busy = pendingId === task.id, done = task.status === '완료'
    const name = task.title || task.company
    const detail = [showCompany && task.company && task.title ? task.company : '', showOwner && task.assigneeName ? shortName(task.assigneeName) : '',
      done && task.completedDate ? task.completedDate + ' 완료' : '마감 ' + task.end].filter(Boolean).join(' · ')
    // 휴대폰: 누르고 있으면 집어 든다(그 전에 움직이면 스크롤로 보고 취소).
    const hold = phone && editable && !busy ? {
      onTouchStart: (event: React.TouchEvent) => {
        const { clientX: x, clientY: y } = event.touches[0]
        press.current = { x, y, timer: window.setTimeout(() => { navigator.vibrate?.(15); hideHint(); setMoved(undefined); setHeld({ task, x, y }) }, 450) }
      },
      onTouchMove: (event: React.TouchEvent) => {
        const start = press.current, { clientX: x, clientY: y } = event.touches[0]
        if (start && Math.hypot(x - start.x, y - start.y) > 8) window.clearTimeout(start.timer)
      },
      onTouchEnd: () => window.clearTimeout(press.current?.timer),
      onTouchCancel: () => window.clearTimeout(press.current?.timer),
      onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
    } : {}
    return <li key={task.id} className={`sw-board-card${density === 'line' ? ' sw-board-line' : ''}${late > 0 ? ' sw-board-late' : ''}${busy ? ' sw-board-busy' : ''}${dropTask?.id === task.id ? ' sw-board-lifted' : ''}`} {...hold}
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
      {/* 상태 옮기기 버튼(PC > <, 휴대폰 ⇄)은 2026-12-22 사용자 요청으로 뺐다. PC는 끌어 놓기, 휴대폰은 길게 눌러 옮긴다. */}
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
        if (task && accepts && task.status !== status && canEdit(task)) void changeStatus(task, status)
      }}>
      {lane === undefined ? <h3>{status} <small>{list.length}건</small></h3> : <h4 className="sw-lane-col-head"><i className={'sw-stack-' + index} aria-hidden="true" />{status} <small>{list.length}</small></h4>}
      <ul ref={watchFade}>{list.map(task => card(task, groupable && layout !== 'person', layout !== 'company'))}</ul>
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

  // 모두 접기·펼치기: 줄이 여러 개인 담당자별·업체별 카드 보기에서만(휴대폰).
  const foldAll = density !== 'count' && !split && lanes.length > 1 && <button type="button" className="sw-board-foldall"
    onClick={() => {
      const keys = lanes.map(lane => lane.key), all = keys.every(key => folded.includes(key))
      const next = all ? folded.filter(key => !keys.includes(key)) : [...new Set([...folded, ...keys])]
      localStorage.setItem('ttech-board-folded', JSON.stringify(next)); setFolded(next)
    }}>
    {lanes.every(lane => folded.includes(lane.key)) ? <><ChevronsUpDown size={15} aria-hidden="true" />모두 펼치기</> : <><ChevronsDownUp size={15} aria-hidden="true" />모두 접기</>}</button>
  // 휴대폰은 단추 여섯 개 대신 목록 두 개: 담당자 목록과 같은 폭으로 한 줄에 놓는다.
  const modes = phone ? <>
    <PickMenu name="보기 방식" className="sw-board-pick" current={layout} onPick={value => setLayout(value as Layout)} items={[
      { value: 'status', name: '상태별', icon: Columns3 }, ...(groupable ? [{ value: 'person', name: '담당자별', icon: UserRound }] : []), { value: 'company', name: '업체별', icon: Building2 }]} />
    <PickMenu name="카드 크기" className="sw-board-pick" current={density} onPick={value => setDensity(value as Density)} items={[
      { value: 'card', name: '크게', icon: LayoutList }, { value: 'line', name: '한 줄', icon: List }, { value: 'count', name: '요약', note: '건수 표', icon: Table2 }]} />
    {foldAll}
  </> : <div className="sw-board-options">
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
  </div>

  if (loading) return <>{head(modes)}<p className="sw-empty" role="status">업무를 불러오는 중…</p></>
  return <>{head(modes)}<div className="sw-board-wrap">
    {phone && density !== 'count' && <div className="sw-board-tabs" role="tablist" aria-label="상태">{columns.map((status, index) =>
      <button type="button" role="tab" key={status} className={'sw-board-tab-' + index}
        aria-selected={phoneStatus === status} onClick={() => setPhoneStatus(status)}><i aria-hidden="true" />{status}<small>{tasks.filter(task => task.status === status).length}</small></button>)}</div>}
    {phone && hint && density !== 'count' && tasks.some(canEdit) && <p className="sw-board-hint">내 업무 카드를 길게 눌러 상태를 옮기세요
      <button type="button" aria-label="안내 닫기" onClick={hideHint}><X size={16} aria-hidden="true" /></button></p>}
    {drag && held && <div className="sw-board-ghost" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>{held.task.title || held.task.company}</div>}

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
                if (status !== 'all' && task && task.status !== status && canEdit(task)) void changeStatus(task, status)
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
            <header><strong>{statusPick === 'all' ? '전체' : statusPick}</strong><span>{own.length}건</span></header>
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

    {phone && dropTask && <div className="sw-sheet-backdrop sw-drop-backdrop" onClick={cancelMove}>
      <div className="sw-drop" role="dialog" aria-modal="true" aria-label="상태 옮기기" onClick={event => event.stopPropagation()}>
        <p className="sw-drop-title"><span><strong>{dropTask.title || dropTask.company}</strong><small>{held ? '칸에 끌어다 놓으세요' : '옮길 상태를 누르세요'}</small></span>
          <button type="button" className="sw-icon-button" aria-label="취소" onClick={cancelMove}><X size={20} aria-hidden="true" /></button></p>
        <div className="sw-drop-targets">{columns.map((status, index) => {
          const now = dropTask.status === status
          return <button type="button" key={status} className={`sw-drop-${index}${drag?.target === status && !now ? ' is-over' : ''}`} data-drop-status={status} disabled={now}
            onClick={() => void moveTo(dropTask, status)}><i aria-hidden="true" />{status}{now && <small>지금 상태</small>}</button>
        })}</div>
      </div>
    </div>}
    {phone && moved && <div className="sw-undo-bar" role="status">
      <span><ArrowRight size={15} aria-hidden="true" /><em>‘{moved.task.title || moved.task.company}’ </em>{toStatus[moved.to]} 옮겼어요.</span>
      <button type="button" className="is-main" disabled={!!pendingId} onClick={() => void undoMove()}><RotateCcw size={14} aria-hidden="true" />되돌리기</button>
      <button type="button" className="sw-undo-close" aria-label="닫기" onClick={() => setMoved(undefined)}><X size={15} /></button>
    </div>}
  </div></>
}
