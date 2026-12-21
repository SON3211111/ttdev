import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Building2, CalendarClock, CircleAlert, Clock3, SquareKanban, X } from 'lucide-react'
import { CategoryBadge, CategoryBadges } from './SharedBadges'
import { MemoText } from './MemoText'
import { allCategories, categoryLabel, type Category, type Task } from './smartwork-data'

// 업체 한 줄(서버가 업체마다 센 값, GET work/companies). 업무 이력은 상세를 열 때 따로 읽는다.
// 2026-12-15: 상태별 건수·기한 초과·마지막 활동·다음 미팅·구분별 건수·견적→납품을 더했다(예전 서버는 보내지 않아 0으로 본다).
export type CompanyRow = {
  name: string; ownerName: string | null; recentMeeting: string | null; nextMeeting?: string | null; lastActivity?: string | null
  openCount: number; total: number; waiting?: number; inProgress?: number; done?: number; overdue?: number
  quotesDone?: number; quotesDelivered?: number; categories?: Partial<Record<Category, number>>; openCategories: Category[]
}

const IDLE_DAYS = 30
const shortName = (name: string | null) => (name ?? '—').replace(/\s*\(.*\)$/u, '')
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const md = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`
const statusParts = (row: CompanyRow) => [['대기', row.waiting ?? 0], ['진행 중', row.inProgress ?? 0], ['완료', row.done ?? 0]] as const
const idleDays = (row: CompanyRow, today: string) => row.lastActivity ? daysBetween(row.lastActivity, today) : undefined
// 챙겨야 할 이유: 기한 초과, 미완료가 있는데 30일 넘게 활동 없음.
function careReasons(row: CompanyRow, today: string) {
  const reasons: string[] = []
  if ((row.overdue ?? 0) > 0) reasons.push(`기한 초과 ${row.overdue}건`)
  const idle = idleDays(row, today)
  if (row.openCount > 0 && idle !== undefined && idle >= IDLE_DAYS) reasons.push(`${idle}일째 활동 없음`)
  return reasons
}

// 상태 3색 누적 막대(업무현황 칸반 요약과 같은 색·모양). width는 가장 많은 업체 기준.
function StatusStack({ row, width }: { row: CompanyRow; width: number }) {
  return <span className="sw-stack" style={{ width: `${width}%` }}>
    {statusParts(row).map(([status, count], index) => count > 0 && <i key={status} className={'sw-stack-' + index} style={{ flexGrow: count }} title={`${status} ${count}건`} />)}
  </span>
}
const statusLegend = <p className="sw-legend" aria-hidden="true">{['대기', '진행 중', '완료'].map((status, index) => <span key={status}><i className={'sw-stack-' + index} />{status}</span>)}</p>

// 업무 구분 도넛(2026-12-17: 통합 구분 전부, 여러 구분을 고른 업무는 구분마다 1건씩 센다): 조각 사이 2px 틈, 범례에 건수·비율을 항상 적는다(라이트의 자홍은 바탕 대비가 낮아 숫자로 보완). 화면 읽기용 표를 함께 둔다.
const donutOrder: Category[] = allCategories
function CategoryDonut({ counts }: { counts: Partial<Record<Category, number>> }) {
  const [active, setActive] = useState<Category>()
  const parts = donutOrder.map(category => ({ category, count: counts[category] ?? 0 })).filter(part => part.count > 0)
  const total = parts.reduce((sum, part) => sum + part.count, 0)
  if (!total) return <p className="sw-empty">아직 업무가 없습니다.</p>
  const radius = 42, circumference = 2 * Math.PI * radius, gap = parts.length > 1 ? 2 : 0
  // 조각마다 시작 위치(앞 조각 길이의 합)를 미리 센다.
  const segments = parts.map((part, index) => ({ ...part, length: part.count / total * circumference,
    offset: parts.slice(0, index).reduce((sum, item) => sum + item.count / total * circumference, 0) }))
  const pick = parts.find(part => part.category === active)
  return <div className="sw-donut">
    <svg viewBox="0 0 100 100" role="img" aria-label="업무 구분 비율" onMouseLeave={() => setActive(undefined)}>
      <circle cx="50" cy="50" r={radius} className="sw-donut-track" />
      {segments.map(({ length, offset, ...part }) =>
        <circle key={part.category} cx="50" cy="50" r={radius} className={`sw-donut-part sw-cat-${part.category}${active && active !== part.category ? ' is-dim' : ''}`}
          strokeDasharray={`${Math.max(0.1, length - gap)} ${circumference}`} strokeDashoffset={-offset} onMouseEnter={() => setActive(part.category)}>
          <title>{`${categoryLabel(part.category)} ${part.count}건 (${Math.round(part.count / total * 100)}%)`}</title>
        </circle>)}
      <text x="50" y="47" className="sw-donut-total">{pick ? pick.count : total}</text>
      <text x="50" y="61" className="sw-donut-caption">{pick ? categoryLabel(pick.category) : '구분 합계'}</text>
    </svg>
    <ul className="sw-donut-legend">{parts.map(part => <li key={part.category} onMouseEnter={() => setActive(part.category)} onMouseLeave={() => setActive(undefined)}>
      <i className={`sw-cat-${part.category}`} aria-hidden="true" /><span>{categoryLabel(part.category)}</span>
      <b>{part.count}건</b><small>{Math.round(part.count / total * 100)}%</small>
    </li>)}</ul>
  </div>
}

function ClientDrawer({ row, today, close, loadHistory, openWork, showOnBoard }: {
  row: CompanyRow; today: string; close: () => void; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]>
  openWork: (id: string) => void; showOnBoard: (name: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [history, setHistory] = useState<{ name: string; tasks?: Task[]; error?: boolean }>({ name: row.name })
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    loadHistory(row.name, controller.signal)
      .then(tasks => setHistory({ name: row.name, tasks: [...tasks].sort((left, right) => right.start.localeCompare(left.start)) }))
      .catch(() => { if (!controller.signal.aborted) setHistory({ name: row.name, error: true }) })
    return () => controller.abort()
  }, [row.name, loadHistory])
  const tasks = history.name === row.name ? history.tasks : undefined
  const idle = idleDays(row, today)
  const reasons = careReasons(row, today)
  return <dialog ref={ref} className="sw-drawer" aria-labelledby="sw-client-title" onCancel={event => { event.preventDefault(); close() }}>
    <header><Building2 size={19} /><h2 id="sw-client-title">{row.name}</h2><button className="sw-icon-button" aria-label="업체 상세 닫기" type="button" onClick={close}><X size={20} /></button></header>
    <div className="sw-drawer-fields">
      {reasons.length > 0 && <p className="sw-crm-reasons">{reasons.map(reason => <b key={reason} className="sw-overdue-badge">{reason}</b>)}</p>}
      <dl className="sw-crm-facts">
        <div><dt>담당자</dt><dd>{shortName(row.ownerName)}</dd></div>
        <div><dt>업무</dt><dd>전체 {row.total} · 미완료 {row.openCount}{(row.overdue ?? 0) > 0 ? ` · 지연 ${row.overdue}` : ''}</dd></div>
        <div><dt>마지막 활동</dt><dd>{row.lastActivity ? `${row.lastActivity}${idle !== undefined ? ` (${idle === 0 ? '오늘' : idle + '일 전'})` : ''}` : '—'}</dd></div>
        <div><dt>미팅</dt><dd>최근 {row.recentMeeting ?? '—'} · 다음 {row.nextMeeting ?? '예정 없음'}</dd></div>
        {(row.quotesDone ?? 0) > 0 && <div><dt>견적→납품</dt><dd>완료 견적 {row.quotesDone}건 중 {row.quotesDelivered ?? 0}건 납품</dd></div>}
      </dl>
      <p className="sw-crm-drawer-tools"><button type="button" className="sw-secondary" onClick={() => showOnBoard(row.name)}><SquareKanban size={16} />칸반에서 보기</button></p>
      <h3>업무 이력</h3>
      {history.error ? <p className="sw-empty">업무 이력을 불러오지 못했습니다.</p> : !tasks ? <p className="sw-empty">불러오는 중…</p> : !tasks.length ? <p className="sw-empty">업무가 없습니다.</p> : null}
      <ol className="sw-timeline sw-crm-history">{(tasks ?? []).map(task => <li key={task.id}>
        <button type="button" onClick={() => openWork(task.id)} title="업무 상세 열기">
          <time>{task.start}</time><CategoryBadges categories={task.categories} /><strong>{task.title || task.company}</strong><small>{task.status}</small>
        </button>
        <MemoText text={task.notes} empty="기록 없음" />
      </li>)}</ol>
    </div>
  </dialog>
}

// 정렬(2026-12-21 사용자 요청으로 '오래 연락 없는 순' 뺌. 30일 넘게 활동 없는 업체는 '챙겨야 할 거래처'에 따로 나온다).
type Sort = 'open' | 'recent' | 'name'
// 목록 순서: 기본은 이름 순(2026-12-21 사용자 요청), 선택 목록도 이름 순을 맨 앞에.
const sorts: Record<Sort, string> = { name: '이름 순', open: '미완료 많은 순', recent: '최근 활동 순' }

export function ClientsView({ teamName, companies, search, today, loadHistory, openWork, showOnBoard, openName, setOpenName }: {
  teamName?: string; companies?: CompanyRow[]; search: string; today: string; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]>
  openWork: (id: string) => void; showOnBoard: (name: string) => void; openName?: string; setOpenName: (name?: string) => void
}) {
  const [find, setFind] = useState('')
  const [sort, setSort] = useState<Sort>('name')
  const [allBars, setAllBars] = useState(false)
  const rows = companies ?? []
  const selected = rows.find(row => row.name === openName)
  const terms = [search, find].map(term => term.trim().toLowerCase())
  const lastOf = (row: CompanyRow) => row.lastActivity ?? ''
  const shown = rows.filter(row => terms.every(term => row.name.toLowerCase().includes(term))).sort((left, right) =>
    sort === 'name' ? left.name.localeCompare(right.name, 'ko')
      : sort === 'recent' ? lastOf(right).localeCompare(lastOf(left))
        : right.openCount - left.openCount || (right.overdue ?? 0) - (left.overdue ?? 0) || right.total - left.total)
  const active = rows.filter(row => row.openCount > 0).length
  const late = rows.filter(row => (row.overdue ?? 0) > 0).length
  const idle = rows.filter(row => { const days = idleDays(row, today); return days !== undefined && days >= IDLE_DAYS }).length
  const kpis = [
    { label: '전체 거래처', count: rows.length, icon: Building2, color: 'blue' },
    { label: '진행 중인 거래처', count: active, icon: Clock3, color: 'green' },
    { label: '기한 초과 업체', count: late, icon: CircleAlert, color: 'red' },
    { label: `${IDLE_DAYS}일 무활동 업체`, count: idle, icon: CalendarClock, color: 'slate' },
  ]
  const byWork = [...rows].sort((left, right) => right.openCount - left.openCount || right.total - left.total || left.name.localeCompare(right.name, 'ko'))
  const bars = allBars ? byWork : byWork.slice(0, 8)
  const maxTotal = Math.max(1, ...rows.map(row => row.total))
  const counts = rows.reduce<Partial<Record<Category, number>>>((sum, row) => {
    for (const [category, count] of Object.entries(row.categories ?? {}) as [Category, number][]) sum[category] = (sum[category] ?? 0) + count
    return sum
  }, {})
  const quotesDone = rows.reduce((sum, row) => sum + (row.quotesDone ?? 0), 0)
  const quotesDelivered = rows.reduce((sum, row) => sum + (row.quotesDelivered ?? 0), 0)
  const care = rows.map(row => ({ row, reasons: careReasons(row, today) })).filter(item => item.reasons.length)
    .sort((left, right) => (right.row.overdue ?? 0) - (left.row.overdue ?? 0) || lastOf(left.row).localeCompare(lastOf(right.row)))

  return <>
    <header className="sw-page-intro"><h1 className="sw-page-title">업체 관리</h1>{teamName && <span>{teamName}</span>}</header>
    <div className="sw-kpis sw-crm-kpis">{kpis.map(({ label, count, icon: Icon, color }) =>
      <section className="sw-card sw-stat" key={label}>
        <span className={`sw-stat-icon sw-stat-${color}`}><Icon size={21} /></span>
        <span><span className="sw-stat-label">{label}</span><strong>{count}<small>곳</small></strong></span>
      </section>)}</div>
    {/* 넓은 화면(2026-12-21): 왼쪽 챙길 거래처·업체 표, 오른쪽 그래프 둘. 창 높이에 맞추고 표만 안에서 스크롤. 좁으면 차례로 쌓는다. */}
    {!companies ? <p className="sw-empty" role="status">불러오는 중…</p> : <div className="sw-crm-body">
      <section className="sw-card sw-module sw-crm-care-card" aria-labelledby="crm-care">
        <h2 id="crm-care" className="sw-dash-title">챙겨야 할 거래처</h2>
        {care.length ? <ul className="sw-crm-care">{care.map(({ row, reasons }) => <li key={row.name}>
          <button type="button" onClick={() => setOpenName(row.name)}><strong>{row.name}</strong><span>{reasons.join(' · ')}</span><small>{shortName(row.ownerName)}</small></button>
        </li>)}</ul> : <p className="sw-empty">지금 챙겨야 할 거래처가 없어요.</p>}
      </section>
      <div className="sw-crm-grid">
        <section className="sw-card sw-module sw-crm-bars-card" aria-labelledby="crm-bars">
          <h2 id="crm-bars" className="sw-dash-title">업체별 업무</h2>
          {statusLegend}
          {rows.length ? <ul className="sw-bars sw-crm-bars" aria-label="업체별 업무 상태">{bars.map(row => <li key={row.name}>
            <button type="button" onClick={() => setOpenName(row.name)} title={`${row.name} · 대기 ${row.waiting ?? 0} · 진행 중 ${row.inProgress ?? 0} · 완료 ${row.done ?? 0}${(row.overdue ?? 0) > 0 ? ` · 지연 ${row.overdue}` : ''}`}>
              <span className="sw-bars-name">{row.name}</span>
              <span className="sw-bars-track sw-crm-track"><StatusStack row={row} width={row.total / maxTotal * 100} /></span>
              <span className="sw-bars-value">{row.total}</span>
            </button>
          </li>)}</ul> : <p className="sw-empty">업체가 적힌 업무가 없습니다.</p>}
          {byWork.length > 8 && <button type="button" className="sw-link-button" onClick={() => setAllBars(value => !value)}>{allBars ? '상위 8곳만 보기' : `전체 ${byWork.length}곳 보기`}</button>}
          {/* 화면 읽기용 표. 표는 sr-only의 1px 높이가 안 걸려 페이지를 늘리므로 div로 감싼다. */}
          <div className="sr-only"><table><caption>업체별 업무 상태 건수</caption>
            <thead><tr><th scope="col">업체</th><th scope="col">대기</th><th scope="col">진행 중</th><th scope="col">완료</th><th scope="col">지연</th></tr></thead>
            <tbody>{byWork.map(row => <tr key={row.name}><th scope="row">{row.name}</th><td>{row.waiting ?? 0}</td><td>{row.inProgress ?? 0}</td><td>{row.done ?? 0}</td><td>{row.overdue ?? 0}</td></tr>)}</tbody>
          </table></div>
        </section>
        <section className="sw-card sw-module" aria-labelledby="crm-donut">
            <h2 id="crm-donut" className="sw-dash-title">업무 구분</h2>
            <CategoryDonut counts={counts} />
            <p className="sw-hint sw-donut-note">구분을 여러 개 고른 업무는 구분마다 1건씩 셉니다.</p>
            {/* 비율은 오른쪽에 따로(2026-12-21): 문장이 줄바꿈돼도 '(0%)'만 아랫줄에 떨어지지 않게 */}
            {quotesDone > 0 && <p className="sw-crm-convert"><span>완료한 견적 <b>{quotesDone}건</b> 중 <b>{quotesDelivered}건</b>이 납품으로 이어졌어요</span>
              <strong aria-label={`납품 전환율 ${Math.round(quotesDelivered / quotesDone * 100)}%`}>{Math.round(quotesDelivered / quotesDone * 100)}%</strong></p>}
            <div className="sr-only"><table><caption>업무 구분별 건수</caption><tbody>{donutOrder.map(category => <tr key={category}><th scope="row">{categoryLabel(category)}</th><td>{counts[category] ?? 0}</td></tr>)}</tbody></table></div>
        </section>
      </div>
      <section className="sw-card sw-module sw-crm-table-card">
        <div className="sw-filter">
          <label>업체 검색<input value={find} onChange={event => setFind(event.target.value)} placeholder="업체명을 입력하세요…" /></label>
          <label>정렬<select value={sort} onChange={event => setSort(event.target.value as Sort)}>{(Object.keys(sorts) as Sort[]).map(value => <option key={value} value={value}>{sorts[value]}</option>)}</select></label>
        </div>
        {statusLegend}
        <div className="sw-table-scroll" role="region" aria-label="업체 목록" tabIndex={0}><table className="sw-table sw-client-table">
          <thead><tr><th>업체명</th><th>담당자</th><th>업무 상태</th><th>지연</th><th>마지막 활동</th><th>다음 미팅</th><th><span className="sr-only">보기</span></th></tr></thead>
          <tbody>{shown.map(row => {
            const days = idleDays(row, today)
            return <tr key={row.name}>
              <td><strong>{row.name}</strong><span className="sw-buttons">{row.openCategories.map(category => <CategoryBadge key={category} category={category} />)}</span></td>
              <td>{shortName(row.ownerName)}</td>
              <td className="sw-stack-cell"><StatusStack row={row} width={row.total / maxTotal * 100} /><small className="sw-crm-counts">대기 {row.waiting ?? 0} · 진행 {row.inProgress ?? 0} · 완료 {row.done ?? 0}</small></td>
              <td className={(row.overdue ?? 0) > 0 ? 'sw-dash-danger' : undefined}>{row.overdue ?? 0}</td>
              <td className={row.openCount > 0 && days !== undefined && days >= IDLE_DAYS ? 'sw-dash-danger' : undefined}>{row.lastActivity ? `${md(row.lastActivity)} (${days === 0 ? '오늘' : days + '일 전'})` : '—'}</td>
              <td>{row.nextMeeting ? md(row.nextMeeting) : '—'}</td>
              <td><div className="sw-buttons">
                <button type="button" className="sw-icon-button" aria-label={row.name + ' 상세'} title="업체 상세" onClick={() => setOpenName(row.name)}><ArrowUpRight size={17} /></button>
                <button type="button" className="sw-icon-button" aria-label={row.name + ' 칸반에서 보기'} title="칸반에서 보기" onClick={() => showOnBoard(row.name)}><SquareKanban size={17} /></button>
              </div></td>
            </tr>
          })}</tbody>
        </table></div>
        {!shown.length && <p className="sw-empty">검색 조건에 맞는 업체가 없습니다.</p>}
      </section>
    </div>}
    {selected && <ClientDrawer row={selected} today={today} close={() => setOpenName(undefined)} loadHistory={loadHistory} openWork={openWork} showOnBoard={showOnBoard} />}
  </>
}
