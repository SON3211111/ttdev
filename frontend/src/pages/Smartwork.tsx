import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePhone } from '../components/use-phone'
import { DateButton } from '../components/DateField'
import PickMenu, { type PickItem } from '../components/PickMenu'
import { CHANGE_GATHER_MS } from '../api/team-changes'
import { ChevronLeft, ChevronRight, Paperclip, Plus, RotateCcw, SlidersHorizontal, Users, UserRound, X } from 'lucide-react'
import PortalHome from '../components/PortalHome'
import Sidebar from '../components/Sidebar'
import MobileTabBar from '../components/MobileTabBar'
import MobileAllMenu from '../components/MobileAllMenu'
import TopHeader from '../components/TopHeader'
import BackButton from '../components/BackButton'
import CalendarView, { type CalendarMode } from '../components/CalendarView'
import TaskDrawer, { type DrawerState, type SaveTarget } from '../components/TaskDrawer'
import WorkAttachments from '../components/WorkAttachments'
import LinkedMeetings from '../components/LinkedMeetings'
import HeaderPopover from '../components/HeaderPopover'
import BottomWidgets from '../components/BottomWidgets'
import { WorkPage, type WorkPageKind } from '../components/WorkPages'
import { getPreferences } from '../components/preferences'
import { ClientsView, type CompanyRow } from '../components/SmartworkViews'
import TeamDashboard from '../components/TeamDashboard'
import { TrashUndoBar } from '../components/TrashDialog'
import { noteTrashed } from '../components/trash-store'
import KanbanBoard from '../components/KanbanBoard'
import WorkList from '../components/WorkList'
import { newListQuery } from '../components/work-list'
import { NotificationPage } from '../components/NotificationCenter'
import { useNotifications } from '../components/notifications'
import { KindContext } from '../components/kind-context'
import { knownCategory, loadWorkCategories, useWorkCategories, type Category } from '../components/work-categories'
import { searchViews, calendarGrid, calendarStep, companyId, overdueDays, overlaps, reminderDue, seoulDate, todayOpenLabel, visibilityLabels, type Task, type View, type WorkStatus, type WorkDetailLocation } from '../components/smartwork-data'
import { canOpenAdmin, canViewAll, canViewMeetings, teamGet, teamWrite, withTeam, type TeamKind, type TeamName, type TeamUser } from '../api/team'
import { goBack } from '../navigation'
import './Smartwork.css'

const labels = { today: todayOpenLabel, notifications: '오늘 알림 업무', overdue: '지연 업무', completed: '완료 업무' }
const statuses = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' } as const
type ApiWork = {
  companyVisible?: boolean; companyTeamId?: number | null; workTeamId?: number | null
  id: number; category: Category; categories?: Category[]; status: keyof typeof statuses; company: string | null
  startDate: string; dueDate: string; notes: string | null; alerts: string[]; repeat: string; time: string | null
  title: string; assigneeId: number; assigneeName: string; completedDate: string | null
  endTime: string | null; createdAt: string | null; createdByName: string
  sourceQuoteId: number | null
  version: string
  collaborators?: { id: number; name: string; teamId: number | null; teamName: string | null }[]
}
function fromWork(row: ApiWork): Task {
  const categories = row.categories?.length ? row.categories : [row.category]
  // 화면을 연 뒤에 추가된 구분이 온 경우: 목록을 다시 읽으면 이름과 색이 채워진다.
  if (!categories.every(knownCategory)) void loadWorkCategories().catch(() => undefined)
  return { id: String(row.id), companyVisible: row.companyVisible, ownerTeamId: row.companyVisible ? row.companyTeamId : row.workTeamId, category: row.category, categories, status: statuses[row.status], company: row.company ?? '',
    start: row.startDate, end: row.dueDate, notes: row.notes ?? '', alerts: row.alerts, repeat: row.repeat,
    time: row.time ?? undefined, title: row.title, assigneeId: row.assigneeId, assigneeName: row.assigneeName,
    endTime: row.endTime ?? undefined, createdAt: row.createdAt ?? undefined, createdByName: row.createdByName,
    completedDate: row.completedDate ?? undefined, sourceQuoteId: row.sourceQuoteId ?? undefined, version: row.version,
    collaborators: row.collaborators ?? [] }
}
const statusToApi: Record<WorkStatus, string> = { 대기: 'WAITING', '진행 중': 'IN_PROGRESS', 완료: 'DONE' }
const refreshInterval = 60_000
// 팀/개인 캘린더를 바꾸면 화면을 새로 그리므로, 마지막으로 읽은 목록을 경로별로 남겨 두고 새로 읽는 동안 먼저 보여줍니다.
// 한쪽을 읽을 때 반대쪽(내 팀 ↔ 개인)의 같은 화면도 미리 읽어 둡니다. 경로가 사용자마다 같으므로 사용자 ID를 앞에 붙여 보관합니다.
const listCache = new Map<string, Task[]>()
const emptyFilters = { from: '', to: '', company: '', category: '', status: '' }
const workPaths = { team: 'work', personal: 'personal/work', company: 'company/work' }
const detailPaths = { team: 'work', personal: 'personal-work', company: 'company-work' } as const
const spaceLabels = { team: '팀', personal: '개인', company: '전체' }

