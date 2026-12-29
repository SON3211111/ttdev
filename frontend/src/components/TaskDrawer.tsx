import { askConfirm } from './ask-confirm'
import { useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Bell, CalendarDays, Check, ChevronDown, Clock, Eye, FileText, Link2, Maximize2, Plus, Printer, Search, Trash2, UserRound, Users, X } from 'lucide-react'
import { teamGet } from '../api/team'
import { useBackClose } from './use-back-close'
import ConfirmPopup from './ConfirmPopup'
import { ApiRequestError } from '../api/request'
import { CategoryBadge } from './SharedBadges'
import { MemoText } from './MemoText'
import { KindContext } from './kind-context'
import DateField from './DateField'
import PickMenu from './PickMenu'
import TimeField from './TimeField'
import WorkCompany from './WorkCompany'
import CompanyField from './CompanyField'
import CollaboratorPicker, { CollaboratorChips } from './CollaboratorPicker'
import { categoryGroups, categoryLabel, categoryStyle, defaultCategory, type Category } from './work-categories'
import { alertOptions, visibilityLabels, workCode, type Person, type Task, type WorkStatus } from './smartwork-data'

export type DrawerState = { date: string; task?: Task; source?: Task }
const shortName = (name: string) => name.replace(/\s*\(.*\)$/, '')
export type SaveTarget = keyof typeof visibilityLabels
const statuses: WorkStatus[] = ['대기', '진행 중', '완료']
const historyLabels: Record<string, string> = {
  startDate: '시작일', dueDate: '종료일', time: '시작 시각', endTime: '종료 시각', status: '상태', assigneeId: '담당자', visibility: '공개 범위', collaborators: '멤버', trash: '위치',
  title: '제목', company: '업체', categories: '업무 구분', notes: '메모',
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
  if (field === 'categories') return value.split(',').map(categoryLabel).join(', ')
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

export default function TaskDrawer({ state, dismiss, save, saveNotes, reload, remove, canEdit, canManage = canEdit, currentUserId, members, currentUserName, openDelivery, openQuote, historyPath, inline = false, openFull, targets, initialTarget = 'team', startEditing = false, headerTools }: {
  state: DrawerState; dismiss: () => void; save: (task: Task, target: SaveTarget) => Promise<void>; saveNotes?: (notes: string, baseVersion: string | undefined) => Promise<string>; /** reading: 다시 읽은 뒤 수정 칸을 열지 않고 읽기 화면에 머문다 */ reload?: (reading?: boolean) => Promise<void>; targets?: { value: SaveTarget; label: string }[]; initialTarget?: SaveTarget; remove: (id: string) => Promise<void>
  canEdit: boolean; canManage?: boolean; currentUserId?: number; members: { id: number; name: string }[]; currentUserName?: string
  openDelivery?: (task: Task) => void; openQuote: (id: number) => void; historyPath?: string
  inline?: boolean; openFull?: () => void; startEditing?: boolean; headerTools?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { task, date, source } = state
  const kind = useContext(KindContext)
  // 팀 유형의 구분을 보여주고, 팀 유형이 바뀌기 전에 저장된 구분이면 그 구분도 함께 보여줍니다.
  // 구분 여러 개(2026-12-17): 누른 순서대로 쌓고 첫 번째가 대표(캘린더 색). 마지막 하나는 끌 수 없다. 새 업무는 팀 유형에 흔한 구분 하나로 시작.
  const initialPicked = (): Category[] => source ? ['DELIVERY'] : task?.categories?.length ? task.categories : task ? [task.category] : [defaultCategory(kind)]
  const [picked, setPicked] = useState<Category[]>(initialPicked)
  // 구분 고르기는 평소엔 고른 구분 한 줄만, '변경'을 눌러야 전체 목록이 펼쳐진다(2026-12-17).
  const [catOpen, setCatOpen] = useState(false)
  // 저장된 업무는 먼저 읽기 화면으로 열고 '수정'을 눌러야 입력 칸이 열린다(2026-12-17). 새 업무·납품 등록은 바로 입력.
  const [editing, setEditing] = useState(!task || startEditing)
  const editable = canEdit && editing
  const reading = !!task && !editable
  const FieldsTag = reading ? 'div' : 'fieldset'
  const togglePick = (value: Category) => setPicked(list => list.includes(value) ? (list.length > 1 ? list.filter(item => item !== value) : list) : [...list, value])
  // 새 업무는 늘 알림 켜짐 · '3일 전'으로 시작합니다(설정의 기본 알림은 2026-12-18에 없앴습니다).
  const [enabled, setEnabled] = useState(() => task ? !!task.alerts.length : true)
  const [alerts, setAlerts] = useState(() => task?.alerts.length ? task.alerts : ['3일 전'])
  const [repeat, setRepeat] = useState(task?.repeat || '없음')
  // 정리(2026-12-17): 시각은 '시간 지정'을 켤 때만, 알림은 한 줄 요약을 눌러야 세부 설정이 펼쳐진다.
  const [timed, setTimed] = useState(() => !!(task?.time || task?.endTime))
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useBackClose(!inline, () => { if (!pending) dismiss() })
  // 삭제 확인 팝업(2026-12-22: 브라우저 확인창 대신 ConfirmPopup)
  const [askDelete, setAskDelete] = useState(false)
  const [copied, setCopied] = useState(false)
  const choosing = !source && !!targets?.length
  const [target, setTarget] = useState<SaveTarget>(initialTarget)
  const people = !choosing || target === 'team' ? members : []
  // 협업자(2026-12-21): 개인 공간 업무에는 두지 않는다. 고르기는 주담당자(또는 새 업무 작성자)만, 협업자는 목록만 본다.
  const [collaborators, setCollaborators] = useState<Person[]>(() => task?.collaborators ?? [])
  // 담당자는 고르기 전까지 지금 업무의 값을 따른다.
  const [pickedAssignee, setPickedAssignee] = useState<string>()
  const assignee = pickedAssignee ?? String(task?.assigneeId ?? '')
  const [pickedDates, setPickedDates] = useState<{ start: string; end: string }>()
  const { start: startDate, end: endDate } = pickedDates ?? { start: task?.start ?? date, end: task?.end ?? date }
  const [pickedTimes, setPickedTimes] = useState<{ time: string; endTime: string }>()
  const { time: startTime, endTime } = pickedTimes ?? { time: task?.time ?? '', endTime: task?.endTime ?? '' }
  const sameDay = startDate === endDate
  const spaceTarget = choosing ? target : initialTarget
  // 저장된 업무는 입력을 멈추면 메모만 자동 저장하고, 새 업무는 이 탭에 임시 보관합니다.
  const [draft] = useState(() => !task && !source ? sessionStorage.getItem(NEW_NOTE_DRAFT) : null)
  const [notes, setNotes] = useState(source?.notes ?? task?.notes ?? draft ?? '')
  const editMemo = editable && !source
  const [noteStatus, setNoteStatus] = useState(draft ? '작성 중이던 메모를 불러왔습니다.' : '')
  const autosave = !!task && !source && editable && !!saveNotes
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
    const wideScreen = window.matchMedia('(min-width: 1280px)')
    const update = () => {
      const modal = !wideScreen.matches
      if (dialog.open && dialog.matches(':modal') === modal) return
      const focused = document.activeElement
      const scrollTop = dialog.scrollTop
      if (dialog.open) dialog.close()
      if (modal) dialog.showModal()
      else dialog.show()
      if (focused instanceof HTMLElement && dialog.contains(focused)) focused.focus({ preventScroll: true })
      else if (!modal) dialog.querySelector<HTMLElement>('header button, input, select, textarea')?.focus()
      dialog.scrollTop = scrollTop
    }
    update()
    wideScreen.addEventListener('change', update)
    return () => {
      wideScreen.removeEventListener('change', update)
      dialog.close()
    }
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
    if (!editable || pending || conflicted.current) return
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
          ...task, id: task?.id ?? '', version: editVersion.current, category: picked[0], categories: picked, company, start, end,
          alerts: enabled ? [...new Set(alerts)] : [], repeat: enabled ? repeat : '없음',
          notes: source?.notes ?? notes.trim(), status, time: timed ? String(data.get('time') ?? '') : '',
          endTime: timed ? String(data.get('endTime') ?? '') : '',
          title, assigneeId: Number(data.get('assignee')) || task?.assigneeId,
          collaborators: spaceTarget === 'personal' ? [] : collaborators,
        }, choosing ? target : initialTarget)
        savedNotes.current = latestNotes.current
        if (!task && !source) sessionStorage.removeItem(NEW_NOTE_DRAFT)
      } finally {
        suspendNotes.current = false
      }
    })
  }

  // 기본 정보, 일정, 담당자와 공개 범위, 메모 순으로 작성한다. 알림과 기록은 전체 상세의 곁칸에 둔다.
  // 넓은 전체 상세에서는 본문과 곁칸을 두 칸으로, 패널에서는 차례로 쌓습니다(Smartwork.css의 .sw-detail-*).
  const days = task ? Math.round((Date.parse(task.end) - Date.parse(task.start)) / 86_400_000) + 1 : 0
  // 머리·요약(2026-12-17): 날짜는 '12월 1일(화)'처럼, 올해가 아니면 연도도. 마감까지 남은 날은 D-n/오늘/D+n.
  const thisYear = new Date().getFullYear()
  const niceDate = (value: string) => { const day = new Date(value + 'T00:00:00'); return (day.getFullYear() !== thisYear ? day.getFullYear() + '년 ' : '') + `${day.getMonth() + 1}월 ${day.getDate()}일(${'일월화수목금토'[day.getDay()]})` }
  const period = task ? (task.start === task.end ? niceDate(task.start) : `${niceDate(task.start)} – ${niceDate(task.end)}`) : ''
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const left = task ? Math.round((Date.parse(task.end + 'T00:00:00') - today.getTime()) / 86_400_000) : 0
  const dday = !task ? undefined : task.status === '완료' ? { text: '완료한 업무', tone: 'done' } : left === 0 ? { text: '오늘 마감', tone: 'today' } : left > 0 ? { text: `${left}일 남음`, tone: left <= 3 ? 'soon' : 'later' } : { text: `${-left}일 지남`, tone: 'late' }
  const ownerName = task ? task.assigneeName : currentUserName
  const [ownerShort, ownerTeam] = [ownerName?.replace(/\s*\(.*\)$/, '') ?? '', ownerName?.match(/\(([^)]*)\)$/)?.[1] ?? '']
  const alertText = enabled ? [...new Set(alerts)].join(', ') + (repeat !== '없음' ? ` · ${repeat} 반복` : '') : '끔'
  // 수정 취소: 입력 칸은 읽기 화면으로 바뀌며 사라지므로, 칸 밖에 둔 상태만 처음 값으로 되돌린다(메모는 자동 저장된 그대로).
  function cancelEdit() {
    setPicked(initialPicked()); setCatOpen(false)
    setTimed(!!(task?.time || task?.endTime)); setEnabled(!!task?.alerts.length)
    setAlerts(task?.alerts.length ? task.alerts : ['3일 전']); setRepeat(task?.repeat || '없음')
    setPickedAssignee(undefined); setPickedDates(undefined); setPickedTimes(undefined); setCollaborators(task?.collaborators ?? [])
    setAlertsOpen(false); setError(''); setEditing(false)
  }
  // 기록은 한 줄로(업무 번호는 요약 첫 줄에 있다): '김지우 등록 · 2026. 12. 7. 오전 9:34', 그 아래 변경 이력.
  const record = task && <section className="sw-detail-section sw-record" aria-labelledby="sw-sec-record"><h3 id="sw-sec-record">기록</h3>
    <p className="sw-record-line"><b>{(task.createdByName || '미정').replace(/\s*\(.*\)$/, '')}</b> 등록{task.createdAt && <> · <time dateTime={task.createdAt}>{localDateTime.format(new Date(task.createdAt))}</time></>}</p>
    {/* 변경 이력은 전체 상세에서만(2026-12-17): 업무 창에서는 메모가 길면 아래로 밀려 잘렸다. */}
    {inline && historyPath && <WorkHistory key={historyPath} path={historyPath} />}
  </section>
  const content = <>
    <header>
      {task && !editable && ownerShort ? <div className="sw-head-owner"><span className="sw-head-avatar" aria-hidden="true">{ownerShort.slice(0, 1)}</span>
        <span><h2 id="sw-drawer-title">{ownerShort}</h2><small>{ownerTeam ? ownerTeam + ' · ' : ''}담당</small></span></div>
        : <h2 id="sw-drawer-title">{source ? '납품 등록' : task ? (editable ? '업무 수정' : '업무 상세') : '새 업무 등록'}</h2>}
      {/* 창 조작은 오른쪽 위 한 묶음: 크게 보기(전체 상세)와 닫기(2026-12-17). */}
      {(openFull || !inline || task) && <div className="sw-head-actions">
        {inline && task && headerTools}
        {/* 전체 상세 화면: 링크 복사·인쇄는 머리 오른쪽 아이콘으로(2026-12-17). 돌아가기는 카드 밖 페이지 제목 왼쪽(BackButton)이 한다. */}
        {inline && task && !editable && <>
          <button className="sw-head-icon" type="button" aria-label={copied ? '링크 복사됨' : '링크 복사'} title={copied ? '링크를 복사했어요' : '링크 복사'} disabled={pending} onClick={() => void run(async () => {
            await navigator.clipboard.writeText(location.href)
            setCopied(true)
            window.setTimeout(() => setCopied(false), 2000)
          })}>{copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={17} aria-hidden="true" />}</button>
          <button className="sw-head-icon" type="button" aria-label="인쇄" title="인쇄" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /></button>
        </>}
        {openFull && <button className="sw-head-icon" type="button" onClick={openFull} aria-label="전체 상세" title="전체 상세로 크게 보기"><Maximize2 size={16} aria-hidden="true" /></button>}
        {!inline && <button className="sw-head-icon" type="button" aria-label="업무 패널 닫기" title="닫기" disabled={pending} onClick={dismiss}><X size={18} /></button>}
      </div>}
    </header>
    <form onSubmit={submit}>
      {/* 읽기 화면은 입력 칸이 없어 div로 감싼다: fieldset은 안쪽 상자가 남는 높이를 채우지 못해 전체 상세에서 아래가 비었다(2026-12-17). */}
      <FieldsTag className="sw-drawer-fields" {...(reading ? {} : { disabled: !editable || pending })}>
        {error && <p role="alert" className="sw-error">{error}</p>}
        {conflict && reload && <button type="button" className="sw-secondary" onClick={() => {
          void askConfirm({ title: '최신 내용을 불러올까요?', text: '저장하지 않은 변경은 사라져요.', action: '불러오기' }).then(yes => { if (yes) void run(reload) })
        }}>최신 내용 불러오기</button>}
        {task && !editable && <div className="sw-detail-summary">
          {/* 요약(2026-12-17): 구분 → 제목·업체, 그 아래 상태와 마감을 두 칸 카드 하나로(칩을 한 줄로 늘어놓지 않는다). 업무 번호는 아래 기록 줄. */}
          {/* 업무구분은 배지 대신 제목 위 작은 색 글자(색 점 + 이름, 가운뎃점으로 이어서). 첫 번째가 대표. */}
          <p className="sw-cat-eyebrow" aria-label={'업무구분: ' + task.categories.map(categoryLabel).join(', ')}>{task.categories.map(value =>
            <span key={value} style={categoryStyle(value)}><i className="sw-badge-dot" aria-hidden="true" />{categoryLabel(value)}</span>)}</p>
          <p className="sw-detail-title">{task.title || task.company || '제목 없음'}</p>
          {task.company && <WorkCompany name={task.company} showName={!!task.title && task.title !== task.company} renamed={() => { if (reload) void run(() => reload(true)) }} />}
          {/* 날짜·시각이 가장 눈에 띄게(왼쪽, 굵게). 남은 날과 상태는 오른쪽에 작은 표시로. */}
          {/* 상태는 대기→진행 중→완료 단계 막대로, 마감 임박·지남은 카드 왼쪽 선과 날짜 색으로(2026-12-17). */}
          <div className={`sw-state-card sw-due-${dday?.tone}`}>
            <div className="sw-state-when">
              <b><CalendarDays size={15} aria-hidden="true" />{period}{dday && dday.tone !== 'later' && dday.tone !== 'done' && <small className="sw-due-note">{dday.text}</small>}</b>
              {(task.time || days > 1) && <span><Clock size={14} aria-hidden="true" />{task.time ? task.time + (task.endTime ? ` – ${task.endTime}` : '') : '하루 종일'}{days > 1 ? ` · ${days}일간` : ''}</span>}
            </div>
            <ol className="sw-steps" aria-label={`진행 단계: ${task.status}`}>{statuses.map((step, index) => {
              const current = statuses.indexOf(task.status)
              return <li key={step} className={index <= current ? 'is-on' : undefined} aria-current={index === current ? 'step' : undefined}><span aria-hidden="true" />{step}</li>
            })}</ol>
          </div>
          {!canEdit && <p className="sw-hint">담당자만 수정할 수 있어 읽기 전용으로 보여요.</p>}
        </div>}
        {task && !editable ? <>
        <div className="sw-detail-main">
          <section className="sw-detail-section sw-read-facts" aria-label="업무 정보">
            {/* 업체는 요약의 제목 아래, 담당자는 창 머리에 있다. 제목이 없어 업체가 제목 자리에 오면 여기서도 생략. */}
            {!ownerShort && <p className="sw-detail-fact sw-fact-tile"><UserRound size={16} aria-hidden="true" /><span>담당자</span><b>미정</b></p>}
            <p className="sw-detail-fact sw-fact-tile"><Eye size={16} aria-hidden="true" /><span>공개 범위</span><b>{visibilityLabels[initialTarget]}</b></p>
            <p className="sw-detail-fact sw-fact-tile"><Bell size={16} aria-hidden="true" /><span>알림</span><b>{alertText}</b></p>
          </section>
          {collaborators.length > 0 && <section className="sw-detail-section sw-member-section" aria-labelledby="sw-sec-member">
            <h3 id="sw-sec-member" className="sw-read-head"><Users size={15} aria-hidden="true" />멤버 {collaborators.length}명</h3>
            <CollaboratorChips people={collaborators} />
          </section>}
          <section className="sw-detail-section sw-memo-field" aria-labelledby="sw-sec-memo">
            <h3 id="sw-sec-memo" className="sw-read-head"><FileText size={15} aria-hidden="true" />업무 내용 / 비고</h3>
            {notes ? <MemoText text={notes} /> : <p className="sw-memo-empty">적힌 내용이 없습니다.</p>}
          </section>
        </div>
        {inline && <div className="sw-detail-side">{record}</div>}
        </> : <>
        <div className="sw-detail-main">
          <section className="sw-detail-section sw-sec-basic" aria-label="기본 정보">
            <label className="sw-title-field"><span className="sr-only">업무 제목</span><input name="title" placeholder="업무 제목" defaultValue={source ? (source.title || source.company) + ' 납품' : task?.title} maxLength={100} /></label>
            <div className="sw-cat-current"><span className="sw-field-label">업무구분</span>
              <span className="sw-badges">{picked.map((value, index) => <CategoryBadge key={value} category={value}>{index === 0 && picked.length > 1 && <span className="sw-cat-primary">대표</span>}</CategoryBadge>)}</span>
              {!source && <button type="button" className="sw-cat-toggle" aria-expanded={catOpen} aria-controls="sw-cat-picker" onClick={() => setCatOpen(open => !open)}>{catOpen ? '접기' : '변경'}<ChevronDown size={14} aria-hidden="true" /></button>}
            </div>
            {catOpen && <fieldset className="sw-cat-picker" id="sw-cat-picker"><legend className="sr-only">업무구분 고르기</legend>
              {categoryGroups(kind).map(group => <div className="sw-cat-group" key={group.label} role="group" aria-label={group.label}>
                <span className="sw-cat-group-label">{group.label}</span>
                <div className="sw-cat-chips">{group.items.map(value => {
                  const on = picked.includes(value), primary = picked[0] === value && picked.length > 1
                  return <button type="button" key={value} className={'sw-cat-chip' + (on ? ' is-on' : '')} disabled={!!source} aria-pressed={on}
                    onClick={() => togglePick(value)} title={primary ? '대표 구분(캘린더 색)' : undefined}>
                    <CategoryBadge category={value}>{primary && <span className="sw-cat-primary">대표</span>}</CategoryBadge>
                  </button>
                })}</div>
              </div>)}
              <p className="sw-cat-hint">여러 개 고를 수 있어요. 처음 고른 구분이 캘린더 색이 됩니다.</p>
            </fieldset>}
            {/* 진행 단계(2026-12-17): 읽기 화면의 단계 막대와 같은 모양의 세 칸 고르기. */}
            {task && <fieldset className="sw-status-seg"><legend className="sw-field-label">진행 단계</legend>
              <div>{statuses.map(status => <label key={status}><input type="radio" name="status" value={status} defaultChecked={task.status === status} /><span>{status}</span></label>)}</div>
            </fieldset>}
            {source ? <label>{kind === 'SALES' ? '업체명' : '관련 업체'}<span className="sw-input-icon"><Search size={16} /><input name="company" defaultValue={source.company} readOnly /></span></label>
              : <CompanyField label={kind === 'SALES' ? '업체명' : '관련 업체'} initial={task?.company} register={spaceTarget !== 'personal'} />}
          </section>
          <section className="sw-detail-section" aria-labelledby="sw-sec-schedule"><h3 id="sw-sec-schedule" className="sw-read-head"><CalendarDays size={15} aria-hidden="true" />일정</h3>
            <div className="sw-date-inputs">
              {/* 시작일을 종료일보다 뒤로 고르면 종료일도 그날로 옮긴다. */}
              <DateField label="시작일" name="start" value={startDate} from={startDate} to={endDate} onPick={start => setPickedDates({ start, end: start > endDate ? start : endDate })} />
              <DateField label="종료일" name="end" value={endDate} min={startDate} from={startDate} to={endDate} onPick={end => setPickedDates({ start: startDate, end })} />
            </div>
            {editable && <label className="sw-switch"><input type="checkbox" role="switch" checked={timed} onChange={event => setTimed(event.target.checked)} />시간 지정</label>}
            {timed && <div className="sw-date-inputs">
              {/* 하루짜리 업무는 종료 시각이 시작보다 빠를 수 없다. 시작을 뒤로 옮기면 종료도 그 시각으로 맞춘다. */}
              <div className="sw-scope-item"><span className="sw-field-label" aria-hidden="true">시작 시각</span>
                <TimeField label="시작 시각" name="time" value={startTime} onPick={time => setPickedTimes({ time, endTime: sameDay && endTime && endTime < time ? time : endTime })} /></div>
              <div className="sw-scope-item"><span className="sw-field-label" aria-hidden="true">종료 시각</span>
                <TimeField label="종료 시각" name="endTime" value={endTime} min={sameDay ? startTime : ''} onPick={end => setPickedTimes({ time: startTime, endTime: end })} /></div>
            </div>}
          </section>
          <section className="sw-detail-section" aria-labelledby="sw-sec-scope"><h3 id="sw-sec-scope" className="sw-read-head"><UserRound size={15} aria-hidden="true" />담당·공개</h3>
            <div className="sw-scope-grid">
              {choosing ? <div className="sw-scope-item"><span className="sw-field-label" id="sw-scope-label">공개 범위</span>
                <div className="sw-mode sw-save-target" role="group" aria-labelledby="sw-scope-label">{targets!.map(item =>
                  <button type="button" key={item.value} aria-pressed={target === item.value} onClick={() => setTarget(item.value)}
                    title={item.value === 'team' ? '소속 팀원이 팀 캘린더에서 봅니다' : item.value === 'company' ? '모든 회사원이 팀 캘린더에서 봅니다' : '본인만 개인 캘린더에서 봅니다'}>{item.label}</button>)}</div></div>
                : <p className="sw-detail-fact"><span>공개 범위</span>{visibilityLabels[initialTarget]}</p>}
              {people.length > 0 ? <div className="sw-scope-item"><span className="sw-field-label">담당자</span>
                <input type="hidden" name="assignee" value={assignee} />
                <PickMenu name="담당자 선택" className="sw-field-pick" back current={assignee} onPick={setPickedAssignee} items={[
                  ...(task?.assigneeId && !people.some(member => member.id === task.assigneeId) ? [{ value: String(task.assigneeId), name: shortName(task.assigneeName ?? ''), note: '기존 담당자' }] : []),
                  ...(!task ? [{ value: '', name: ownerShort ? `${ownerShort} (나)` : '내 업무로 등록', icon: UserRound }] : []),
                  ...people.filter(member => task || member.id !== currentUserId).map(member => ({ value: String(member.id), name: shortName(member.name), group: '팀원' })),
                ]} /></div> : ownerName && <p className="sw-detail-fact"><span>담당자</span>{ownerName}</p>}
            </div>
            {choosing && <p className="sw-hint sw-scope-hint">{target === 'team' ? '소속 팀원이 팀 캘린더에서 볼 수 있어요.' : target === 'company' ? '모든 회사원이 팀 캘린더에서 볼 수 있어요.' : '본인만 개인 캘린더에서 볼 수 있어요.'}</p>}
            {choosing && editable && target === 'personal' && <p className="sw-hint sw-scope-hint">멤버를 추가하려면 공개 범위를 {targets!.some(item => item.value === 'team') ? "'팀원'이나 '전체'로" : "'전체'로"} 바꿔 주세요.</p>}
            {!source && spaceTarget !== 'personal' && (editable || collaborators.length > 0) && <div className="sw-collab-field">
              {editable && canManage ? <CollaboratorPicker value={collaborators} onChange={setCollaborators} exclude={task?.assigneeId ?? currentUserId} />
                : <><span className="sw-field-label">멤버</span><CollaboratorChips people={collaborators} /></>}
              {editable && canManage && <p className="sw-hint sw-scope-hint">멤버의 팀 캘린더에도 함께 보이고, 멤버도 수정할 수 있어요.</p>}
            </div>}
          </section>
          <section className="sw-detail-section sw-memo-field" aria-labelledby="sw-sec-memo">
            <h3 id="sw-sec-memo" className="sw-read-head"><FileText size={15} aria-hidden="true" />업무 내용 / 비고</h3>
            {editMemo ? <>
              <textarea aria-label="업무 내용 / 비고" rows={inline ? 10 : task ? 6 : 4} maxLength={2000} value={notes} onChange={event => changeNotes(event.target.value)} onBlur={() => void flushNotes.current()}
                placeholder="업무 내용과 참고 사항을 입력하세요…" />
              {inline && <div className="sw-print-only"><MemoText text={notes} /></div>}
            </> : <MemoText text={notes} />}
            <p className="sw-hint" role="status">{noteStatus}</p>
          </section>
        </div>
        <div className="sw-detail-side">
          <section className="sw-detail-section sw-alert-section" aria-labelledby="sw-sec-alert">
            <button type="button" className="sw-alert-summary" aria-expanded={alertsOpen} aria-controls="sw-alert-body" onClick={() => setAlertsOpen(open => !open)}>
              <h3 id="sw-sec-alert" className="sw-read-head"><Bell size={15} aria-hidden="true" />알림</h3>
              <span hidden={alertsOpen}>{alertText}</span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            <div id="sw-alert-body" className="sw-alert-body" hidden={!alertsOpen}>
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
            {enabled && <label>반복 알림<select name="repeat" value={repeat} onChange={event => setRepeat(event.target.value)}><option>없음</option><option>매일</option><option>매주</option></select></label>}
            </div>
          </section>
          {inline && record}
        </div>
        </>}
      </FieldsTag>
      <footer>{!inline && task && !editable && <p className="sw-record-line sw-record-dock"><span className="sw-record-code">{workCode(task.id)}</span><b>{(task.createdByName || '미정').replace(/\s*\(.*\)$/, '')}</b> 등록{task.createdAt && <> · <time dateTime={task.createdAt}>{localDateTime.format(new Date(task.createdAt))}</time></>}</p>}
        {task && canEdit && canManage && !editing && <button className="sw-danger sw-delete-ghost" type="button" aria-label="삭제" title="삭제" disabled={pending} onClick={() => setAskDelete(true)}><Trash2 size={18} aria-hidden="true" /></button>}
        {askDelete && task && <ConfirmPopup title="휴지통으로 옮길까요?" name={task.title} text="30일 안에는 위쪽 이름을 누르면 나오는 메뉴의 휴지통에서 되살릴 수 있어요." action="휴지통으로 옮기기" tone="danger"
          cancel={() => setAskDelete(false)} confirm={() => { setAskDelete(false); void run(() => remove(task.id)) }} />}
        <span className="sw-footer-gap" />
        {!editable && task?.sourceQuoteId && <button className="sw-secondary" type="button" disabled={pending} onClick={() => openQuote(task.sourceQuoteId!)}>원본 견적</button>}
        {task && canEdit && canManage && !editing && openDelivery && task.categories.includes('QUOTE') && task.status === '완료' && <button className="sw-secondary" type="button" disabled={pending} onClick={() => openDelivery(task)}>납품 등록</button>}
        {task && canEdit && !editing && <button className="sw-primary sw-edit-button" type="button" onClick={() => setEditing(true)}>수정</button>}
        {task && editable && <button className="sw-secondary" type="button" disabled={pending} onClick={cancelEdit}>취소</button>}
        {editable && <button className="sw-primary" type="submit" disabled={pending || conflict}>{task ? '저장' : '업무 저장'}</button>}</footer>
    </form>
  </>
  if (inline) return <section className={"sw-drawer sw-inline-detail" + (task && !editable ? " sw-detail-reading" : "")} aria-labelledby="sw-drawer-title" onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && editable) {
      event.preventDefault()
      event.currentTarget.querySelector('form')?.requestSubmit()
    }
  }}>{content}</section>
  return <dialog ref={ref} className={'sw-drawer' + (!task ? ' sw-drawer-create' : '') + (task && !editable ? ' sw-drawer-read' : '')} aria-labelledby="sw-drawer-title" onCancel={event => { event.preventDefault(); if (!pending) dismiss() }}
    onKeyDown={event => { if (event.key === 'Escape' && !ref.current?.matches(':modal') && !pending) dismiss() }}>
    {content}
  </dialog>
}
