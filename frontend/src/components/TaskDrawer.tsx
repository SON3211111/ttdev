import { useContext, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronRight, Plus, Search, X } from 'lucide-react'
import { teamGet } from '../api/team'
import { ApiRequestError } from '../api/request'
import { CategoryBadge } from './SharedBadges'
import { MemoText } from './MemoText'
import { KindContext } from './kind-context'
import { getPreferences } from './preferences'
import { alertOptions, categoriesByKind, visibilityLabels, workCode, type Category, type Task, type WorkStatus } from './smartwork-data'

export type DrawerState = { date: string; task?: Task; source?: Task }
export type SaveTarget = keyof typeof visibilityLabels
const statuses: WorkStatus[] = ['대기', '진행 중', '완료']
const historyLabels: Record<string, string> = {
  startDate: '시작일', dueDate: '종료일', time: '시작 시각', endTime: '종료 시각', status: '상태', assigneeId: '담당자', visibility: '공개 범위',
}
const historyStatuses: Record<string, WorkStatus> = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' }
const localDateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
const localTime = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'short', timeZone: 'Asia/Seoul' })
// 새 업무의 작성 중 메모: 패널을 닫거나 새로고침해도 이 탭에서는 남깁니다(탭을 닫으면 사라짐, 같은 PC의 다른 계정과 섞이지 않게 sessionStorage).
const NEW_NOTE_DRAFT = 'ttech:new-work-note'
const AUTOSAVE_MS = 1200
type WorkChange = { id: number; actorName: string; changedAt: string; changes: Record<string, { before: string | null; after: string | null }> }

function historyValue(field: string, value: string | null) {
  if (value === null) return '미정'
  if (field === 'visibility') return visibilityLabels[value as SaveTarget] ?? value
  return field === 'status' ? historyStatuses[value] ?? value : value
}

function WorkHistory({ path }: { path: string }) {
  const [entries, setEntries] = useState<WorkChange[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    teamGet<WorkChange[]>(path, controller.signal).then(setEntries).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '변경 이력을 읽지 못했습니다.')
    })
    return () => controller.abort()
  }, [path])

  return <details>
    <summary>변경 이력</summary>
    {error && <p role="alert" className="sw-error">{error}</p>}
    {!error && !entries && <p role="status">변경 이력을 불러오는 중입니다.</p>}
    {entries?.length === 0 && <p>저장된 변경 이력이 없습니다.</p>}
    {!!entries?.length && <ul>{entries.map(entry => <li key={entry.id}>
      <p>{entry.actorName} · {localDateTime.format(new Date(entry.changedAt))}</p>
      {Object.entries(entry.changes).map(([field, value]) => <p key={field}>{historyLabels[field]} {historyValue(field, value.before)} → {historyValue(field, value.after)}</p>)}
    </li>)}</ul>}
  </details>
}

