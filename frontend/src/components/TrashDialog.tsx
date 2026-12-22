// 업무 휴지통(2026-12-22): 내가 주담당자인 지운 업무. 되살리거나 바로 영구 삭제한다. 지운 지 30일이 지나면 서버가 완전히 지운다.
// 위치(사용자 결정): 위쪽 이름을 누르면 나오는 프로필 메뉴의 '휴지통'(지운 업무가 있으면 건수) → 팝업. 업무를 지우면 아래에 '되돌리기' 띠가 잠깐 뜬다.
// 휴지통에 있는 동안 멤버·변경 이력·첨부·메모·회의록 연결은 그대로 남아, 되살리면 모두 돌아온다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RotateCcw, Trash2, X } from 'lucide-react'
import { teamGet, teamWrite } from '../api/team'
import type { WorkDetailLocation } from './smartwork-data'
import { showTrashNotice, trashChanged, trashState, updateTrash, useTrashState } from './trash-store'

type TrashItem = { id: number; title: string; company: string | null; status: 'WAITING' | 'IN_PROGRESS' | 'DONE'; startDate: string; dueDate: string
  space: 'team' | 'personal' | 'company'; teamName: string | null; deletedAt: string; deletedByName: string | null; purgeAt: string; fileCount: number }

const statusText = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' }
const spaceText = { team: '팀', personal: '개인', company: '전사 공개' }
const day = (value: string) => new Date(value).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })
const daysLeft = (value: string) => Math.max(0, Math.ceil((Date.parse(value) - Date.now()) / 86_400_000))
const routeOf = (item: TrashItem): WorkDetailLocation => item.space === 'personal' ? `personal-work/${item.id}` : item.space === 'company' ? `company-work/${item.id}` : `work/${item.id}`

// 프로필 메뉴의 휴지통 항목과 팝업. 헤더와 함께 늘 있으므로 되돌리기 띠의 '휴지통 보기'도 이 팝업을 연다.
export default function TrashButton({ openDetail }: { openDetail: (view: WorkDetailLocation) => void }) {
  const { version, openRequest } = useTrashState()
  const [clicked, setClicked] = useState(false)
  const [count, setCount] = useState<{ version: number; open: boolean; n: number }>()
  const open = clicked || openRequest
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (open && !ref.current?.open) ref.current?.showModal() }, [open])
  // 뒤로 가기 등으로 화면을 옮기면 팝업을 닫는다(열린 채 다음 화면을 가리지 않게).
  useEffect(() => {
    if (!open) return
    const leave = () => ref.current?.close()
    window.addEventListener('hashchange', leave)
    window.addEventListener('popstate', leave)
    return () => { window.removeEventListener('hashchange', leave); window.removeEventListener('popstate', leave) }
  }, [open])
  // 건수는 휴지통이 바뀔 때와 팝업을 닫을 때 다시 센다(지운 업무가 있으면 버튼에 건수).
  useEffect(() => {
    const controller = new AbortController()
    teamGet<TrashItem[]>('trash', controller.signal).then(rows => setCount({ version, open, n: rows.length })).catch(() => {})
    return () => controller.abort()
  }, [version, open])
  const n = count?.n ?? 0
  const close = () => { setClicked(false); if (trashState().openRequest) updateTrash({ openRequest: false }) }
  return <>
    <button className="sw-menu-trash" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setClicked(true)}
      aria-label={n ? `휴지통, 지운 업무 ${n}건` : '휴지통'}>
      <Trash2 size={16} aria-hidden="true" />휴지통{n > 0 && <b>{n}</b>}</button>
    {/* 팝업은 body에 그린다: 메뉴 안에 두면 메뉴가 닫힐 때 함께 숨고 메뉴 버튼 스타일을 물려받는다. */}
    {open && createPortal(<dialog ref={ref} className="sw-trash-dialog" aria-labelledby="sw-trash-title" onClose={close}
      onClick={event => { if (event.target === event.currentTarget) ref.current?.close() }}>
      <TrashPanel close={() => ref.current?.close()} openDetail={route => { ref.current?.close(); openDetail(route) }} />
    </dialog>, document.body)}
  </>
}

// 업무를 지운 직후 화면 아래에 8초 동안 뜨는 띠: [되돌리기] [휴지통 보기].
export function TrashUndoBar() {
  const { last, notice } = useTrashState()
  const [busy, setBusy] = useState(false)
  if (!last && !notice) return null
  async function undo() {
    if (!last) return
    setBusy(true)
    try {
      await teamWrite(`trash/${last.id}/restore`, 'POST')
      trashChanged()
      showTrashNotice(`‘${last.title}’을(를) 되돌렸어요.`)
    } catch (reason) {
      showTrashNotice(reason instanceof Error ? reason.message : '되돌리지 못했습니다. 휴지통에서 다시 시도해 주세요.')
    } finally {
      setBusy(false)
    }
  }
  return <div className="sw-undo-bar" role="status">
    {!last ? <span>{notice}</span> : <>
      <span><Trash2 size={15} aria-hidden="true" /><em>‘{last.title}’을(를) </em>휴지통으로 옮겼어요.</span>
      <button type="button" className="is-main" disabled={busy} onClick={() => void undo()}><RotateCcw size={14} aria-hidden="true" />되돌리기</button>
      <button type="button" disabled={busy} onClick={() => updateTrash({ last: null, openRequest: true })}>휴지통 보기</button>
      <button type="button" className="sw-undo-close" aria-label="닫기" onClick={() => updateTrash({ last: null })}><X size={15} /></button>
    </>}
  </div>
}