// 기본은 내 팀(teamName)입니다. 관리자·대표·본부장이 다른 팀을 고르면 teamId(?team=)로 그 팀을 읽기 전용(readOnly)으로 봅니다.
// teams·ownTeamId·selectTeam은 사이드바의 팀 공간 전환에 씁니다. teamKind는 새 업무의 처음 구분과 업체 칸 이름, 업체 관리 메뉴 표시를 정합니다(구분 목록은 모든 팀 공통, 2026-12-17).
export default function Smartwork({ currentView, navigate, openWorkspace, calendars = [], openCalendar, user, members, logout, reports, personal = false, companySpace = false,
  teamName, teamId, teamKind = 'SALES', teams, ownTeamId, selectTeam, readOnly = false, workspacePanel, settingsPanel, detailWorkId, openDetail, onReportBack, onOpenReports }: {
  currentView: View; navigate: (view: View) => void; openWorkspace: () => void; calendars?: PickItem[]; openCalendar?: (value: string) => void; user?: TeamUser | null
  members: { id: number; name: string }[]; logout: () => void; reports: ReactNode; personal?: boolean; companySpace?: boolean
  teamName?: string; teamId?: number; teamKind?: TeamKind; teams?: TeamName[]; ownTeamId?: number; selectTeam?: (id: number) => void; readOnly?: boolean
  workspacePanel?: ReactNode; settingsPanel?: ReactNode
  detailWorkId?: string; openDetail: (view: WorkDetailLocation) => void
  /** 회의록·주간보고 상세를 보고 있을 때의 '뒤로' */
  onReportBack?: () => void
  /** 대시보드의 '주간보고 제출' 카드: 회의록이 아니라 주간 업무보고를 바로 연다(2026-12-30). */
  onOpenReports?: () => void
}) {
  const [tasks, setTasks] = useState<Task[]>()
  // 화면별 목록을 경로(기간)마다 보관합니다. 지금 기간과 앞뒤 기간을 미리 읽어 두어, 달을 옮기면 기다리지 않고 바로 바뀝니다.
  const [viewCache, setViewCache] = useState<Record<string, Task[]>>({})
  const [companies, setCompanies] = useState<{ path: string; rows: CompanyRow[] }>()
  const [search, setSearch] = useState('')
  // 다른 화면으로 옮기면 검색어를 지운다: 검색창이 없는 화면을 거쳐 돌아왔을 때 업무가 빠져 보이지 않게(2026-12-29).
  const [searchedView, setSearchedView] = useState(currentView)
  if (searchedView !== currentView) { setSearchedView(currentView); setSearch('') }
  // 휴대폰 대시보드의 팀·전사 현황이 함께 쓰는 기간(2026-12-21, 기본 이번 달).
  const [dashPeriod, setDashPeriod] = useState(() => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 7))
  // 담당자 거르기(2026-12-17): 메뉴를 옮겨 화면이 새로 그려져도 이 탭에서는 유지(사용자·팀 공간마다 따로). 팀 공간에서만 쓴다.
  const assigneeKey = !personal && !companySpace ? `ttech:assignee:${user?.id ?? 0}:${teamId ?? 'own'}` : ''
  const [assignee, setAssigneeState] = useState(() => assigneeKey ? sessionStorage.getItem(assigneeKey) ?? '' : '')
  const setAssignee = (value: string) => {
    setAssigneeState(value)
    if (!assigneeKey) return
    if (value) sessionStorage.setItem(assigneeKey, value)
    else sessionStorage.removeItem(assigneeKey)
  }
  const [filters, setFilters] = useState(emptyFilters)
  const [filterOpen, setFilterOpen] = useState(false)
  // 업무 목록 탭의 기간·조건·항목. 다른 탭에 다녀와도 남도록 여기 둔다.
  const [listQuery, setListQuery] = useState(() => newListQuery(seoulDate()))
  // 업체 관리 ↔ 칸반 연결(2026-12-15): 업체 관리에서 '보드에서 보기'로 온 업체(칸반만 그 업체로 거름), 칸반 '업체 정보'로 열 업체 상세.
  const [boardCompany, setBoardCompany] = useState<string>()
  const [clientOpen, setClientOpen] = useState<string>()
  const [cursor, setCursor] = useState(seoulDate)
  // 처음 보기는 설정의 '캘린더 기본 보기'를 따릅니다.
  const [mode, setMode] = useState<CalendarMode>(() => getPreferences().calendarView)
  // 칸반 보드 페이지는 캘린더와 같은 달(커서)을 달 단위로 봅니다.
  const gridMode = currentView === 'board' ? 'month' : mode
  const [drawer, setDrawer] = useState<DrawerState>()
  const [detailTask, setDetailTask] = useState<Task>()
  const [detailVersion, setDetailVersion] = useState(0)
  // 수정 중 '최신 내용 불러오기'로 다시 그린 업무 창은 수정 화면 그대로 연다(그 창의 key로만 맞춘다).
  const [editAfterReload, setEditAfterReload] = useState<string>()
  const [fileCount, setFileCount] = useState(0)
  const [meetingCount, setMeetingCount] = useState(0)
  const [menu, setMenu] = useState(false)
  const phone = usePhone()
  // 휴대폰 메뉴는 알림·링크로 주소가 바뀌어도 닫습니다(메뉴 항목을 누를 때는 changeView가 닫음).
  useEffect(() => {
    const close = () => setMenu(false)
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [pendingTask, setPendingTask] = useState<string>()
  const portal = currentView === 'portal'
  const todayDate = seoulDate()
  const userId = user?.id
  // 회의록·주간보고 조회 권한만으로 다른 팀 보고서를 볼 때는 그 팀 업무를 읽을 수 없다. 메뉴 숫자는 내 팀 것을 쓴다(2026-12-30).
  const workTeam = !companySpace && teamId !== user?.teamId && !canViewAll(user) && !detailWorkId ? undefined : teamId
  const workspaceTeam = workTeam ?? user?.teamId
  const currentSpace = companySpace ? 'company' : personal ? 'personal' : 'team'
  const workPath = workPaths[currentSpace]
  const viewOnly = readOnly && !personal
  const [doneMonth, setDoneMonth] = useState(() => seoulDate().slice(0, 7))
  const [doneView, setDoneView] = useState(currentView)
  // 완료 업무 페이지를 떠나면 이번 달로 돌아갑니다(캘린더의 완료 카드는 본 달을 골라 들어감).
  if (doneView !== currentView) {
    setDoneView(currentView)
    if (doneView === 'completed') setDoneMonth(todayDate.slice(0, 7))
  }
  const grid = calendarGrid(cursor, gridMode)
  // 현황(KPI·오늘·알림·지연·이번 달 완료·사이드바 숫자)은 이번 달 기준으로만 읽습니다(scope=summary).
  // 캘린더는 화면에 보이는 기간만, 완료 업무는 고른 달만 읽습니다. 업체 관리는 업무 전체 대신 서버가 센 업체별 한 줄만 읽고,
  // 업체의 업무 이력은 상세를 열 때 그 업체 것만 읽습니다(2026-12-11).
  const listPath = withTeam(workPath + '?scope=summary', personal ? undefined : workTeam)
  const calendarQuery = (from: string, to: string) => `from=${from}&to=${to}${currentSpace === 'team' ? '&includeCompany=1' : ''}`
  const viewQuery = currentView === 'calendar' || currentView === 'board' ? calendarQuery(grid.firstKey, grid.lastKey)
    : currentView === 'list' ? calendarQuery(listQuery.from, listQuery.to)
    : currentView === 'completed' ? 'completed=' + (doneMonth || 'all') : ''
  const pathOf = (query: string) => withTeam(workPath + '?' + query, personal ? undefined : teamId)
  const teamOfPath = personal ? undefined : teamId
  const companiesPath = currentView === 'clients' ? withTeam(workPath + '/companies', teamOfPath) : ''
  const loadHistory = useCallback((name: string, signal: AbortSignal) =>
    teamGet<ApiWork[]>(withTeam(workPath + '?scope=all&company=' + encodeURIComponent(name), teamOfPath), signal).then(rows => rows.map(fromWork)), [workPath, teamOfPath])
  const viewPath = viewQuery && pathOf(viewQuery)
  const [briefingRevision, setBriefingRevision] = useState(0)
  // 업무 탭(오늘 미완료·알림·지연·완료)과 업체 관리도 알림을 받는다(2026-12-21: 전에는 알림 연결이 없어 창을 클릭하거나 1분 뒤에야 반영).
  // 범위: 이번 달 + 밀린 미완료(overdue=1). 완료 탭은 고른 달.
  const thisMonth = todayDate.slice(0, 7)
  const monthRange = (month: string) => `from=${month}-01&to=${new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10)}`
  const listEventsQuery = currentView === 'completed' && /^\d{4}-\d{2}$/.test(doneMonth) && doneMonth !== thisMonth ? monthRange(doneMonth) : monthRange(thisMonth) + '&overdue=1'
  const eventsPath = portal ? 'events?view=portal' : (currentView in labels || currentView === 'clients' || currentView === 'list') && !detailWorkId
    ? withTeam(`${workPath}/events?${listEventsQuery}`, teamOfPath)
    : (currentView === 'calendar' || currentView === 'board') && !detailWorkId
    // 칸반이 이번 달을 보면 지난달 이전에 밀린 미완료 업무도 보이므로 그 변경도 알림으로 받는다(overdue=1, 2026-12-21: 1분 주기 조회 대체).
    ? withTeam(`${workPath}/events?from=${grid.firstKey}&to=${grid.lastKey}${currentView === 'board' && cursor.slice(0, 7) === todayDate.slice(0, 7) ? '&overdue=1' : ''}`, teamOfPath)
    : ''
  const monthStep = (value: string, direction: number) => new Date(Date.UTC(+value.slice(0, 4), +value.slice(5, 7) - 1 + direction, 1)).toISOString().slice(0, 7)
  const neighborPaths = currentView === 'calendar' || currentView === 'board' ? [-1, 1].map(direction => {
    const near = calendarGrid(calendarStep(cursor, gridMode, direction), gridMode)
    return pathOf(calendarQuery(near.firstKey, near.lastKey))
  }) : currentView === 'completed' && doneMonth ? [-1, 1].map(direction => pathOf('completed=' + monthStep(doneMonth, direction))) : []
  const prefetchKey = neighborPaths.join('|')
  const viewTasks = viewPath ? viewCache[viewPath] ?? listCache.get(userId + ':' + viewPath) : undefined
  const shownTasks = tasks ?? listCache.get(userId + ':' + listPath)
  // 반대쪽 캘린더: 개인이면 내 팀, 내 팀이면 개인(다른 팀을 조회 중이면 미리 읽지 않음).
  const otherBase = companySpace ? '' : personal ? (user?.teamId ? 'work' : '') : teamId ? '' : 'personal/work'
  // 미리 읽는 반대쪽 칸반 기간에는 그쪽 공간에 맞는 조건을 붙인다(개인 업무 목록은 includeCompany를 받지 않아 400이 났다, 2026-12-21).
  const viewBaseQuery = viewQuery.replace('&includeCompany=1', '')
  const otherViewQuery = otherBase === 'work' && currentView === 'board' ? viewBaseQuery + '&includeCompany=1' : viewBaseQuery
  const otherPaths = otherBase ? [otherBase + '?scope=summary', ...(viewQuery && currentView !== 'calendar' && currentView !== 'list' ? [otherBase + '?' + otherViewQuery] : [])].join('|') : ''
  const refresh = useRef<() => void>(undefined)
  // 영업팀이면 캘린더 이름 등 문구만 '영업'으로. 업체 관리는 2026-12-21부터 모든 팀에 보인다(전에는 영업팀만).
  const categoryList = useWorkCategories()
  const sales = teamKind === 'SALES'
  // 대시보드는 팀 공간(내 팀 또는 관리자가 고른 팀)에 있습니다. 회사 관리자는 팀을 고르기 전에도 전사 현황을 봅니다.
  const hasTeam = !personal && !companySpace && !!(teamId ?? user?.teamId)
  // 메뉴 분리(2026-12-17): '업무'(칸반·오늘·지연·완료 탭)와 '대시보드'(이번 주 현황·팀원별·추이·주간보고, 전사 권한이면 전사 현황)를 따로 둔다.
  // 대시보드는 팀 공간에 있고, 팀이 없는 회사 관리자는 전사 현황만 본다.
  const showDashboard = !companySpace && (hasTeam || canViewAll(user))
  const workViews = currentView === 'calendar' || currentView === 'board' || currentView === 'list' || currentView === 'clients' || currentView in labels

  // 캘린더는 서버 알림을 받으면 보이는 기간을 다시 읽습니다. 연결이 끊긴 동안에는 기존 주기 조회를 사용합니다.
  // 새 요청은 이전 요청을 취소하므로, 저장 직후 늦게 도착한 이전 목록이 저장 결과를 덮어쓰지 않습니다.
  useEffect(() => {
    if (!userId || detailWorkId || (currentSpace === 'team' && !workspaceTeam)) return
    let controller = new AbortController()
    let calendarStale = false
    let hasLoaded = false
    const load = () => {
      controller.abort()
      const current = controller = new AbortController()
      const paths = viewPath ? [viewPath, ...prefetchKey.split('|').filter(Boolean)] : []
      Promise.all([teamGet<ApiWork[]>(listPath, current.signal), ...paths.map(path => teamGet<ApiWork[]>(path, current.signal))]).then(([rows, ...lists]) => {
        setTasks(rows.map(fromWork))
        listCache.set(userId + ':' + listPath, rows.map(fromWork))
        // 이번에 읽은 기간만 남겨, 오래된 기간 목록이 다시 보이지 않게 합니다.
        setViewCache(Object.fromEntries(paths.map((path, index) => [path, lists[index].map(fromWork)])))
        paths.forEach((path, index) => listCache.set(userId + ':' + path, lists[index].map(fromWork)))
        hasLoaded = true
        calendarStale = false
        setError('')
        if (companiesPath) teamGet<CompanyRow[]>(companiesPath, current.signal).then(rows => setCompanies({ path: companiesPath, rows })).catch(() => undefined)
        for (const path of otherPaths.split('|').filter(Boolean)) {
          teamGet<ApiWork[]>(path, current.signal).then(rows => listCache.set(userId + ':' + path, rows.map(fromWork))).catch(() => undefined)
        }
      }).catch(error => {
        if (!current.signal.aborted) {
          calendarStale = true
          setError(error.message)
        }
      })
    }
    const loadCalendar = () => {
      if (document.visibilityState !== 'visible') return
      // 캘린더만 보이는 기간 목록을 따로 다시 읽고, 칸반·업무 탭·업체 관리는 요약 목록까지 함께 다시 읽는다.
      if (!hasLoaded || currentView !== 'calendar') return load()
      controller.abort()
      const current = controller = new AbortController()
      teamGet<ApiWork[]>(viewPath, current.signal).then(rows => {
        const calendar = rows.map(fromWork)
        setViewCache(cache => ({ ...cache, [viewPath]: calendar }))
        listCache.set(userId + ':' + viewPath, calendar)
        calendarStale = false
        setError('')
      }).catch(error => {
        if (!current.signal.aborted) {
          calendarStale = true
          setError(error.message)
        }
      })
    }
    const stream = eventsPath && typeof EventSource !== 'undefined' ? new EventSource('/api/team/' + eventsPath) : undefined
    // 재연결 사이에 놓친 변경까지 반영한다.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      load()
      if (portal) setBriefingRevision(revision => revision + 1)
    }
    // 첫 연결이 열렸을 때 처음 읽기가 아직 진행 중이면 그 요청이 연결과 거의 같은 시점의 데이터를 가져오므로 다시 읽지 않는다.
    // (다시 읽으면 진행 중인 첫 요청을 취소해, 홈·캘린더 첫 표시가 연결이 열릴 때까지 늦어진다.) 재연결 때는 항상 다시 읽는다.
    let firstOpen = true
    stream?.addEventListener('open', () => {
      const skip = firstOpen && !hasLoaded
      firstOpen = false
      if (!skip) (portal ? onVisible : loadCalendar)()
    })
    // 신호 모아 받기(2026-12-22): 변경 신호가 오면 바로 읽지 않고 잠깐 기다려, 그 사이 온 신호를 합쳐 한 번만 다시 읽는다.
    // 한 사람이 카드 여러 장을 연달아 옮겨도 보고 있는 사람마다 DB 조회가 1~2번으로 줄어든다.
    let gather: number | undefined
    stream?.addEventListener(portal ? 'data-changed' : 'work-changed', () => {
      // 첫 신호부터 잰다(신호가 계속 와도 다시 읽기가 끝없이 밀리지 않게).
      if (gather !== undefined) return
      gather = window.setTimeout(() => { gather = undefined; if (portal) onVisible(); else loadCalendar() }, CHANGE_GATHER_MS)
    })
    refresh.current = load
    load()
    const timer = window.setInterval(() => {
      // 알림 연결이 끊겼거나 직전 조회가 실패했을 때만 다시 읽는다(칸반도 같음: 2026-12-21 사용자 요청으로 무조건 1분 조회 제거).
      if (!stream || stream.readyState !== EventSource.OPEN || calendarStale) onVisible()
    }, refreshInterval)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      stream?.close()
      window.clearTimeout(gather)
      controller.abort()
      refresh.current = undefined
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [userId, listPath, viewPath, eventsPath, prefetchKey, otherPaths, viewOnly, teamId, detailWorkId, currentSpace, workspaceTeam, companiesPath, currentView, portal])

  useEffect(() => {
    if (!detailWorkId) return
    const controller = new AbortController()
    teamGet<ApiWork>(withTeam(workPath + '/' + detailWorkId, teamId), controller.signal)
      .then(row => setDetailTask(fromWork(row))).catch(error => {
        if (!controller.signal.aborted) setError(error.message)
      })
    return () => controller.abort()
  }, [detailWorkId, workPath, teamId])

  const worksOn = (task: Task, person: string) => String(task.assigneeId) === person || !!task.collaborators?.some(item => String(item.id) === person)
  // 상단 검색어와 상세 검색(기간·업체·구분·상태·담당자)을 함께 적용합니다. 기간은 업무 기간이 겹치는지로 판단합니다.
  const term = search.trim().toLowerCase()
  const company = filters.company.trim().toLowerCase()
  const matches = (task: Task) => [task.company, task.title ?? '', task.notes].some(value => value.toLowerCase().includes(term))
    && (!company || task.company.toLowerCase().includes(company))
    && (!filters.category || task.categories.includes(filters.category))
    && (!filters.status || task.status === filters.status)
    && (!filters.from || task.end >= filters.from) && (!filters.to || task.start <= filters.to)
  const filtered = (user ? shownTasks ?? [] : []).filter(matches)
  const viewFiltered = (user ? viewTasks ?? [] : []).filter(matches)
    // 담당자 목록은 캘린더에만 있으므로 캘린더에서만 거른다(칸반은 담당자별 보기, 2026-12-23).
    // 멤버로 참여한 업무도 함께 보인다: 대시보드의 팀원별 숫자와 같은 기준(2026-12-30).
    .filter(task => currentView !== 'calendar' || !assignee || worksOn(task, assignee))
  const filterCount = Object.values(filters).filter(Boolean).length + (assignee ? 1 : 0)
  const today = filtered.filter(task => overlaps(task, todayDate)).sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
  const todayOpen = today.filter(task => task.status !== '완료')
  const notifications = filtered.filter(task => reminderDue(task, todayDate))
  // 알림 센터(서버): 종 버튼·사이드바 알림 수는 안 읽은 알림 수입니다.
  const notices = useNotifications(!!user)
  const overdue = filtered.filter(task => overdueDays(task, todayDate) > 0)
  const completed = filtered.filter(task => task.status === '완료' && task.completedDate?.slice(0, 7) === todayDate.slice(0, 7))
  const shownMonth = cursor.slice(0, 7)
  const [shownYear, shownNumber] = shownMonth.split('-').map(Number)
  const monthStart = shownMonth + '-01', monthEnd = new Date(Date.UTC(shownYear, shownNumber, 0)).toISOString().slice(0, 10)
  const currentMonth = shownMonth === todayDate.slice(0, 7)
  const inMonth = (task: Task) => overlaps(task, monthStart, monthEnd) || (!!task.completedDate && task.completedDate >= monthStart && task.completedDate <= monthEnd)
  const monthTasks = viewFiltered.filter(inMonth)
  // 칸반: 보이는 달의 업무. 이번 달을 볼 때는 지난달 이전부터 밀린 미완료 업무도 함께(지연 업무와 같은 기준).
  const boardTasks = currentMonth ? [...monthTasks, ...overdue.filter(task => !monthTasks.some(item => item.id === task.id))] : monthTasks
  const kanbanTasks = boardCompany ? boardTasks.filter(task => companyId(task.company) === companyId(boardCompany)) : boardTasks
  const groups = { today, notifications, overdue, completed }
  // 완료 업무의 지난달 대비: 이웃 달 목록을 미리 읽어 둔 캐시가 있을 때만 셉니다.
  const previousMonthTasks = currentView === 'completed' && doneMonth ? listCache.get(userId + ':' + pathOf('completed=' + monthStep(doneMonth, -1))) : undefined
  const previousDone = previousMonthTasks?.filter(matches).filter(task => task.status === '완료' && task.completedDate?.startsWith(monthStep(doneMonth, -1))).length
  const open = (task: Task) => setDrawer({ date: task.start, task })
  // 원본 견적 열기(2026-12-17): 지금 보이는 목록(이 달·필터)에 없으면 서버에서 읽는다. 납품 뒤 공개 범위가 바뀌었을 수 있어 다른 범위도 차례로 찾는다.
  async function openQuote(id: string, scope: SaveTarget) {
    const loaded = [...shownTasks ?? [], ...viewTasks ?? []].find(item => item.id === id)
    if (loaded) return open(loaded)
    for (const space of [scope, ...(['team', 'company', 'personal'] as const).filter(value => value !== scope)]) {
      if (space === 'team' && !teamId && !ownTeam) continue
      try {
        return open(fromWork(await teamGet<ApiWork>(withTeam(workPaths[space] + '/' + id, space === 'team' ? teamId : undefined))))
      } catch { /* 이 범위에 없으면 다음 범위 */ }
    }
    setFeedback('원본 견적을 열 수 없습니다. 삭제됐거나 볼 수 없는 범위로 바뀌었습니다.')
  }
  const taskSpace = (task?: Task): SaveTarget => task?.companyVisible ? 'company' : currentSpace
  // 다른 팀 조회(viewOnly)는 읽기 전용. 관리자만 모든 팀의 있는 업무를 고치고 지운다(2026-12-29).
  // 2026-12-17: 팀 업무도 담당자 본인만 수정·삭제한다(서버 team-work.mjs canEdit과 같은 기준).
  // 2026-12-21 사용자 요청: 전사 공개 업무는 회사 공간 경로(company/work)로 저장하므로, 다른 팀을 읽기 전용으로 보는 중이어도
  // 담당자 본인(예: 관리자가 만든 전사 공개 업무)은 수정·삭제할 수 있다. 서버도 담당자 본인만 허락한다.
  // 협업(2026-12-21): 협업자도 수정할 수 있다. 삭제·공개 범위·담당자·협업자 바꾸기·납품 잇기는 주담당자(canManage)만.
  const collaborating = (task: Task) => !!user && !!task.collaborators?.some(person => person.id === user.id)
  // '팀원 업무 수정·삭제' 권한(2026-12-29): 자기 팀 업무는 담당자가 아니어도 관리한다(서버 managesTeamWork와 같은 기준).
  const isAdmin = !!user?.isAdmin
  const managesTeam = (task: Task) => isAdmin ? !!task.companyVisible || !!task.ownerTeamId : !!user?.canManageTeamWork && !!user.teamId && task.ownerTeamId === user.teamId
  const canManage = (task: Task) => {
    const mine = user?.id === task.assigneeId || managesTeam(task)
    return task.companyVisible || isAdmin ? mine : !viewOnly && (personal || mine)
  }
  const canEdit = (task: Task) => canManage(task) || (task.companyVisible || !viewOnly) && collaborating(task)
  const visibleHere = (space: SaveTarget) => space === currentSpace || (space === 'company' && currentSpace === 'team' && (currentView === 'calendar' || currentView === 'board' || currentView === 'list'))
  // 다른 팀을 보는 중(관리자)이면 고치는 요청에도 그 팀을 붙인다.
  const writePath = (space: SaveTarget, rest: string) => withTeam(workPaths[space] + rest, space === 'team' ? teamId : undefined)
  const toggle = async (task: Task) => {
    if (pendingTask || !canEdit(task)) return
    setPendingTask(task.id)
    try {
      await writeStatus(task, task.status === '완료' ? '대기' : '완료')
      setFeedback((task.company || task.title) + ' 상태를 변경했습니다.')
      setError('')
    } catch (error) {
      setError(error instanceof Error ? error.message : '상태를 변경하지 못했습니다.')
    } finally {
      setPendingTask(undefined)
    }
  }
  // 칸반에서 상태 바꾸기: 상태만 보내므로 그사이 동료가 바꾼 다른 칸을 덮어쓰지 않습니다(서버가 권한 확인·변경 이력·알림).
  const changeStatus = async (task: Task, status: WorkStatus) => {
    if (pendingTask || !canEdit(task) || task.status === status) return false
    setPendingTask(task.id)
    try {
      await writeStatus(task, status)
      setFeedback(`${task.title || task.company} → ${status}`)
      setError('')
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : '상태를 변경하지 못했습니다.')
      return false
    } finally {
      setPendingTask(undefined)
    }
  }
  const changeView = (view: View) => {
    setDrawer(undefined)
    setMenu(false)
    if (view === 'workspace') openWorkspace()
    else navigate(view)
  }
  // 대시보드에서 다른 달을 보다가 누르면 캘린더·완료 업무도 그 달로 연다(2026-12-30).
  const openPeriod = (view: View, period?: string) => {
    const month = period && period !== 'all' ? period : undefined
    if (view === 'calendar' && month) setCursor(month === todayDate.slice(0, 7) ? todayDate : month + '-01')
    if (view === 'completed' && period) setDoneMonth(month ?? '')
    changeView(view)
  }
  const showMember = (id: number, period?: string) => { setAssignee(String(id)); openPeriod('calendar', period) }
  const openReports = onOpenReports ?? (() => changeView('reports'))
  const setFilter = (key: keyof typeof emptyFilters, value: string) => setFilters(current => ({ ...current, [key]: value }))

  async function writeTask(task: Task, source?: Task, target?: SaveTarget) {
    const original = taskSpace(source ?? task)
    const destination = target ?? original
    const moving = !!task.id && original !== destination
    const common = { title: task.title || task.company, startDate: task.start, dueDate: task.end, time: task.time || null,
      endTime: task.endTime || null,
      alerts: task.alerts, repeat: task.repeat, assigneeId: destination === 'team' || (task.id && !moving && managesTeam(task)) ? task.assigneeId : undefined }
    const payload = source ? common : { ...common, company: task.company || null, categories: task.categories,
      status: statusToApi[task.status], notes: task.notes, ...(task.id && { baseVersion: task.version }), ...(moving && { visibility: destination }),
      collaboratorIds: destination === 'personal' ? [] : (task.collaborators ?? []).map(person => person.id) }
    const saved = fromWork(await teamWrite<ApiWork>(source ? `${workPaths[destination]}/${source.id}/delivery` : task.id ? writePath(original, '/' + task.id) : workPaths[destination],
      task.id ? 'PUT' : 'POST', payload))
    if (moving) {
      const removeMoved = (items: Task[]) => items.filter(item => item.id !== saved.id)
      for (const [key, items] of listCache) {
        if (items.some(item => item.id === saved.id)) listCache.set(key, removeMoved(items))
      }
      setTasks(items => items && removeMoved(items))
      setViewCache(cache => Object.fromEntries(Object.entries(cache).map(([key, items]) => [key, removeMoved(items)])))
      refresh.current?.()
      return saved
    }
    return showSaved(saved, destination)
  }

  // 상태만 저장(PUT .../status): 칸반 이동과 완료 체크.
  async function writeStatus(task: Task, status: WorkStatus) {
    const space = taskSpace(task)
    const saved = fromWork(await teamWrite<ApiWork>(writePath(space, `/${task.id}/status`), 'PUT', { status: statusToApi[status] }))
    return showSaved(saved, space)
  }

  function showSaved(saved: Task, destination: SaveTarget) {
    if (!visibleHere(destination)) return saved
    const merge = (previous?: Task[]) => {
      const items = previous ?? []
      return items.some(item => item.id === saved.id) ? items.map(item => item.id === saved.id ? saved : item) : [...items, saved]
    }
    // 화면에 바로 반영한 뒤 refresh로 각 목록의 범위에 맞게 다시 읽습니다.
    if (destination === currentSpace) setTasks(merge)
    if (viewPath) setViewCache(cache => ({ ...cache, [viewPath]: merge(cache[viewPath]) }))
    refresh.current?.()
    return saved
  }

  async function save(task: Task, target?: SaveTarget) {
    const source = drawer?.source
    const saved = await writeTask(task, source, source ? undefined : target)
    if (task.id && target && target !== taskSpace(task)) {
      if (detailWorkId) openDetail(`${detailPaths[target]}/${saved.id}`)
      else {
        setDrawer(undefined)
        setFeedback(`공개 범위를 변경했습니다. 현재 범위는 '${visibilityLabels[target]}'입니다.`)
      }
      return
    }
    if (target && !task.id && !source && !visibleHere(target)) {
      const where = spaceLabels[target === 'company' ? 'team' : target]
      setDrawer(undefined)
      setFeedback(`${task.company || task.title} 업무를 ${where} 캘린더에 저장했습니다. 캘린더 위 '${where}' 버튼으로 볼 수 있습니다.`)
      return
    }
    if (detailWorkId) {
      setDetailTask(saved)
      setDetailVersion(value => value + 1)
      setFeedback('업무를 저장했습니다.')
      return
    }
    setCursor(task.start)
    // 목록에서 고친 뒤에도 찾은 결과를 그대로 둔다.
    if (currentView !== 'list') setSearch('')
    // 저장한 업무가 지금 고른 담당자 것이면 담당자 거르기는 그대로 둔다.
    if (assignee && !worksOn(saved, assignee)) setAssignee('')
    setFilters(emptyFilters)
    setDrawer(undefined)
    setFeedback((task.company || task.title) + ' 업무를 저장했습니다.')
  }

  const ownTeam = !!user?.teamId
  const saveTargets = (Object.keys(visibilityLabels) as SaveTarget[])
    .filter(value => value !== 'team' || ownTeam).map(value => ({ value, label: visibilityLabels[value] }))
  const spaceName = companySpace ? (teamName ? teamName + ' 캘린더' : '팀 캘린더') : personal ? '개인 캘린더' : (teamName ?? '팀 공간') + (viewOnly && !user?.isAdmin ? ' (조회)' : '')
  // 전체 상세 머리 아이콘: 첨부 파일·연계 회의(개수 표시, 누르면 작은 창).
  const detailTools = detailTask && <>
    <HeaderPopover icon={<Paperclip size={16} aria-hidden="true" />} label="첨부 파일" count={fileCount}>
      <WorkAttachments path={workPath + '/' + detailTask.id + '/attachments'} teamId={teamId} canEdit={canEdit(detailTask)} onCount={setFileCount} />
    </HeaderPopover>
    {currentSpace === 'team' && <HeaderPopover icon={<Users size={16} aria-hidden="true" />} label="연계 회의" count={meetingCount}>
      {(!teamId || teamId === user?.teamId || canViewMeetings(user)) && <LinkedMeetings workId={detailTask.id} teamId={teamId} onCount={setMeetingCount} />}
    </HeaderPopover>}
    <span className="sw-head-sep" aria-hidden="true" />
          </>
  const leaveDetail = () => goBack(() => navigate('calendar'))
  function renderTask(state: DrawerState, inline = false, headerTools?: ReactNode) {
    const task = state.task
    const scope = taskSpace(task ?? state.source)
    const path = workPaths[scope]
    const detailRoute = (id: string): WorkDetailLocation => `${detailPaths[scope]}/${id}${scope === 'team' && teamId ? '?team=' + teamId : ''}`
    const drawerKey = (task?.id ?? (state.source ? 'delivery-' + state.source.id : state.date)) + ':' + detailVersion
    return <TaskDrawer key={drawerKey} startEditing={editAfterReload === drawerKey} headerTools={headerTools}
      state={state} inline={inline} currentUserName={user?.name} dismiss={() => inline ? leaveDetail() : setDrawer(undefined)} save={save}
      targets={!task || (!viewOnly && user?.id === task.assigneeId) ? saveTargets : undefined} initialTarget={scope}
      historyPath={task && withTeam(path + '/' + task.id + '/history', scope === 'team' ? teamId : undefined)}
      reload={task ? async (reading = false) => {
        const fresh = fromWork(await teamGet<ApiWork>(withTeam(path + '/' + task.id, scope === 'team' ? teamId : undefined)))
        // '최신 내용 불러오기'를 눌렀을 때만 도는 비동기 처리라 렌더 중에 ref를 읽지 않는다(react-hooks/refs 오탐).
        // eslint-disable-next-line react-hooks/refs
        showSaved(fresh, scope)
        if (inline) setDetailTask(fresh)
        else setDrawer({ ...state, task: fresh })
        setEditAfterReload(reading ? undefined : task.id + ':' + (detailVersion + 1))
        setDetailVersion(value => value + 1)
      } : undefined}
      saveNotes={task && canEdit(task) ? async (notes, baseVersion) => {
        const saved = await teamWrite<Pick<ApiWork, 'notes' | 'version'>>(writePath(scope, `/${task.id}/notes`), 'PUT', { notes, baseVersion })
        const patchTask = (item: Task) => item.id === task.id && item.version === baseVersion
          ? { ...item, notes: saved.notes ?? '', version: saved.version } : item
        const patch = (items: Task[]) => items.map(patchTask)
        for (const [key, items] of listCache) if (items.some(item => item.id === task.id)) listCache.set(key, patch(items))
        setTasks(items => items && patch(items))
        setViewCache(cache => Object.fromEntries(Object.entries(cache).map(([key, items]) => [key, patch(items)])))
        setDetailTask(current => current && patchTask(current))
        setDrawer(current => current?.task ? { ...current, task: patchTask(current.task) } : current)
        return saved.version
      } : undefined}
      canEdit={!task || canEdit(task)} canManage={!task || canManage(task)} currentUserId={user?.id}
      members={isAdmin && task ? (canManage(task) && task.ownerTeamId === teamId ? members : [])
        : !viewOnly && (scope === 'team' || (task ? managesTeam(task) : !state.source)) && (!task || canManage(task)) ? members : []}
      openFull={task && !inline ? () => openDetail(detailRoute(task.id)) : undefined}
      openDelivery={inline || (isAdmin && task?.assigneeId !== user?.id) ? undefined : source => setDrawer({ source, date: todayDate })}
      openQuote={inline ? id => openDetail(detailRoute(String(id)))
        : id => void openQuote(String(id), scope)}
      remove={async id => {
        await teamWrite(writePath(scope, '/' + id), 'DELETE')
        // 휴지통(2026-12-22): 아래에 '되돌리기' 띠를 띄운다(상세 화면에서 지워 화면이 바뀌어도 남는다).
        noteTrashed(Number(id), task?.title ?? '업무')
            // 지운 업무가 돌아간 목록에 잠깐 남아 보이지 않게 목록 캐시에서도 뺀다.
        if (inline) { for (const [key, items] of listCache) listCache.set(key, items.filter(item => item.id !== id)); goBack(() => navigate('calendar')); return }
        setTasks(items => items?.filter(item => item.id !== id))
        setViewCache(cache => Object.fromEntries(Object.entries(cache).map(([path, items]) => [path, items.filter(item => item.id !== id)])))
        refresh.current?.()
        setDrawer(undefined)
        setFeedback('업무를 휴지통으로 옮겼습니다.')
      }} />
  }
  // 업무 탭(2026-12-15): 칸반과 오늘·지연·완료 업무 목록을 한 메뉴 안에서 오간다. 이번 주 현황은 대시보드 메뉴로 옮겼다(2026-12-17).
  const tabItems: { key: string; label: string; count?: number; danger?: boolean; current: boolean; go: () => void }[] = [
    { key: 'board', label: '보드', current: currentView === 'board', go: () => changeView('board') },
    { key: 'list', label: '목록', current: currentView === 'list', go: () => changeView('list') },
    { key: 'today', label: todayOpenLabel, count: todayOpen.length, current: currentView === 'today', go: () => changeView('today') },
    { key: 'overdue', label: '지연', count: overdue.length, danger: true, current: currentView === 'overdue', go: () => changeView('overdue') },
    { key: 'completed', label: '완료', current: currentView === 'completed', go: () => changeView('completed') },
    ...(user ? [{ key: 'notifications', label: '알림', count: notices.unread, danger: true, current: currentView === 'notifications', go: () => changeView('notifications') }] : []),
  ]
  const workTabs = <nav className="sw-work-tabs" aria-label="업무 보기">{tabItems.map(item =>
    <button type="button" key={item.key} aria-current={item.current ? 'page' : undefined} onClick={item.go}
      // 휴대폰처럼 탭 줄이 넘치면 고른 탭이 보이게 가로로 옮긴다(페이지는 움직이지 않음).
      ref={button => { const nav = button?.parentElement; if (button && nav && item.current && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = button.offsetLeft - (nav.clientWidth - button.offsetWidth) / 2 }}
      className={item.danger && item.count ? 'is-danger' : undefined}>{item.label}{!!item.count && <b>{item.count}</b>}</button>)}</nav>
  // 업무 목록 화면(오늘의 업무·알림 업무·지연·완료). 알림 화면에서는 ‘오늘 알림 업무’ 탭 안에 들어갑니다.
  // 알림(2026-12-17)도 업무 탭 하나로: 카드 안에서 '알림 센터 | 오늘 알림 업무'를 고른다.
  const workBody = <>
    {/* 불러오는 동안에는 0건으로 보이지 않게 loading을 넘깁니다(완료 업무는 고른 달 목록, 나머지는 이번 달 현황 목록). */}
    <WorkPage kind={currentView as WorkPageKind} title={labels[currentView as WorkPageKind]}
      tasks={currentView === 'completed' ? viewFiltered : groups[currentView as keyof typeof groups]}
      loading={currentView === 'completed' ? !viewTasks : !shownTasks} today={todayDate}
      month={doneMonth} setMonth={setDoneMonth} previousCount={previousDone}
      open={open} toggle={toggle} canEdit={canEdit} pendingId={pendingTask}
      create={viewOnly ? undefined : () => setDrawer({ date: todayDate })} navigate={changeView} />
  </>
  // 화면 제목 옆에는 설명 대신 지금 보고 있는 팀(공간) 이름만 둔다(2026-12-21 사용자 요청).
  const calendarPicker = <PickMenu name="캘린더 선택" className="sw-calendar-picker" items={calendars} label={companySpace ? teamName ?? '팀 캘린더' : personal ? '개인 캘린더' : teamName ?? '팀'} onPick={value => openCalendar?.(value)}
    current={personal ? 'personal' : companySpace ? teamId ? 'dept:' + teamId : 'company' : viewOnly && teamId ? 'team:' + teamId : 'team'} />
  const memberPicker = currentSpace === 'team' && <PickMenu name="담당자 선택" className="sw-calendar-who" current={assignee} onPick={setAssignee} items={[
    { value: '', name: '팀 전체', icon: Users }, ...(user ? [{ value: String(user.id), name: '내 업무', icon: UserRound }] : []),
    ...members.filter(member => member.id !== user?.id).map(member => ({ value: String(member.id), name: member.name.replace(/\s*\(.*\)$/, ''), group: '팀원' })),
  ]} />
  const spaceLabel = companySpace ? spaceName : personal ? '개인 캘린더' : teamName ?? '팀'
  const workPage = <><div className="sw-page-intro"><h1 className="sw-page-title">업무</h1><span>{spaceLabel}</span></div>
    <section className="sw-card sw-module sw-work-page">
      {/* 업무 탭은 카드 맨 위에 둔다(2026-12-17). */}
      {workTabs}
      {currentView === 'notifications' ? <NotificationPage notices={notices} taskCount={notifications.length} tasks={workBody} /> : workBody}
    </section></>

  return <KindContext.Provider value={teamKind}>
    <div className={`sw-system sw-system-workspace${portal ? ' sw-system-portal' : ''}${drawer ? ' sw-panel-open' : ''}`}>
      <Sidebar signedIn={!!user} personal={personal} teamName={companySpace ? spaceName : teamName} userName={user?.name} showClients={!companySpace} showDashboard={showDashboard}
        teams={teams} currentTeamId={personal ? ownTeamId : teamId ?? ownTeamId} ownTeamId={ownTeamId} selectTeam={id => { setMenu(false); selectTeam?.(id) }} orgAdmin={canOpenAdmin(user)}
        view={currentView} navigate={changeView}
        overdue={overdue.length} open={menu && !phone} close={() => setMenu(false)} />
      <div className="sw-shell">
        {/* 휴대폰 '전체'는 사이드바 서랍 대신 전체 화면(2026-12-22 사용자 결정 B안). */}
        {user && phone && menu && <MobileAllMenu user={user} view={currentView} navigate={changeView} close={() => setMenu(false)} logout={logout} openWork={openDetail}
          personal={personal} teamName={companySpace ? spaceName : teamName} teams={teams} currentTeamId={personal ? ownTeamId : teamId ?? ownTeamId} ownTeamId={ownTeamId}
          selectTeam={id => { setMenu(false); selectTeam?.(id) }} showClients={!companySpace} showDashboard={showDashboard} />}
        {user && <MobileTabBar view={currentView} navigate={changeView} openMenu={() => setMenu(value => !value)} menuOpen={menu} badge={overdue.length} />}
        <TopHeader portal={portal} view={currentView} navigate={changeView} openWorkspace={openWorkspace} search={search} setSearch={setSearch} searchable={searchViews.includes(currentView) && !detailWorkId}
          notices={notices} onMenu={() => setMenu(value => !value)} user={user} logout={logout} spaceName={spaceName} openWork={openDetail} picker={phone && currentView === 'calendar' && !detailWorkId ? calendarPicker : undefined}
          back={detailWorkId ? { run: leaveDetail, fallback: '캘린더로' } : onReportBack && { run: onReportBack, fallback: '목록' }} />
        {portal ? <PortalHome navigate={changeView} openWorkspace={openWorkspace} user={user} members={members} teamCount={teams?.length ?? 0} sales={sales} briefingRevision={briefingRevision}
          work={shownTasks} briefing={<>
            <span className="sr-only" role="status">{feedback}</span>
            {error && <p className="sw-error" role="alert">{error}</p>}
            {shownTasks ? <BottomWidgets today={todayOpen} notifications={notifications} overdue={overdue} open={open} toggle={toggle}
              navigate={changeView} canEdit={canEdit} pendingId={pendingTask} />
              : !error && <p role="status">브리핑을 불러오는 중입니다.</p>}
          </>} /> : <main className={'sw-workspace-main' + (currentView === 'calendar' && !detailWorkId ? ' sw-calendar-page' : '')}>
          <span className="sr-only" role="status">{feedback}</span>
          {error && <p className="sw-error" role="alert">{error}</p>}
          {(detailWorkId ? !detailTask : workViews && !shownTasks) && !error && <p role="status" className="sr-only">업무를 불러오는 중입니다…</p>}
          {viewOnly && currentView !== 'workspace' && <p className="sw-readonly-banner"><b>{isAdmin && workViews ? '관리자' : '읽기 전용'}</b>{teamName}을(를) 보고 있습니다.{isAdmin && workViews && ' 업무를 열어 수정·삭제할 수 있습니다.'}
            {ownTeamId && <button type="button" className="sw-secondary" onClick={() => selectTeam?.(ownTeamId)}>내 팀으로 돌아가기</button>}</p>}
          {/* 전체 상세(2026-12-17): 첨부 파일·연계 회의는 머리 오른쪽 아이콘(개수 표시)을 누르면 열리는 작은 창에서 다룬다. */}
          {detailWorkId && <div className="sw-page-intro sw-page-head-detail">
            <span className="sw-page-back"><BackButton onBack={leaveDetail} fallback="캘린더로" /></span>
            <h1 className="sw-page-title">업무 상세</h1><span>{spaceLabel}</span>
          </div>}
          {detailWorkId && detailTask && renderTask({ date: detailTask.start, task: detailTask }, true, detailTools)}
          {currentView === 'calendar' && !detailWorkId && <>
            <div className="sw-page-intro">
              <h1 className="sw-page-title">캘린더</h1>{!phone && calendarPicker}
            </div>
            {filterOpen && <form className="sw-card sw-search-panel" aria-label="상세 검색" onSubmit={event => event.preventDefault()}>
              {/* 2026-12-22 정리: 기간은 한 칸(시작 ~ 끝), 칸들은 같은 격자에 맞추고 결과 건수·초기화는 오른쪽 끝에 함께 둔다. */}
              <fieldset className="sw-search-period"><legend>기간</legend>
                <span><DateButton label="기간 시작" clearable value={filters.from} max={filters.to || undefined} from={filters.from} to={filters.to} onPick={value => setFilter('from', value)} />
                  <i aria-hidden="true">~</i>
                  <DateButton label="기간 끝" clearable value={filters.to} min={filters.from || undefined} from={filters.from} to={filters.to} onPick={value => setFilter('to', value)} /></span>
              </fieldset>
              <label>업체<input value={filters.company} placeholder="업체명 입력" onChange={event => setFilter('company', event.target.value)} /></label>
              <label>업무구분<select aria-label="업무구분" value={filters.category} onChange={event => setFilter('category', event.target.value)}>
                <option value="">전체</option>{categoryList.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
              </select></label>
              <label>상태<select aria-label="상태" value={filters.status} onChange={event => setFilter('status', event.target.value)}>
                <option value="">전체</option>{Object.values(statuses).map(value => <option key={value}>{value}</option>)}
              </select></label>
              <div className="sw-search-foot">
                <p className="sw-search-result" role="status" title={mode === 'month' ? `${monthStart} ~ ${monthEnd}` : `${grid.firstKey} ~ ${grid.lastKey}`}>
                  {/* 월 보기는 앞뒤 달 칸을 빼고 그 달 업무만 센다(2026-12-30 사용자 결정). */}
                  {mode === 'month' ? `${shownNumber}월 ` : ''}{filterCount > 0 ? '검색 결과' : mode === 'month' ? '업무' : '이 화면 업무'} <b>{(mode === 'month' ? viewFiltered.filter(task => overlaps(task, monthStart, monthEnd)) : viewFiltered).length}건</b></p>
                <button type="button" className="sw-search-icon" aria-label="검색 조건 초기화" title="초기화" disabled={filterCount === 0} onClick={() => { setFilters(emptyFilters); setAssignee('') }}><RotateCcw size={17} aria-hidden="true" /></button>
                {/* 닫아도 조건은 남고, 상세 검색 버튼의 숫자로 보인다(2026-12-30 사용자 요청). */}
                <button type="button" className="sw-search-icon" aria-label="상세 검색 닫기" title="닫기" onClick={() => { setFilterOpen(false); document.querySelector<HTMLElement>('.sw-filter-toggle')?.focus({ preventScroll: true }) }}><X size={18} aria-hidden="true" /></button>
              </div>
            </form>}
            {/* 업무 목록을 불러오는 중에도 새 업무 등록은 바로 열립니다(저장하면 목록에 추가되고 다시 읽음). */}
            <CalendarView space={currentSpace} tools={<>
              {memberPicker}
              <button type="button" className="sw-secondary sw-filter-toggle" aria-expanded={filterOpen} onClick={() => setFilterOpen(value => !value)}>
                <SlidersHorizontal size={15} />상세 검색{filterCount > 0 && <b>{filterCount}</b>}</button>
            </>} cursor={cursor} setCursor={setCursor} mode={mode} setMode={setMode} tasks={viewFiltered} open={open} today={todayDate} readOnly={viewOnly} create={date => {
              if (!viewOnly) setDrawer({ date })
            }} />
          </>}
          {currentView === 'board' && !detailWorkId && <>
            <div className="sw-page-intro">
              <h1 className="sw-page-title">업무</h1>
              <span>{spaceLabel}</span>
            </div>
            <section className="sw-card sw-board-page" aria-label="보드">
              {workTabs}
              <KanbanBoard loading={!viewTasks} tasks={kanbanTasks} today={todayDate} open={open} canEdit={canEdit} changeStatus={changeStatus} pendingId={pendingTask}
                groupable={!personal} myId={user?.id} openCompany={currentSpace === 'team' ? name => { setClientOpen(name); changeView('clients') } : undefined} head={modes => <>
                {/* 캘린더와 같은 도구 줄(2026-12-23): ‹ 월 › … 담당자·보기·추가 */}
                <header className="sw-calendar-tools">
                  <div className="sw-toolbar">
                    <div className="sw-period-nav">
                      <button type="button" onClick={() => setCursor(calendarStep(cursor, 'month', -1))} aria-label="이전 달" title="이전 달"><ChevronLeft size={20} /></button>
                      <h2>{shownYear}년 {shownNumber}월</h2>
                      <button type="button" onClick={() => setCursor(calendarStep(cursor, 'month', 1))} aria-label="다음 달" title="다음 달"><ChevronRight size={20} /></button>
                    </div>
                  </div>
                  <div className="sw-toolbar">
                    {modes}
                    {!viewOnly && <button className="sw-primary sw-create" type="button" aria-label="새 업무 등록" title="새 업무 등록" onClick={() => setDrawer({ date: currentMonth ? todayDate : cursor })}><Plus size={20} aria-hidden="true" /></button>}
                  </div>
                </header>
                {boardCompany && <p className="sw-board-focus" role="status"><b>{boardCompany}</b> 업무만 보는 중 · {shownNumber}월{currentMonth ? '과 밀린 업무' : ''}
                  <button type="button" className="sw-secondary" onClick={() => setBoardCompany(undefined)}>전체 보기</button></p>}
              </>} />
            </section>
          </>}
          {currentView === 'list' && !detailWorkId && <>
            <div className="sw-page-intro"><h1 className="sw-page-title">업무</h1><span>{spaceLabel}</span></div>
            <section className="sw-card sw-module sw-work-page" aria-label="업무 목록">
              {workTabs}
              <WorkList tasks={user ? viewTasks : undefined} today={todayDate} query={listQuery} setQuery={setListQuery} search={search} setSearch={setSearch}
                showAssignee={!personal} spaceLabel={spaceLabel} open={open} />
            </section>
          </>}
          {/* 휴대폰은 카드를 한 장씩 넘기는 모양(pinned)으로, 전사 권한이면 아래에 전사 현황 표. */}
          {currentView === 'dashboard' && showDashboard && phone && hasTeam && <>
            <h1 className="sr-only">대시보드</h1>
            <TeamDashboard embedded pinned="team" period={dashPeriod} setPeriod={setDashPeriod} teamId={teamId} teamName={teamName} hasTeam showCompany={false} navigate={openPeriod} openReports={openReports}
              openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)}
              showMember={showMember} openTeam={id => { selectTeam?.(id); changeView('dashboard') }} />
            {canViewAll(user) && <TeamDashboard embedded pinned="company" period={dashPeriod} setPeriod={setDashPeriod} teamId={teamId} teamName={teamName} hasTeam showCompany navigate={openPeriod} openReports={openReports}
              openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)}
              showMember={showMember} openTeam={id => { selectTeam?.(id); changeView('dashboard') }} />}
          </>}
          {currentView === 'dashboard' && showDashboard && !(phone && hasTeam) && <TeamDashboard teamId={teamId} teamName={teamName} hasTeam={hasTeam} showCompany={canViewAll(user)} navigate={openPeriod} openReports={openReports}
            openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)}
            showMember={showMember}
            openTeam={id => { selectTeam?.(id); changeView('dashboard') }} />}
          {currentView === 'clients' && <ClientsView teamName={spaceLabel} companies={companies?.path === companiesPath ? companies.rows : undefined} search={search} today={todayDate} loadHistory={loadHistory}
            openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)} openName={clientOpen} setOpenName={setClientOpen}
            showOnBoard={name => { setClientOpen(undefined); setBoardCompany(name); changeView('board') }} isAdmin={isAdmin} onChanged={() => refresh.current?.()} />}
          {currentView === 'reports' && !personal && reports}
          {currentView === 'workspace' && workspacePanel}
          {/* 설정도 다른 메뉴처럼 제목을 카드 밖에 둔다(2026-12-21 화면 머리 통일). 안의 칸들은 각자 카드다. */}
          {currentView === 'settings' && settingsPanel}
          {currentView in labels && workPage}
        </main>}
      </div>
      {drawer && renderTask(drawer)}
      {user && <TrashUndoBar />}
    </div>
  </KindContext.Provider>
}