export default function TaskDrawer({ state, dismiss, save, saveNotes, reload, remove, canEdit, members, openDelivery, openQuote, historyPath, inline = false, openFull, targets, initialTarget = 'team' }: {
  state: DrawerState; dismiss: () => void; save: (task: Task, target: SaveTarget) => Promise<void>; saveNotes?: (notes: string, baseVersion: string | undefined) => Promise<string>; reload?: () => Promise<void>; targets?: { value: SaveTarget; label: string }[]; initialTarget?: SaveTarget; remove: (id: string) => Promise<void>
  canEdit: boolean; members: { id: number; name: string }[]
  openDelivery?: (task: Task) => void; openQuote: (id: number) => void; historyPath?: string
  inline?: boolean; openFull?: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { task, date, source } = state
  const kind = useContext(KindContext)
  // 팀 유형의 구분을 보여주고, 팀 유형이 바뀌기 전에 저장된 구분이면 그 구분도 함께 보여줍니다.
  const choices = [...new Set([...categoriesByKind[kind], ...(task ? [task.category] : [])])]
  const [category, setCategory] = useState<Category>(source ? 'delivery' : task?.category ?? categoriesByKind[kind][0])
  // 새 업무는 설정의 '새 업무 기본 알림'으로 시작합니다(비워 두었으면 알림 꺼짐).
  const [enabled, setEnabled] = useState(() => task ? !!task.alerts.length : getPreferences().alerts.length > 0)
  const [alerts, setAlerts] = useState(() => task?.alerts.length ? task.alerts : getPreferences().alerts.length ? getPreferences().alerts : ['3일 전'])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const choosing = !source && !!targets?.length
  const [target, setTarget] = useState<SaveTarget>(initialTarget)
  const people = !choosing || target === 'team' ? members : []
  // 메모: 작성/미리보기. 저장된 업무는 입력을 멈추면 메모만 자동 저장하고, 새 업무는 이 탭에 임시 보관합니다.
  const [draft] = useState(() => !task && !source ? sessionStorage.getItem(NEW_NOTE_DRAFT) : null)
  const [notes, setNotes] = useState(source?.notes ?? task?.notes ?? draft ?? '')
  const [preview, setPreview] = useState(!!task?.notes)
  const [noteStatus, setNoteStatus] = useState(draft ? '작성 중이던 메모를 불러왔습니다.' : '')
  const autosave = !!task && !source && canEdit && !!saveNotes
  const [conflict, setConflict] = useState(false)
  const editVersion = useRef(task?.version)
  const conflicted = useRef(false)
  const suspendNotes = useRef(false)
  const savingNotes = useRef<Promise<void> | null>(null)
  const savedNotes = useRef(task?.notes ?? '')
  const latestNotes = useRef(notes)
  const timer = useRef<number | undefined>(undefined)
  const flushNotes = useRef(async () => {})
  useEffect(() => {
    flushNotes.current = async () => {
      window.clearTimeout(timer.current)
      const value = latestNotes.current
      if (!autosave || suspendNotes.current || conflicted.current || savingNotes.current || value === savedNotes.current) return
      setNoteStatus('메모 저장 중…')
      const request = (async () => {
        try {
          editVersion.current = await saveNotes!(value, editVersion.current)
          savedNotes.current = value
          setNoteStatus(`메모 자동 저장됨 ${localTime.format(new Date())}`)
          if (latestNotes.current !== value) timer.current = window.setTimeout(() => void flushNotes.current(), AUTOSAVE_MS)
        } catch (error) {
          if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') {
            conflicted.current = true
            setConflict(true)
            setNoteStatus(error.message)
          } else setNoteStatus('메모를 자동 저장하지 못했습니다. 업무 저장 버튼으로 다시 저장해 주세요.')
        }
      })()
      savingNotes.current = request
      await request
      savingNotes.current = null
    }
  })
  // 패널을 닫거나 다른 업무로 옮길 때 아직 저장하지 않은 메모를 저장합니다.
  useEffect(() => () => { void flushNotes.current() }, [])
  function changeNotes(value: string) {
    setNotes(value)
    latestNotes.current = value
    if (!task && !source) {
      if (value) sessionStorage.setItem(NEW_NOTE_DRAFT, value)
      else sessionStorage.removeItem(NEW_NOTE_DRAFT)
      setNoteStatus('')
      return
    }
    if (!autosave) return
    window.clearTimeout(timer.current)
    setNoteStatus('')
    timer.current = window.setTimeout(() => void flushNotes.current(), AUTOSAVE_MS)
  }
  // 넓은 화면(1280px 이상)에서는 와이어프레임처럼 캘린더 옆에 고정 패널로 열고, 좁은 화면에서는 화면을 덮는 패널로 엽니다.
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (window.matchMedia('(min-width: 1280px)').matches) {
      dialog.show()
      dialog.querySelector<HTMLElement>('header button, input, select, textarea')?.focus()
    } else dialog.showModal()
    return () => dialog.close()
  }, [])

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    try { await action() }
    catch (error) {
      if (error instanceof ApiRequestError && error.code === 'EDIT_CONFLICT') {
        conflicted.current = true
        setConflict(true)
      }
      setError(error instanceof Error ? error.message : '변경 사항을 저장하지 못했습니다.')
    }
    finally { setPending(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit || pending || conflicted.current) return
    const data = new FormData(event.currentTarget)
    const company = source?.company ?? String(data.get('company')).trim()
    const start = String(data.get('start'))
    const end = String(data.get('end'))
    const title = String(data.get('title') ?? '').trim()
    if ((!company && !title) || !start || !end || start > end) {
      setError('업체명이나 업무 제목을 입력하고 종료일을 시작일 이후로 지정해 주세요.')
      return
    }
    const status = String(data.get('status') ?? '대기') as WorkStatus
    window.clearTimeout(timer.current)
    suspendNotes.current = true
    void run(async () => {
      try {
        await savingNotes.current
        if (conflicted.current) return
        await save({
          ...task, id: task?.id ?? '', version: editVersion.current, category, company, start, end,
          alerts: enabled ? [...new Set(alerts)] : [], repeat: enabled ? String(data.get('repeat')) : '없음',
          notes: source?.notes ?? notes.trim(), status, time: String(data.get('time') ?? ''),
          endTime: String(data.get('endTime') ?? ''),
          title, assigneeId: Number(data.get('assignee')) || task?.assigneeId,
        }, choosing ? target : initialTarget)
        savedNotes.current = latestNotes.current
        if (!task && !source) sessionStorage.removeItem(NEW_NOTE_DRAFT)
      } finally {
        suspendNotes.current = false
      }
    })
  }

  // 화면 배치: 맨 위 요약(제목·상태·구분·번호·기간) → 본문(기본 정보·일정·메모) + 곁칸(진행·알림·공개 범위·기록).
  // 넓은 전체 상세에서는 본문과 곁칸을 두 칸으로, 패널에서는 차례로 쌓습니다(Smartwork.css의 .sw-detail-*).
  const days = task ? Math.round((Date.parse(task.end) - Date.parse(task.start)) / 86_400_000) + 1 : 0
  const period = task ? (task.start === task.end ? task.start : `${task.start} ~ ${task.end}`) + (task.time ? ` · ${task.time}${task.endTime ? `~${task.endTime}` : ''}` : '') : ''
  const statusClass = { '대기': 'waiting', '진행 중': 'progress', '완료': 'done' } as const
  const content = <>
    <header>{inline ? <button className="sw-icon-button" type="button" aria-label="뒤로" title="뒤로" disabled={pending} onClick={dismiss}><ArrowLeft size={20} /></button> : <ChevronRight size={19} />}<h2 id="sw-drawer-title">{source ? '납품 등록' : task ? canEdit ? '업무 상세 · 수정' : '업무 상세' : '새 업무 등록'}</h2>
      {openFull && <button className="sw-secondary" type="button" onClick={openFull}>전체 상세</button>}
      {!inline && <button className="sw-icon-button" type="button" aria-label="업무 패널 닫기" disabled={pending} onClick={dismiss}><X size={20} /></button>}
    </header>
    <form onSubmit={submit}>
      <fieldset className="sw-drawer-fields" disabled={!canEdit || pending}>
        {error && <p role="alert" className="sw-error">{error}</p>}
        {conflict && reload && <button type="button" className="sw-secondary" onClick={() => {
          if (window.confirm('저장하지 않은 변경이 사라집니다. 최신 내용을 불러올까요?')) void run(reload)
        }}>최신 내용 불러오기</button>}
        {task && <div className="sw-detail-summary">
          <p className="sw-detail-chips"><span className={`sw-status-pill sw-status-${statusClass[task.status]}`}>{task.status}</span>
            <CategoryBadge category={task.category} /><span className="sw-detail-code">{workCode(task.id)}</span></p>
          <p className="sw-detail-title">{task.title || task.company || '제목 없음'}</p>
          <p className="sw-detail-period">{period} · 총 {days}일간</p>
          {!canEdit && <p className="sw-hint">조회 전용이라 수정할 수 없습니다.</p>}
        </div>}
        <div className="sw-detail-main">
          <section className="sw-detail-section" aria-labelledby="sw-sec-basic"><h3 id="sw-sec-basic">기본 정보</h3>
            <fieldset><legend>업무구분</legend><div className="sw-categories">{choices.map(value =>
              <button type="button" key={value} disabled={!!source} aria-pressed={value === category} onClick={() => setCategory(value)}><CategoryBadge category={value} /></button>)}</div></fieldset>
            <label>{kind === 'SALES' ? '업체명' : '관련 업체'}<span className="sw-input-icon"><Search size={16} /><input name="company" placeholder="업체명을 입력하세요…" defaultValue={source?.company ?? task?.company} maxLength={160} readOnly={!!source} /></span></label>
            {/* ERP 업체정보: 사내 ERP API가 준비되면 연결합니다. 그 전에는 누를 수 없게 표시만 합니다. */}
            {task?.company && <p className="sw-erp"><button type="button" className="sw-secondary" disabled aria-describedby="sw-erp-note">ERP 업체정보</button>
              <span id="sw-erp-note" className="sw-hint">연동 준비 중</span></p>}
            <label>업무 제목<input name="title" defaultValue={source ? (source.title || source.company) + ' 납품' : task?.title} maxLength={100} /></label>
          </section>
          <section className="sw-detail-section" aria-labelledby="sw-sec-schedule"><h3 id="sw-sec-schedule">일정</h3>
            <div className="sw-date-inputs">
              <label>시작일<input name="start" type="date" required defaultValue={task?.start ?? date} /></label>
              <label>종료일<input name="end" type="date" required defaultValue={task?.end ?? date} /></label>
              <label>시작 시각<input name="time" type="time" defaultValue={task?.time} /></label>
              <label>종료 시각<input name="endTime" type="time" defaultValue={task?.endTime} /></label>
            </div>
          </section>
          <section className="sw-detail-section sw-memo-field" aria-labelledby="sw-sec-memo">
            <div className="sw-detail-section-head"><h3 id="sw-sec-memo">업무 내용 / 비고</h3>
              {canEdit && !source && <div className="sw-mode" role="group" aria-label="메모 보기 방식">
                <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>작성</button>
                <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>미리보기</button>
              </div>}
            </div>
            {canEdit && !source && !preview
              ? <textarea aria-label="업무 내용 / 비고" rows={inline ? 10 : 6} maxLength={2000} value={notes} onChange={event => changeNotes(event.target.value)} onBlur={() => void flushNotes.current()}
                placeholder="업무 내용과 참고 사항을 입력하세요…" />
              : <MemoText text={notes} />}
            {canEdit && !source && !preview && <div className="sw-print-only"><MemoText text={notes} /></div>}
            <p className="sw-hint" role="status">{noteStatus || (canEdit && !source ? '서식: # 제목 · - 목록 · - [ ] 할 일 · **굵게** · [링크](주소)' : '')}</p>
          </section>
        </div>
        <div className="sw-detail-side">
          {(task || people.length > 0) && <section className="sw-detail-section" aria-labelledby="sw-sec-progress"><h3 id="sw-sec-progress">진행</h3>
            {task && <label>상태<select name="status" defaultValue={task.status}>{statuses.map(status => <option key={status}>{status}</option>)}</select></label>}
            {people.length > 0 && <label>담당자<select name="assignee" defaultValue={task?.assigneeId ?? ''}>
              {task?.assigneeId && !people.some(member => member.id === task.assigneeId) && <option value={task.assigneeId}>{task.assigneeName} (기존 담당자)</option>}
              {!task && <option value="">내 업무로 등록</option>}{people.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select></label>}
            {!!task?.assigneeName && people.length === 0 && <p className="sw-detail-fact"><span>담당자</span>{task.assigneeName}</p>}
          </section>}
          <section className="sw-detail-section" aria-labelledby="sw-sec-alert"><h3 id="sw-sec-alert">알림</h3>
            <label className="sw-switch"><input type="checkbox" role="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} />알림 사용</label>
            {enabled && <>
              {alerts.map((alert, index) => <div className="sw-alert-setting" key={index}>
                <select aria-label={`알림 시점 ${index + 1}`} value={alert} onChange={event => setAlerts(values => values.map((value, i) => index === i ? event.target.value : value))}>
                  {alertOptions.map(value => <option key={value}>{value}</option>)}
                </select>
                {alerts.length > 1 && <button type="button" className="sw-icon-button" aria-label={`알림 ${index + 1} 삭제`} onClick={() => setAlerts(values => values.filter((_, i) => index !== i))}><X size={16} /></button>}
              </div>)}
              {alerts.length < alertOptions.length && <button className="sw-secondary sw-add-alert" type="button" onClick={() => setAlerts(values => [...values, alertOptions.find(value => !values.includes(value)) ?? '당일'])}><Plus size={15} />알림 추가</button>}
            </>}
            {enabled && <label>반복 알림<select name="repeat" defaultValue={task?.repeat ?? '없음'}><option>없음</option><option>매일</option><option>매주</option></select></label>}
          </section>
          {(choosing || task) && <section className="sw-detail-section" aria-labelledby="sw-sec-scope"><h3 id="sw-sec-scope">공개 범위</h3>
            {choosing ? <><div className="sw-mode sw-save-target" role="group" aria-label="공개 범위">{targets!.map(item =>
              <button type="button" key={item.value} aria-pressed={target === item.value} onClick={() => setTarget(item.value)}>{item.label}</button>)}</div>
              <p className="sw-hint">{target === 'team' ? '소속 팀원이 팀 캘린더에서 볼 수 있습니다.' : target === 'company' ? '모든 회사원이 팀 캘린더에서 볼 수 있습니다.' : '본인만 개인 캘린더에서 볼 수 있습니다.'}</p></>
              : <p className="sw-detail-fact"><span>현재</span>{visibilityLabels[initialTarget]}</p>}
          </section>}
          {task && <section className="sw-detail-section" aria-labelledby="sw-sec-record"><h3 id="sw-sec-record">기록</h3>
            <p className="sw-detail-fact"><span>업무 번호</span>{workCode(task.id)}</p>
            <p className="sw-detail-fact"><span>등록자</span>{task.createdByName || '미정'}</p>
            {task.createdAt && <p className="sw-detail-fact"><span>등록일</span><time dateTime={task.createdAt}>{localDateTime.format(new Date(task.createdAt))}</time></p>}
            {historyPath && <WorkHistory key={historyPath} path={historyPath} />}
          </section>}
        </div>
      </fieldset>
      <footer>{task && canEdit && <button className="sw-danger" type="button" disabled={pending} onClick={() => { if (window.confirm('이 업무를 삭제할까요?')) void run(() => remove(task.id)) }}>삭제</button>}
        <span className="sw-footer-gap" />
        {inline && <>
          <button className="sw-secondary" type="button" disabled={pending} onClick={() => void run(async () => {
            await navigator.clipboard.writeText(location.href)
            setCopied(true)
          })}>{copied ? '링크 복사됨' : '링크 복사'}</button>
          <button className="sw-secondary" type="button" onClick={() => window.print()}>인쇄</button>
        </>}
        {task?.sourceQuoteId && <button className="sw-secondary" type="button" disabled={pending} onClick={() => openQuote(task.sourceQuoteId!)}>원본 견적</button>}
        {task && canEdit && openDelivery && task.category === 'estimate' && task.status === '완료' && <button className="sw-secondary" type="button" disabled={pending} onClick={() => openDelivery(task)}>납품 등록</button>}
        <button className="sw-secondary" type="button" disabled={pending} onClick={dismiss}>{inline ? '돌아가기' : '닫기'}</button>
        {canEdit && <button className="sw-primary" type="submit" disabled={pending || conflict}>업무 저장</button>}</footer>
    </form>
  </>
  if (inline) return <section className="sw-drawer sw-inline-detail" aria-labelledby="sw-drawer-title" onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && canEdit) {
      event.preventDefault()
      event.currentTarget.querySelector('form')?.requestSubmit()
    }
  }}>{content}</section>
  return <dialog ref={ref} className="sw-drawer" aria-labelledby="sw-drawer-title" onCancel={event => { event.preventDefault(); if (!pending) dismiss() }}
    onKeyDown={event => { if (event.key === 'Escape' && !ref.current?.matches(':modal') && !pending) dismiss() }}>
    {content}
  </dialog>
}