function TrashPanel({ openDetail, close }: { openDetail: (view: WorkDetailLocation) => void; close: () => void }) {
  const [items, setItems] = useState<TrashItem[]>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<number>()
  const [done, setDone] = useState<{ item: TrashItem; kind: Kind }>()
  const [asking, setAsking] = useState<{ item: TrashItem; kind: Kind }>()
  const load = useCallback((signal?: AbortSignal) => {
    teamGet<TrashItem[]>('trash', signal).then(rows => { setItems(rows); setError('') })
      .catch(reason => { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : '휴지통을 불러오지 못했습니다.') })
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  // 되살리기·영구 삭제 모두 확인 팝업(ConfirmTrash)에서 한 번 더 누른 뒤 실행한다(2026-12-22 사용자 요청: 브라우저 확인창 대신 팝업).
  async function act(item: TrashItem, kind: Kind) {
    setAsking(undefined)
    setPending(item.id)
    setError('')
    try {
      if (kind === 'restore') await teamWrite(`trash/${item.id}/restore`, 'POST')
      else await teamWrite(`trash/${item.id}`, 'DELETE')
      setItems(rows => rows?.filter(row => row.id !== item.id))
      setDone({ item, kind })
      trashChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '처리하지 못했습니다.')
      load()
    } finally {
      setPending(undefined)
    }
  }

  return <>
    <header className="sw-trash-head"><div><h2 id="sw-trash-title">휴지통</h2><p>30일이 지나면 완전히 지워져요.</p></div>
      <button className="sw-icon-button" type="button" aria-label="닫기" onClick={close}><X size={18} /></button></header>
    <section className="sw-trash">
      {done && <p className={'sw-trash-done' + (done.kind === 'purge' ? ' is-purged' : '')} role="status">‘{done.item.title}’을(를) {done.kind === 'restore' ? '되살렸어요.' : '영구 삭제했어요.'}
        {done.kind === 'restore' && <button type="button" onClick={() => openDetail(routeOf(done.item))}>업무 열기</button>}</p>}
      {error && <p className="sw-error" role="alert">{error}</p>}
      {!items ? <p className="sw-trash-empty" role="status">휴지통을 불러오는 중…</p>
        : !items.length ? <p className="sw-trash-empty" role="status"><Trash2 size={22} aria-hidden="true" />휴지통이 비어 있어요.</p>
        : <ul className="sw-trash-list">{items.map(item => {
          const left = daysLeft(item.purgeAt)
          return <li key={item.id}>
            <div className="sw-trash-main">
              <strong>{item.title}</strong>
              <small>
                <span className={'sw-trash-space is-' + item.space}>{spaceText[item.space]}{item.space === 'team' && item.teamName ? ` · ${item.teamName}` : ''}</span>
                {item.company && <span>{item.company}</span>}
                <span>{statusText[item.status]}</span>
                <span>마감 {item.dueDate}</span>
                {item.fileCount > 0 && <span>첨부 {item.fileCount}</span>}
              </small>
            </div>
            <div className="sw-trash-when">
              <span>{day(item.deletedAt)} 삭제{item.deletedByName ? ` · ${item.deletedByName}` : ''}</span>
              <b className={left <= 3 ? 'is-soon' : undefined}>{left ? `${left}일 뒤 자동 삭제` : '곧 자동 삭제'}</b>
            </div>
            <div className="sw-trash-actions">
              <button className="sw-trash-restore" type="button" disabled={pending !== undefined} onClick={() => setAsking({ item, kind: 'restore' })}
                aria-label={`${item.title} 되살리기`} title="되살리기"><RotateCcw size={16} aria-hidden="true" /></button>
              <button className="sw-trash-purge" type="button" disabled={pending !== undefined} onClick={() => setAsking({ item, kind: 'purge' })}
                aria-label={`${item.title} 영구 삭제`} title="영구 삭제"><Trash2 size={16} aria-hidden="true" /></button>
            </div>
          </li>
        })}</ul>}
    </section>
    {asking && <ConfirmTrash {...asking} cancel={() => setAsking(undefined)} confirm={() => void act(asking.item, asking.kind)} />}
  </>
}

type Kind = 'restore' | 'purge'

// 휴지통 팝업 위에 뜨는 작은 확인 팝업(아이콘·취소 버튼 없이 가운데 정렬, 2026-12-22 사용자 요청). Esc·바깥 누르기로 이 팝업만 닫는다.
function ConfirmTrash({ item, kind, cancel, confirm }: { item: TrashItem; kind: Kind; cancel: () => void; confirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const purge = kind === 'purge'
  return <dialog ref={ref} className="sw-trash-confirm" aria-labelledby="sw-trash-confirm-title"
    onCancel={event => { event.preventDefault(); cancel() }} onClick={event => { if (event.target === event.currentTarget) cancel() }}>
    <div className="sw-trash-confirm-body">
      <div>
        <h3 id="sw-trash-confirm-title">{purge ? '영구 삭제할까요?' : '되살릴까요?'}</h3>
        <p className="sw-trash-confirm-name">{item.title}</p>
        <p>{purge ? '멤버·변경 이력·첨부까지 모두 지워지고 다시 되살릴 수 없어요.' : `원래 있던 ${spaceText[item.space]} 업무로 돌아가요. 멤버·변경 이력·첨부도 그대로 돌아와요.`}</p>
      </div>
    </div>
    <div className="sw-trash-confirm-actions">
      <button type="button" className={purge ? 'sw-trash-confirm-danger' : 'sw-primary'} autoFocus onClick={confirm}>{purge ? '영구 삭제' : '되살리기'}</button>
    </div>
  </dialog>
}
