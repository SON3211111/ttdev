import { useEffect, useRef, useState } from 'react'
import { Plus, Search, X } from 'lucide-react'
import CompanyForm from './CompanyForm'
import PickMenu from './PickMenu'
import CompanyCard from './CompanyCard'
import { companyKey, koreanDay, useCompanies, type CompanyInfo } from '../api/companies'
import { companyId, type Task } from './smartwork-data'
import { categoryLabel, type Category } from './work-categories'

// 업체 한 줄(서버가 업체마다 센 값, GET work/companies). 업무 이력은 상세를 열 때 따로 읽는다.
// 2026-12-15: 상태별 건수·기한 초과·마지막 활동·다음 미팅·구분별 건수·견적→납품을 더했다(예전 서버는 보내지 않아 0으로 본다).
export type CompanyRow = {
  name: string; ownerName: string | null; recentMeeting: string | null; nextMeeting?: string | null; lastActivity?: string | null
  openCount: number; total: number; waiting?: number; inProgress?: number; done?: number; overdue?: number
  quotesDone?: number; quotesDelivered?: number; categories?: Partial<Record<Category, number>>; openCategories: Category[]
}

// 업체 표 한 줄: 우리 업무 집계에 등록된 업체 정보(info)를 이름으로 붙인다. 개인 업무에만 적은 업체는 info가 없다.
type ClientRow = CompanyRow & { info?: CompanyInfo }
const emptyRow = (name: string): CompanyRow => ({ name, ownerName: null, recentMeeting: null, openCount: 0, total: 0, openCategories: [] })
// 담당 직원: 가장 최근 업무의 담당자, 아직 업무가 없으면 업체를 등록한 직원.
const ownerOf = (row: ClientRow) => row.ownerName ?? row.info?.createdByName ?? null
const IDLE_DAYS = 30
const HISTORY_FIRST = 8
// 이력 한 줄 높이(첫 줄을 재기 전의 값)와 이력 아래 여백(px)
const HISTORY_ROW = 40, HISTORY_BELOW = 30
const monthDay = (value: string) => `${+value.slice(5, 7)}/${+value.slice(8, 10)}`
const shortName = (name: string | null) => (name ?? '—').replace(/\s*\(.*\)$/u, '')
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const statusParts = (row: CompanyRow) => [['대기', row.waiting ?? 0], ['진행 중', row.inProgress ?? 0], ['완료', row.done ?? 0]] as const
const idleDays = (row: CompanyRow, today: string) => row.lastActivity ? daysBetween(row.lastActivity, today) : undefined

