import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Building2, X } from 'lucide-react'
import { CategoryBadge } from './SharedBadges'
import { MemoText } from './MemoText'
import { type Category, type Task } from './smartwork-data'

// 업체 한 줄(서버가 업체마다 센 값, GET work/companies). 업무 이력은 상세를 열 때 따로 읽는다.
export type CompanyRow = { name: string; ownerName: string | null; recentMeeting: string | null; openCount: number; total: number; openCategories: Category[] }
type Client = { name: string; industry: string; owner: string; recent: string; status: '활성' | '종료'; openCategories: Category[] }

function ClientDrawer({ client, close, loadHistory }: { client: Client; close: () => void; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]> }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [history, setHistory] = useState<{ name: string; tasks?: Task[]; error?: boolean }>({ name: client.name })
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    loadHistory(client.name, controller.signal)
      .then(tasks => setHistory({ name: client.name, tasks: [...tasks].sort((left, right) => right.start.localeCompare(left.start)) }))
      .catch(() => { if (!controller.signal.aborted) setHistory({ name: client.name, error: true }) })
    return () => controller.abort()
  }, [client.name, loadHistory])
  const tasks = history.name === client.name ? history.tasks : undefined
  return <dialog ref={ref} className="sw-drawer" aria-labelledby="sw-client-title" onCancel={event => { event.preventDefault(); close() }}>
    <header><Building2 size={19} /><h2 id="sw-client-title">{client.name}</h2><button className="sw-icon-button" aria-label="업체 상세 닫기" type="button" onClick={close}><X size={20} /></button></header>
    <div className="sw-drawer-fields">
      <p>{client.industry} · 담당자 {client.owner}</p>
      <h3>업무 이력</h3>
      {history.error ? <p className="sw-empty">업무 이력을 불러오지 못했습니다.</p> : !tasks ? <p className="sw-empty">불러오는 중…</p> : null}
      <ol className="sw-timeline">{(tasks ?? []).map(task => <li key={task.id}><time>{task.start}</time><CategoryBadge category={task.category} /><MemoText text={task.notes} empty="기록 없음" /></li>)}</ol>
    </div>
  </dialog>
}

export function ClientsView({ companies, search, loadHistory }: { companies?: CompanyRow[]; search: string; loadHistory: (name: string, signal: AbortSignal) => Promise<Task[]> }) {
  const [industry, setIndustry] = useState('')
  const [find, setFind] = useState('')
  const [openClient, setOpenClient] = useState<string>()
  const clients = (companies ?? []).map((row): Client => ({ name: row.name, industry: '미분류', owner: row.ownerName ?? '—', recent: row.recentMeeting ?? '—',
    status: row.openCount > 0 ? '활성' : '종료', openCategories: row.openCategories }))
  const selected = clients.find(client => client.name === openClient)
  const shown = clients.filter(client => (!industry || client.industry === industry)
    && [search, find].every(term => client.name.toLowerCase().includes(term.trim().toLowerCase())))
  return <>
    <h1 className="sw-page-title">업체 관리</h1>
    <div className="sw-kpis sw-crm-kpis">{[['전체 등록 업체', clients.length], ['활성 거래처', clients.filter(client => client.status === '활성').length], ['종료된 거래처', clients.filter(client => client.status === '종료').length]].map(([label, count]) =>
      <section className="sw-card sw-stat" key={label}><p>{label}</p><strong>{count}<small>곳</small></strong></section>)}</div>
    <section className="sw-card sw-module">
      <div className="sw-filter">
        <label>업체 검색<input value={find} onChange={event => setFind(event.target.value)} placeholder="업체명을 입력하세요…" /></label>
        <label>산업군<select value={industry} onChange={event => setIndustry(event.target.value)}><option value="">전체</option>{[...new Set(clients.map(client => client.industry))].map(value => <option key={value}>{value}</option>)}</select></label>
      </div>
      <div className="sw-table-scroll" role="region" aria-label="업체 목록" tabIndex={0}><table className="sw-table sw-client-table">
        <thead><tr><th>업체명</th><th>담당자</th><th>최근 미팅일</th><th>진행 업무</th><th>상세</th></tr></thead>
        <tbody>{shown.map(client => <tr key={client.name}><td><strong>{client.name}</strong><small>{client.industry}</small></td><td>{client.owner}</td>
          <td>{client.recent}</td><td><div className="sw-buttons">{client.openCategories.map(category => <CategoryBadge key={category} category={category} />)}</div></td>
          <td><button type="button" className="sw-icon-button" aria-label={client.name + ' 상세'} onClick={() => setOpenClient(client.name)}><ArrowUpRight size={17} /></button></td></tr>)}</tbody>
      </table></div>
      {!companies ? <p className="sw-empty">불러오는 중…</p> : !shown.length && <p className="sw-empty">검색 조건에 맞는 업체가 없습니다.</p>}
    </section>
    {selected && <ClientDrawer client={selected} close={() => setOpenClient(undefined)} loadHistory={loadHistory} />}
  </>
}