/** 업체 한 곳의 내용. 넓은 화면은 목록 오른쪽에 그대로, 좁은 화면은 ClientDrawer 창 안에 나온다(close가 있으면 닫기 단추). */
function ClientDetail({ row, today, close, loadHistory, openWork, showOnBoard, edit }: {
  row: ClientRow; today: string; close?: () => void; edit: () => void; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]>
  openWork: (id: string) => void; showOnBoard: (name: string) => void
}) {
  const [history, setHistory] = useState<{ name: string; tasks?: Task[]; error?: boolean }>({ name: row.name })
  useEffect(() => {
    const controller = new AbortController()
    loadHistory(row.name, controller.signal)
      .then(tasks => setHistory({ name: row.name, tasks: [...tasks].sort((left, right) => right.start.localeCompare(left.start)) }))
      .catch(() => { if (!controller.signal.aborted) setHistory({ name: row.name, error: true }) })
    return () => controller.abort()
  }, [row.name, loadHistory])
  const tasks = history.name === row.name ? history.tasks : undefined
  const info = row.info
  const idle = idleDays(row, today)
  const [allHistory, setAllHistory] = useState(false)
  // 넓은 화면(목록 옆)에서는 스크롤 없이 보이도록 남은 높이에 들어가는 만큼만 이력을 보여 준다.
  const historyRef = useRef<HTMLOListElement>(null)
  const [fit, setFit] = useState(HISTORY_FIRST)
  useEffect(() => {
    const pane = historyRef.current?.closest('.sw-firm-pane .sw-firm-columns')
    if (!pane) return
    const measure = () => {
      if (!historyRef.current) return
      const top = historyRef.current.getBoundingClientRect().top + pane.scrollTop
      setFit(Math.min(HISTORY_FIRST, Math.max(1, Math.floor((pane.getBoundingClientRect().bottom - top - HISTORY_BELOW) / (historyRef.current.querySelector('li')?.offsetHeight || HISTORY_ROW)))))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [tasks, info])
  const visible = allHistory ? tasks : tasks?.slice(0, fit)
  return <>
    <header><h2 id="sw-client-title">{row.name}</h2>{close && <button className="sw-icon-button" aria-label="업체 상세 닫기" type="button" onClick={close}><X size={20} /></button>}</header>
    {/* 어느 업체든 같은 자리에 같은 칸이 오게 틀을 고정한다(2026-12-29): 기본 정보·담당자 / 업무 현황 여섯 칸 / 이력 표. 값이 없으면 '—'. */}
    <div className="sw-drawer-fields sw-firm-columns">
      <div className="sw-firm-pair"><CompanyCard info={info} edit={edit} owner={shortName(ownerOf(row))} /></div>
      <section className="sw-firm-section sw-firm-strip" aria-label="업무 현황">
        <dl className="sw-firm-counts">
          {statusParts(row).map(([status, count]) => <div key={status}><dt>{status}</dt><dd>{count}</dd></div>)}
          <div className={(row.overdue ?? 0) > 0 ? 'is-late' : undefined}><dt>지연</dt><dd>{row.overdue ?? 0}</dd></div>
          <div><dt>마지막 활동</dt><dd>{!row.lastActivity ? '—' : idle === 0 ? '오늘' : `${idle}일 전`}</dd></div>
          <div><dt>다음 미팅</dt><dd>{row.nextMeeting ? monthDay(row.nextMeeting) : '—'}</dd></div>
        </dl>
      </section>
      <section className="sw-firm-section" aria-label="업무 이력">
        <h3>업무 이력{!!tasks?.length && <small>{tasks.length}건</small>}
          {(tasks?.length ?? 0) > fit && <button type="button" className="sw-link-button" onClick={() => setAllHistory(value => !value)}>{allHistory ? '접기' : '전체 보기'}</button>}
          {row.total > 0 && <button type="button" className="sw-link-button" onClick={() => showOnBoard(row.name)}>보드에서 보기</button>}</h3>
        {history.error ? <p className="sw-firm-none">업무 이력을 불러오지 못했습니다.</p> : !tasks ? <p className="sw-firm-none">불러오는 중…</p> : !tasks.length ? <p className="sw-firm-none">아직 업무가 없습니다.</p> : null}
        <ol className="sw-firm-history" ref={historyRef}>{(visible ?? []).map(task => {
          const late = task.status !== '완료' && task.end < today
          return <li key={task.id}><button type="button" onClick={() => openWork(task.id)} title={task.title || task.company}>
            <strong>{task.title || task.company}</strong><span>{task.categories.map(categoryLabel).join(', ')}</span><time>{monthDay(task.start)}{task.end !== task.start && ' ~ ' + monthDay(task.end)}</time>
            <em className={late ? 'is-late' : task.status === '완료' ? 'is-done' : undefined}>{late ? '지연' : task.status}</em>
          </button></li>
        })}</ol>
      </section>
    </div>
    {/* 수정 단추는 업무·회의 상세와 같은 자리·모양(오른쪽 아래 파란 단추). */}
    <footer>{info && <p className="sw-firm-record">{info.createdByName ? `${shortName(info.createdByName)} 작성 · ` : ''}{koreanDay(info.createdAt)} 등록{info.version > 1 && info.updatedByName ? ` · ${shortName(info.updatedByName)} 수정(${koreanDay(info.updatedAt)})` : ''}</p>}<button type="button" className="sw-primary sw-edit-button" onClick={edit}>{info ? '수정' : '업체 등록'}</button></footer>
  </>
}

function ClientDrawer({ close, ...detail }: Parameters<typeof ClientDetail>[0] & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} className="sw-drawer sw-firm" aria-labelledby="sw-client-title" onCancel={event => { event.preventDefault(); close() }}><ClientDetail {...detail} close={close} /></dialog>
}

// 정렬(2026-12-21 사용자 요청으로 '오래 연락 없는 순' 뺌. 30일 넘게 활동 없는 업체는 '챙겨야 할 거래처'에 따로 나온다).
type Sort = 'open' | 'recent' | 'name'
// 목록 순서: 기본은 이름 순(2026-12-21 사용자 요청), 선택 목록도 이름 순을 맨 앞에.
const sorts: Record<Sort, string> = { name: '이름 순', open: '미완료 많은 순', recent: '최근 활동 순' }

type Filter = 'linked' | 'all' | 'open' | 'late' | 'idle'
const WIDE = '(min-width: 901px)'
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const query = window.matchMedia(WIDE), update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return wide
}

/** 업체 관리(2026-12-29 다시 만듦): 왼쪽에서 업체를 찾아 고르면 오른쪽에 연락처와 업무가 나온다. 숫자 카드·챙길 거래처·그래프는 거르기 단추 세 개로 대신했다. */
export function ClientsView({ teamName, companies, search, today, loadHistory, openWork, showOnBoard, openName, setOpenName, isAdmin, onChanged }: {
  teamName?: string; companies?: CompanyRow[]; search: string; today: string; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]>
  openWork: (id: string) => void; showOnBoard: (name: string) => void; openName?: string; setOpenName: (name?: string) => void
  isAdmin: boolean; /** 이름을 바꾸면 업무 집계도 다시 읽는다. */ onChanged: () => void
}) {
  const [find, setFind] = useState('')
  const [sort, setSort] = useState<Sort>('name')
  const [filter, setFilter] = useState<Filter>('linked')
  const wide = useWide()
  const [editing, setEditing] = useState<{ info?: CompanyInfo; name?: string }>()
  const directory = useCompanies()
  const rows = companies ?? []
  // 표에는 등록된 업체 전부와, 등록되지 않은 이름(개인 업무)이 함께 나온다. 집계 그래프는 지금처럼 업무가 있는 업체만.
  const infos = new Map((directory.list ?? []).map(info => [companyKey(info.name), info]))
  const worked = new Set(rows.map(row => companyKey(row.name)))
  const all: ClientRow[] = [...rows.map(row => ({ ...row, info: infos.get(companyKey(row.name)) })),
    ...(directory.list ?? []).filter(info => !worked.has(companyKey(info.name))).map(info => ({ ...emptyRow(info.name), info }))]
  const terms = [search, find].map(term => term.trim().toLowerCase())
  const lastOf = (row: CompanyRow) => row.lastActivity ?? ''
  // 업체 이름뿐 아니라 업체 담당자·전화·주소로도 찾는다.
  const haystack = (row: ClientRow) => [row.name, row.info?.address, row.info?.phone, ...(row.info?.contacts ?? []).flatMap(item => [item.name, item.phone])].join(' ').toLowerCase()
  const finds = (row: ClientRow, term: string) => haystack(row).includes(term) || !!companyKey(term) && haystack(row).replace(/[\s-]/g, '').includes(term.replace(/[\s-]/g, ''))
  const matches: Record<Filter, (row: ClientRow) => boolean> = {
    linked: row => row.total > 0, all: () => true, open: row => row.openCount > 0, late: row => (row.overdue ?? 0) > 0,
    idle: row => row.openCount > 0 && (idleDays(row, today) ?? 0) >= IDLE_DAYS }
  const filters: [Filter, string][] = [['linked', '업무'], ['open', '미완료'], ['late', '지연'], ['idle', `${IDLE_DAYS}일 넘게 활동 없음`], ['all', '전체']]
  // 처음에는 이 공간의 업무와 연결된 업체만. 이름을 찾을 때는 등록된 업체 전부에서 찾는다(다른 팀 업체를 새로 등록하지 않게).
  const searching = filter === 'linked' && terms.some(Boolean)
  const shown = all.filter(row => (searching || matches[filter](row)) && terms.every(term => finds(row, term))).sort((left, right) =>
    sort === 'name' ? left.name.localeCompare(right.name, 'ko')
      : sort === 'recent' ? lastOf(right).localeCompare(lastOf(left))
        : right.openCount - left.openCount || (right.overdue ?? 0) - (left.overdue ?? 0) || right.total - left.total)
  // 넓은 화면은 고른 업체가 없으면 첫 업체를 보여 준다.
  const selected = all.find(row => openName && companyId(row.name) === companyId(openName)) ?? (wide ? shown[0] : undefined)
  const detail = selected && { row: selected, today, loadHistory, openWork, showOnBoard, edit: () => setEditing({ info: selected.info, name: selected.name }) }

  return <>
    <header className="sw-page-intro"><h1 className="sw-page-title">업체 관리</h1>{teamName && <span>{teamName}</span>}</header>
    {!companies ? <p className="sw-empty" role="status">불러오는 중…</p> : <div className="sw-card sw-firm-page">
      <section className="sw-firm-side" aria-label="업체 목록">
        <div className="sw-firm-tools">
          <label className="sw-list-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="업체 검색" value={find} onChange={event => setFind(event.target.value)} placeholder="업체, 담당자, 전화번호 검색" /></label>
          <button type="button" className="sw-list-icon" aria-label="업체 등록" title="업체 등록" onClick={() => setEditing({})}><Plus size={20} aria-hidden="true" /></button>
        </div>
        <div className="sw-list-periods sw-firm-filters">{filters.map(([value, name]) => {
          const count = all.filter(matches[value]).length
          return (value !== 'idle' || count > 0) && <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{name} <b>{count}</b></button>
        })}
          <PickMenu plain name="정렬" className="sw-firm-sort" current={sort} onPick={value => setSort(value as Sort)} items={(Object.keys(sorts) as Sort[]).map(value => ({ value, name: sorts[value] }))} /></div>
        {directory.error && <p className="sw-error" role="alert">업체 연락처를 불러오지 못했습니다. 새로고침해 주세요.</p>}
        {!shown.length && <p className="sw-empty">{filter === 'linked' && !searching ? '아직 업무와 연결된 업체가 없습니다. 전체를 누르면 등록된 업체가 모두 나와요.' : '조건에 맞는 업체가 없습니다.'}</p>}
        <ul className="sw-firm-list">{shown.map(row => {
          const contact = row.info?.contacts[0], phone = contact?.phone ?? row.info?.phone
          return <li key={row.name}><button type="button" aria-current={wide && row === selected ? 'true' : undefined} onClick={() => setOpenName(row.name)}>
            <strong>{row.name}</strong>
            {(row.overdue ?? 0) > 0 ? <em className="is-late">지연 {row.overdue}</em> : row.openCount > 0 && <em>미완료 {row.openCount}</em>}
            <small>{contact || phone ? [contact && [contact.name, contact.role].filter(Boolean).join(' '), phone].filter(Boolean).join(' · ') : '연락처 없음'}</small>
          </button></li>
        })}</ul>
      </section>
      {wide && <section className="sw-firm sw-firm-pane" aria-label="업체 상세">{detail ? <ClientDetail key={detail.row.name} {...detail} /> : <p className="sw-empty">업체를 골라 주세요.</p>}</section>}
    </div>}
    {!wide && detail && <ClientDrawer {...detail} close={() => setOpenName(undefined)} />}
    {editing && <CompanyForm info={editing.info} name={editing.name} canDelete={isAdmin} close={() => setEditing(undefined)}
      saved={info => void directory.reload().then(() => { onChanged(); if (!worked.has(companyKey(info.name))) setFilter('all'); setEditing(undefined); setOpenName(info.name) })}
      removed={() => void directory.reload().then(() => { setEditing(undefined); setOpenName(undefined) })} />}
  </>
}
