import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Plus, SlidersHorizontal } from 'lucide-react'
import PortalHome from '../components/PortalHome'
import Sidebar from '../components/Sidebar'
import MobileTabBar from '../components/MobileTabBar'
import TopHeader from '../components/TopHeader'
import CalendarView, { type CalendarMode } from '../components/CalendarView'
import TaskDrawer, { type DrawerState, type SaveTarget } from '../components/TaskDrawer'
import WorkAttachments from '../components/WorkAttachments'
import LinkedMeetings from '../components/LinkedMeetings'
import BottomWidgets from '../components/BottomWidgets'
import { WorkPage, type WorkPageKind } from '../components/WorkPages'
import { getPreferences } from '../components/preferences'
import { ClientsView, type CompanyRow } from '../components/SmartworkViews'
import TeamDashboard from '../components/TeamDashboard'
import KanbanBoard from '../components/KanbanBoard'
import { NotificationPage } from '../components/NotificationCenter'
import { useNotifications } from '../components/notifications'
import { KindContext } from '../components/kind-context'
import { calendarGrid, calendarStep, categoriesByKind, categoryLabel, overdueDays, overlaps, reminderDue, seoulDate, shiftDate, visibilityLabels, type Task, type View, type Category, type WorkStatus, type WorkDetailLocation } from '../components/smartwork-data'
import { canViewAll, teamGet, teamWrite, withTeam, type Team, type TeamKind, type TeamUser } from '../api/team'
import { usePhone } from '../components/use-phone'
import { goBack } from '../navigation'
import './Smartwork.css'

const labels = { today: '오늘의 업무', notifications: '오늘 알림 업무', overdue: '지연 업무', completed: '완료 업무' }
const categories = {
  QUOTE: 'estimate', MEETING: 'meeting', DELIVERY: 'delivery', OTHER: 'etc', DEVELOP: 'develop', TEST: 'test', FIELD: 'field',
  PURCHASE: 'purchase', APPROVAL: 'approval', HR: 'hr', ACCOUNTING: 'accounting',
} as const
const statuses = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' } as const
type ApiWork = {
  companyVisible?: boolean
  id: number; category: keyof typeof categories; status: keyof typeof statuses; company: string | null
  startDate: string; dueDate: string; notes: string | null; alerts: string[]; repeat: string; time: string | null
  title: string; assigneeId: number; assigneeName: string; completedDate: string | null
  endTime: string | null; createdAt: string | null; createdByName: string
  sourceQuoteId: number | null
  version: string
}
function fromWork(row: ApiWork): Task {
  return { id: String(row.id), companyVisible: row.companyVisible, category: categories[row.category], status: statuses[row.status], company: row.company ?? '',
    start: row.startDate, end: row.dueDate, notes: row.notes ?? '', alerts: row.alerts, repeat: row.repeat,
    time: row.time ?? undefined, title: row.title, assigneeId: row.assigneeId, assigneeName: row.assigneeName,
    endTime: row.endTime ?? undefined, createdAt: row.createdAt ?? undefined, createdByName: row.createdByName,
    completedDate: row.completedDate ?? undefined, sourceQuoteId: row.sourceQuoteId ?? undefined, version: row.version }
}
const categoryToApi = Object.fromEntries(Object.entries(categories).map(([api, value]) => [value, api])) as Record<Category, string>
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
// teams·ownTeamId·selectTeam은 사이드바의 팀 공간 전환에 씁니다. teamKind는 업무 구분 선택지와 라벨, 업체 관리 메뉴 표시를 정합니다.
export default function Smartwork({ currentView, navigate, openWorkspace, switchWorkspace, user, members, logout, reports, personal = false, companySpace = false,
  teamName, teamId, teamKind = 'SALES', teams, ownTeamId, selectTeam, readOnly = false, workspacePanel, settingsPanel, detailWorkId, openDetail }: {
  currentView: View; navigate: (view: View) => void; openWorkspace: () => void; switchWorkspace: (space: SaveTarget) => void; user?: TeamUser | null
  members: { id: number; name: string }[]; logout: () => void; reports: ReactNode; personal?: boolean; companySpace?: boolean
  teamName?: string; teamId?: number; teamKind?: TeamKind; teams?: Team[]; ownTeamId?: number; selectTeam?: (id: number) => void; readOnly?: boolean
  workspacePanel?: ReactNode; settingsPanel?: ReactNode
  detailWorkId?: string; openDetail: (view: WorkDetailLocation) => void
}) {
  const [tasks, setTasks] = useState<Task[]>()
  // 화면별 목록을 경로(기간)마다 보관합니다. 지금 기간과 앞뒤 기간을 미리 읽어 두어, 달을 옮기면 기다리지 않고 바로 바뀝니다.
  const [viewCache, setViewCache] = useState<Record<string, Task[]>>({})
  const [companies, setCompanies] = useState<{ path: string; rows: CompanyRow[] }>()
  const [search, setSearch] = useState('')
  const [assignee, setAssignee] = useState('')
  const [filters, setFilters] = useState(emptyFilters)
  const [filterOpen, setFilterOpen] = useState(false)
  // 업체 관리 ↔ 칸반 연결(2026-12-15): 업체 관리에서 '칸반에서 보기'로 온 업체(칸반만 그 업체로 거름), 칸반 '업체 정보'로 열 업체 상세.
  const [boardCompany, setBoardCompany] = useState<string>()
  const [clientOpen, setClientOpen] = useState<string>()
  // '칸반에서 보기'로 오면 위의 이번 주 현황을 건너뛰고 거른 칸반으로 내려간다.
  useEffect(() => {
    if (currentView === 'board' && boardCompany) document.querySelector('.sw-board-page')?.scrollIntoView({ block: 'start' })
  }, [currentView, boardCompany])
  const [cursor, setCursor] = useState(seoulDate)
  // 처음 보기는 설정의 '캘린더 기본 보기'를 따릅니다.
  const [mode, setMode] = useState<CalendarMode>(() => getPreferences().calendarView)
  // 칸반 보드 페이지는 캘린더와 같은 달(커서)을 달 단위로 봅니다.
  const gridMode = currentView === 'board' ? 'month' : mode
  const [drawer, setDrawer] = useState<DrawerState>()
  const [detailTask, setDetailTask] = useState<Task>()
  const [detailVersion, setDetailVersion] = useState(0)
  const [menu, setMenu] = useState(false)
  // 휴대폰에서는 업무 현황 안의 칸반과 이번 주 현황을 위쪽 탭으로 하나씩 본다(아래로 길게 쌓지 않음).
  const phone = usePhone()
  const [boardTab, setBoardTab] = useState<'board' | 'stats' | 'company'>('board')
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
  const workspaceTeam = teamId ?? user?.teamId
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
  const listPath = withTeam(workPath + '?scope=summary', personal ? undefined : teamId)
  const calendarQuery = (from: string, to: string) => `from=${from}&to=${to}${currentSpace === 'team' ? '&includeCompany=1' : ''}`
  const viewQuery = currentView === 'calendar' || currentView === 'board' ? calendarQuery(grid.firstKey, grid.lastKey)
    : currentView === 'completed' ? 'completed=' + (doneMonth || 'all') : ''
  const pathOf = (query: string) => withTeam(workPath + '?' + query, personal ? undefined : teamId)
  const teamOfPath = personal ? undefined : teamId
  const companiesPath = currentView === 'clients' ? withTeam(workPath + '/companies', teamOfPath) : ''
  const loadHistory = useCallback((name: string, signal: AbortSignal) =>
    teamGet<ApiWork[]>(withTeam(workPath + '?scope=all&company=' + encodeURIComponent(name), teamOfPath), signal).then(rows => rows.map(fromWork)), [workPath, teamOfPath])
  const viewPath = viewQuery && pathOf(viewQuery)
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
  const otherPaths = otherBase ? [otherBase + '?scope=summary', ...(viewQuery && currentView !== 'calendar' ? [otherBase + '?' + viewQuery] : [])].join('|') : ''
  const refresh = useRef<() => void>(undefined)
  const sales = teamKind === 'SALES'
  // 대시보드는 팀 공간(내 팀 또는 관리자가 고른 팀)에 있습니다. 회사 관리자는 팀을 고르기 전에도 전사 현황을 봅니다.
  const hasTeam = !personal && !companySpace && !!(teamId ?? user?.teamId)
  // 대시보드는 업무 현황(칸반 보드) 위 '이번 주 현황'으로 합쳤습니다(2026-12-14). 따로 남은 대시보드 메뉴는 팀을 고르기 전 회사 관리자의 전사 현황뿐이고,
  // 팀 공간에서 예전 대시보드 주소로 오면 업무 현황으로 보냅니다.
  const showDashboard = !companySpace && !hasTeam && canViewAll(user)
  useEffect(() => { if (currentView === 'dashboard' && hasTeam) navigate('board') }, [currentView, hasTeam, navigate])
  const workViews = currentView === 'calendar' || currentView === 'board' || currentView === 'clients' || currentView in labels

  // 다른 팀원이 바꾼 업무가 보이도록 화면에 돌아올 때와 1분마다 다시 읽습니다.
  // 새 요청은 이전 요청을 취소하므로, 저장 직후 늦게 도착한 이전 목록이 저장 결과를 덮어쓰지 않습니다.
  useEffect(() => {
    if (!userId || detailWorkId || (currentSpace === 'team' && !workspaceTeam)) return
    let controller = new AbortController()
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
        setError('')
        if (companiesPath) teamGet<CompanyRow[]>(companiesPath, current.signal).then(rows => setCompanies({ path: companiesPath, rows: rows.map(row => ({ ...row,
          openCategories: row.openCategories.map(category => categories[category as unknown as keyof typeof categories]).filter(Boolean),
          categories: Object.fromEntries(Object.entries(row.categories ?? {}).map(([category, count]) => [categories[category as keyof typeof categories], count]).filter(([category]) => category)) })) })).catch(() => undefined)
        for (const path of otherPaths.split('|').filter(Boolean)) {
          teamGet<ApiWork[]>(path, current.signal).then(rows => listCache.set(userId + ':' + path, rows.map(fromWork))).catch(() => undefined)
        }
      }).catch(error => {
        if (!current.signal.aborted) setError(error.message)
      })
    }
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    refresh.current = load
    load()
    const timer = window.setInterval(onVisible, refreshInterval)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      controller.abort()
      refresh.current = undefined
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [userId, listPath, viewPath, prefetchKey, otherPaths, viewOnly, teamId, detailWorkId, currentSpace, workspaceTeam, companiesPath])

  useEffect(() => {
    if (!detailWorkId) return
    const controller = new AbortController()
    teamGet<ApiWork>(withTeam(workPath + '/' + detailWorkId, teamId), controller.signal)
      .then(row => setDetailTask(fromWork(row))).catch(error => {
        if (!controller.signal.aborted) setError(error.message)
      })
    return () => controller.abort()
  }, [detailWorkId, workPath, teamId])

  // 같은 화면 틀 안에서 메뉴(캘린더·워크스페이스·설정 등)를 옮길 때도 최신 업무를 다시 읽습니다.
  useEffect(() => {
    refresh.current?.()
  }, [currentView])

  // 상단 검색어와 상세 검색(기간·업체·구분·상태·담당자)을 함께 적용합니다. 기간은 업무 기간이 겹치는지로 판단합니다.
  const term = search.trim().toLowerCase()
  const company = filters.company.trim().toLowerCase()
  const matches = (task: Task) => (!assignee || String(task.assigneeId) === assignee)
    && [task.company, task.title ?? '', task.notes].some(value => value.toLowerCase().includes(term))
    && (!company || task.company.toLowerCase().includes(company))
    && (!filters.category || task.category === filters.category)
    && (!filters.status || task.status === filters.status)
    && (!filters.from || task.end >= filters.from) && (!filters.to || task.start <= filters.to)
  const filtered = (user ? shownTasks ?? [] : []).filter(matches)
  const viewFiltered = (user ? viewTasks ?? [] : []).filter(matches)
  const filterCount = Object.values(filters).filter(Boolean).length + (assignee ? 1 : 0)
  const today = filtered.filter(task => overlaps(task, todayDate)).sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
  const notifications = filtered.filter(task => reminderDue(task, todayDate))
  // 알림 센터(서버): 종 버튼·사이드바 알림 수는 안 읽은 알림 수입니다.
  const notices = useNotifications(!!user)
  const overdue = filtered.filter(task => overdueDays(task, todayDate) > 0)
  const completed = filtered.filter(task => task.status === '완료' && task.completedDate?.slice(0, 7) === todayDate.slice(0, 7))
  const weekEnd = shiftDate(todayDate, (7 - new Date(todayDate).getUTCDay()) % 7)
  // 사이드바 숫자와 오늘의 업무·알림 페이지는 이번 달 업무(scope=summary)만 셉니다. 지연 업무는 달과 상관없이 안 끝난 것 모두입니다(2026-12-11).
  // 캘린더 화면의 KPI는 캘린더에 보이는 달의 업무만 셉니다(달을 옮기면 숫자도 바뀜). 기한 초과 카드는 지연 업무 페이지와 같은 수입니다.
  // 이번 달이면 오늘·이번 주 기준, 다른 달이면 선택한 날짜(달을 옮기면 1일)와 그 주 기준입니다. 기한 초과·알림은 오늘 기준입니다.
  const shownMonth = cursor.slice(0, 7)
  const [shownYear, shownNumber] = shownMonth.split('-').map(Number)
  const monthStart = shownMonth + '-01', monthEnd = new Date(Date.UTC(shownYear, shownNumber, 0)).toISOString().slice(0, 10)
  const currentMonth = shownMonth === todayDate.slice(0, 7)
  const inMonth = (task: Task) => overlaps(task, monthStart, monthEnd) || (!!task.completedDate && task.completedDate >= monthStart && task.completedDate <= monthEnd)
  const monthTasks = viewFiltered.filter(inMonth)
  // 칸반: 보이는 달의 업무. 이번 달을 볼 때는 지난달 이전부터 밀린 미완료 업무도 함께(지연 업무와 같은 기준).
  const boardTasks = currentMonth ? [...monthTasks, ...overdue.filter(task => !monthTasks.some(item => item.id === task.id))] : monthTasks
  // 칸반 위 '이번 주 현황'을 다시 읽을 신호: 업무의 상태·마감·담당·완료일이 바뀌면(내가 옮겼거나 1분마다 다시 읽은 목록이 달라지면) 문자열이 바뀐다.
  const kanbanTasks = boardCompany ? boardTasks.filter(task => (task.company ?? '').trim() === boardCompany) : boardTasks
  const dashboardKey = boardTasks.map(task => `${task.id}:${task.status}:${task.end}:${task.assigneeId ?? ''}:${task.completedDate ?? ''}`).sort().join('|')
  const focusDay = currentMonth ? todayDate : cursor
  const focusWeek = currentMonth ? [todayDate, weekEnd] : [shiftDate(cursor, -new Date(cursor).getUTCDay()), shiftDate(cursor, 6 - new Date(cursor).getUTCDay())]
  const [, focusMonth, focusDate] = focusDay.split('-').map(Number)
  const dayTitle = currentMonth ? '오늘의 업무' : `${focusMonth}/${focusDate} 업무`
  const monthToday = monthTasks.filter(task => overlaps(task, focusDay))
  const kpis = [
    { name: dayTitle, count: monthToday.filter(task => task.status !== '완료').length, icon: CalendarDays, color: 'blue', onClick: () => currentMonth ? navigate('today') : setMode('day') },
    { name: currentMonth ? '이번 주 예정' : '선택 주 예정', count: monthTasks.filter(task => task.status !== '완료' && overlaps(task, focusWeek[0], focusWeek[1])).length,
      icon: CalendarCheck, color: 'green', onClick: () => { setCursor(focusDay); setMode('week') } },
    { name: '기한 초과', count: overdue.length, icon: CircleAlert, color: 'red', onClick: () => navigate('overdue') },
    { name: `완료 (${shownNumber}월)`, count: monthTasks.filter(task => task.status === '완료' && task.completedDate?.startsWith(shownMonth)).length,
      icon: CircleCheck, color: 'slate', onClick: () => { navigate('completed'); setDoneMonth(shownMonth) } },
  ]
  const groups = { today, notifications, overdue, completed }
  // 완료 업무의 지난달 대비: 이웃 달 목록을 미리 읽어 둔 캐시가 있을 때만 셉니다.
  const previousMonthTasks = currentView === 'completed' && doneMonth ? listCache.get(userId + ':' + pathOf('completed=' + monthStep(doneMonth, -1))) : undefined
  const previousDone = previousMonthTasks?.filter(matches).filter(task => task.status === '완료' && task.completedDate?.startsWith(monthStep(doneMonth, -1))).length
  const open = (task: Task) => setDrawer({ date: task.start, task })
  const taskSpace = (task?: Task): SaveTarget => task?.companyVisible ? 'company' : currentSpace
  // 같은 팀이면 누구나 팀 업무를 고칩니다(2026-12-11). 다른 팀 조회(viewOnly)는 관리자도 읽기 전용.
  const canEdit = (task: Task) => !viewOnly && (personal || taskSpace(task) === 'team' || user?.id === task.assigneeId)
  const visibleHere = (space: SaveTarget) => space === currentSpace || (space === 'company' && currentSpace === 'team' && (currentView === 'calendar' || currentView === 'board'))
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
    if (pendingTask || !canEdit(task) || task.status === status) return
    setPendingTask(task.id)
    try {
      await writeStatus(task, status)
      setFeedback(`${task.title || task.company} → ${status}`)
      setError('')
    } catch (error) {
      setError(error instanceof Error ? error.message : '상태를 변경하지 못했습니다.')
    } finally {
      setPendingTask(undefined)
    }
  }
  const changeView = (view: View) => {
    setDrawer(undefined)
    setMenu(false)
    navigate(view)
  }
  const setFilter = (key: keyof typeof emptyFilters, value: string) => setFilters(current => ({ ...current, [key]: value }))

  async function writeTask(task: Task, source?: Task, target?: SaveTarget) {
    const original = taskSpace(source ?? task)
    const destination = target ?? original
    const moving = !!task.id && original !== destination
    const path = workPaths[task.id ? original : destination]
    const common = { title: task.title || task.company, startDate: task.start, dueDate: task.end, time: task.time || null,
      endTime: task.endTime || null,
      alerts: task.alerts, repeat: task.repeat, assigneeId: destination === 'team' ? task.assigneeId : undefined }
    const payload = source ? common : { ...common, company: task.company || null, category: categoryToApi[task.category],
      status: statusToApi[task.status], notes: task.notes, ...(task.id && { baseVersion: task.version }), ...(moving && { visibility: destination }) }
    const saved = fromWork(await teamWrite<ApiWork>(source ? `${path}/${source.id}/delivery` : task.id ? path + '/' + task.id : path,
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
    const saved = fromWork(await teamWrite<ApiWork>(`${workPaths[space]}/${task.id}/status`, 'PUT', { status: statusToApi[status] }))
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
    setSearch('')
    setAssignee('')
    setFilters(emptyFilters)
    setDrawer(undefined)
    setFeedback((task.company || task.title) + ' 업무를 저장했습니다.')
  }

  const ownTeam = !!user?.teamId
  const saveTargets = (Object.keys(visibilityLabels) as SaveTarget[])
    .filter(value => value !== 'team' || ownTeam).map(value => ({ value, label: visibilityLabels[value] }))
  const spaceName = companySpace ? (teamName ? teamName + ' 캘린더' : '팀 캘린더') : personal ? '개인 캘린더' : (teamName ?? '팀 공간') + (viewOnly ? ' (조회)' : '')
  function renderTask(state: DrawerState, inline = false) {
    const task = state.task
    const scope = taskSpace(task ?? state.source)
    const path = workPaths[scope]
    const detailRoute = (id: string): WorkDetailLocation => `${detailPaths[scope]}/${id}${scope === 'team' && teamId ? '?team=' + teamId : ''}`
    return <TaskDrawer key={(task?.id ?? (state.source ? 'delivery-' + state.source.id : state.date)) + ':' + detailVersion}
      state={state} inline={inline} dismiss={() => inline ? goBack(() => navigate('calendar')) : setDrawer(undefined)} save={save}
      targets={!task || (!viewOnly && user?.id === task.assigneeId) ? saveTargets : undefined} initialTarget={scope}
      historyPath={task && withTeam(path + '/' + task.id + '/history', scope === 'team' ? teamId : undefined)}
      reload={task ? async () => {
        const fresh = fromWork(await teamGet<ApiWork>(withTeam(path + '/' + task.id, scope === 'team' ? teamId : undefined)))
        showSaved(fresh, scope)
        if (inline) setDetailTask(fresh)
        else setDrawer({ ...state, task: fresh })
        setDetailVersion(value => value + 1)
      } : undefined}
      saveNotes={task && canEdit(task) ? async (notes, baseVersion) => {
        const saved = await teamWrite<Pick<ApiWork, 'notes' | 'version'>>(path + '/' + task.id + '/notes', 'PUT', { notes, baseVersion })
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
      canEdit={!task || canEdit(task)} members={!viewOnly && (scope === 'team' || (!task && !state.source)) ? members : []}
      openFull={task && !inline ? () => openDetail(detailRoute(task.id)) : undefined}
      openDelivery={inline ? undefined : source => setDrawer({ source, date: todayDate })}
      openQuote={inline ? id => openDetail(detailRoute(String(id)))
        : id => { const quote = [...shownTasks ?? [], ...viewTasks ?? []].find(item => item.id === String(id)); if (quote) open(quote) }}
      remove={async id => {
        await teamWrite(path + '/' + id, 'DELETE')
        // 지운 업무가 돌아간 목록에 잠깐 남아 보이지 않게 목록 캐시에서도 뺀다.
        if (inline) { for (const [key, items] of listCache) listCache.set(key, items.filter(item => item.id !== id)); goBack(() => navigate('calendar')); return }
        setTasks(items => items?.filter(item => item.id !== id))
        setViewCache(cache => Object.fromEntries(Object.entries(cache).map(([path, items]) => [path, items.filter(item => item.id !== id)])))
        refresh.current?.()
        setDrawer(undefined)
        setFeedback('업무를 삭제했습니다.')
      }} />
  }
  // 업무 현황 탭(2026-12-15): 칸반과 오늘·지연·완료 업무 목록을 한 메뉴 안에서 오간다.
  // 휴대폰 팀 공간에서는 칸반과 '이번 주 현황'(전사 권한이면 '전사')도 같은 탭 줄에 둔다(두 줄 탭이 겹치지 않게).
  const boardSplit = phone && hasTeam
  const tabItems: { key: string; label: string; count?: number; danger?: boolean; current: boolean; go: () => void }[] = [
    { key: 'board', label: '칸반', current: currentView === 'board' && (!boardSplit || boardTab === 'board'), go: () => { setBoardTab('board'); changeView('board') } },
    ...(boardSplit ? [{ key: 'stats', label: '이번 주', current: currentView === 'board' && boardTab === 'stats', go: () => { setBoardTab('stats'); changeView('board') } },
      ...(canViewAll(user) ? [{ key: 'company', label: '전사', current: currentView === 'board' && boardTab === 'company', go: () => { setBoardTab('company'); changeView('board') } }] : [])] : []),
    { key: 'today', label: '오늘', count: today.length, current: currentView === 'today', go: () => changeView('today') },
    { key: 'overdue', label: '지연', count: overdue.length, danger: true, current: currentView === 'overdue', go: () => changeView('overdue') },
    { key: 'completed', label: '완료', current: currentView === 'completed', go: () => changeView('completed') },
  ]
  const workTabs = <nav className="sw-work-tabs" aria-label="업무 현황 보기">{tabItems.map(item =>
    <button type="button" key={item.key} aria-current={item.current ? 'page' : undefined} onClick={item.go}
      className={item.danger && item.count ? 'is-danger' : undefined}>{item.label}{!!item.count && <b>{item.count}</b>}</button>)}</nav>
  // 업무 목록 화면(오늘의 업무·알림 업무·지연·완료). 알림 화면에서는 ‘오늘 알림 업무’ 탭 안에 들어갑니다.
  const workPage = <>{currentView !== 'notifications' && <><div className="sw-page-intro"><h1 className="sw-page-title">업무 현황</h1><span>{companySpace ? spaceName : personal ? '개인 캘린더' : teamName ?? '팀'}</span></div>{workTabs}</>}<section className="sw-card sw-module sw-work-page">
    {/* 불러오는 동안에는 0건으로 보이지 않게 loading을 넘깁니다(완료 업무는 고른 달 목록, 나머지는 이번 달 현황 목록). */}
    <WorkPage kind={currentView as WorkPageKind} title={labels[currentView as WorkPageKind]}
      tasks={currentView === 'completed' ? viewFiltered : groups[currentView as keyof typeof groups]}
      loading={currentView === 'completed' ? !viewTasks : !shownTasks} today={todayDate}
      month={doneMonth} setMonth={setDoneMonth} previousCount={previousDone}
      open={open} toggle={toggle} canEdit={canEdit} pendingId={pendingTask}
      create={viewOnly ? undefined : () => setDrawer({ date: todayDate })} navigate={changeView} />
  </section></>

  return <KindContext.Provider value={teamKind}>
    <div className={`sw-system ${portal ? 'sw-system-portal' : 'sw-system-workspace'}${drawer ? ' sw-panel-open' : ''}`}>
      {(!portal || menu) && <Sidebar personal={personal} teamName={companySpace ? spaceName : teamName} userName={user?.name} showClients={sales && !companySpace} showDashboard={showDashboard}
        teams={teams} currentTeamId={personal ? ownTeamId : teamId ?? ownTeamId} ownTeamId={ownTeamId} selectTeam={id => { setMenu(false); selectTeam?.(id) }}
        view={currentView} navigate={changeView}
        overdue={overdue.length} open={menu} close={() => setMenu(false)} />}
      <div className="sw-shell">
        {user && <MobileTabBar view={currentView} navigate={changeView} openMenu={() => setMenu(value => !value)} menuOpen={menu} badge={overdue.length} />}
        <TopHeader portal={portal} view={currentView} navigate={changeView} openWorkspace={openWorkspace} search={search} setSearch={setSearch}
          notices={notices} onMenu={() => setMenu(value => !value)} user={user} logout={logout} spaceName={spaceName} />
        {portal ? <PortalHome navigate={changeView} openWorkspace={openWorkspace} user={user} members={members} teamCount={teams?.length ?? 0} sales={sales}
          work={shownTasks} briefing={<>
            <span className="sr-only" role="status">{feedback}</span>
            {error && <p className="sw-error" role="alert">{error}</p>}
            {shownTasks ? <BottomWidgets today={today} notifications={notifications} overdue={overdue} open={open} toggle={toggle}
              navigate={changeView} canEdit={canEdit} pendingId={pendingTask} />
              : !error && <p role="status">브리핑을 불러오는 중입니다.</p>}
          </>} /> : <main className={'sw-workspace-main' + (currentView === 'calendar' && !detailWorkId ? ' sw-calendar-page' : '')}>
          <span className="sr-only" role="status">{feedback}</span>
          {error && <p className="sw-error" role="alert">{error}</p>}
          {(detailWorkId ? !detailTask : workViews && !shownTasks) && !error && <p role="status" className="sr-only">업무를 불러오는 중입니다…</p>}
          {viewOnly && currentView !== 'workspace' && <p className="sw-readonly-banner"><b>읽기 전용</b>{teamName}을(를) 보고 있습니다.
            {ownTeamId && <button type="button" className="sw-secondary" onClick={() => selectTeam?.(ownTeamId)}>내 팀으로 돌아가기</button>}</p>}
          {detailWorkId && (detailTask ? <>
            {renderTask({ date: detailTask.start, task: detailTask }, true)}
            <div className="sw-detail-extras">
              <WorkAttachments path={workPath + '/' + detailTask.id + '/attachments'} teamId={teamId} canEdit={canEdit(detailTask)} />
              {currentSpace === 'team' && <LinkedMeetings workId={detailTask.id} teamId={teamId} />}
            </div>
          </>
            : <button type="button" className="sw-secondary" onClick={() => goBack(() => navigate('calendar'))}>돌아가기</button>)}
          {currentView === 'calendar' && !detailWorkId && <>
            <div className="sw-page-intro">{companySpace ? <><h1 className="sw-page-title">{spaceName}</h1><span>전체 공개 업무 · {todayDate}</span></>
              : personal ? <><h1 className="sw-page-title">개인 캘린더</h1><span>{user?.name}님만 보는 업무 캘린더 · {todayDate}</span></>
              : <><h1 className="sw-page-title">{sales ? '영업 캘린더' : '업무 캘린더'}</h1><span>{teamName ?? '팀 워크스페이스'} · {todayDate}</span></>}
              {currentSpace === 'team' && <label className="sw-assignee-filter">담당자 <select aria-label="담당자" value={assignee} onChange={event => setAssignee(event.target.value)}>
                <option value="">팀 전체</option>{user && <option value={user.id}>내 업무</option>}
                {members.filter(member => member.id !== user?.id).map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
              </select></label>}
              <button type="button" className="sw-secondary sw-filter-toggle" aria-expanded={filterOpen} onClick={() => setFilterOpen(value => !value)}>
                <SlidersHorizontal size={15} />상세 검색{filterCount > 0 && <b>{filterCount}</b>}</button>
            </div>
            {filterOpen && <form className="sw-card sw-search-panel" aria-label="상세 검색" onSubmit={event => event.preventDefault()}>
              <label>기간 시작<input type="date" value={filters.from} onChange={event => setFilter('from', event.target.value)} /></label>
              <label>기간 끝<input type="date" value={filters.to} onChange={event => setFilter('to', event.target.value)} /></label>
              <label>업체<input value={filters.company} placeholder="업체명" onChange={event => setFilter('company', event.target.value)} /></label>
              <label>업무구분<select aria-label="업무구분" value={filters.category} onChange={event => setFilter('category', event.target.value)}>
                <option value="">전체</option>{categoriesByKind[teamKind].map(value => <option key={value} value={value}>{categoryLabel(value, teamKind)}</option>)}
              </select></label>
              <label>상태<select aria-label="상태" value={filters.status} onChange={event => setFilter('status', event.target.value)}>
                <option value="">전체</option>{Object.values(statuses).map(value => <option key={value}>{value}</option>)}
              </select></label>
              <button type="button" className="sw-secondary" onClick={() => { setFilters(emptyFilters); setAssignee('') }}>초기화</button>
              <p className="sw-search-result" role="status">캘린더 기간({grid.firstKey} ~ {grid.lastKey}) 검색 결과 {viewFiltered.length}건</p>
            </form>}
            <div className="sw-kpis">{kpis.map(({ name, count, icon: Icon, color, onClick }) => <button type="button" className="sw-card sw-stat" key={name} onClick={onClick}>
              <span className={`sw-stat-icon sw-stat-${color}`}><Icon size={21} /></span>
              <span><span className="sw-stat-label">{name}</span><strong>{count}<small>건</small></strong><span className="sw-stat-link">자세히 보기 ›</span></span>
            </button>)}</div>
            {/* 업무 목록을 불러오는 중에도 새 업무 등록은 바로 열립니다(저장하면 목록에 추가되고 다시 읽음). */}
            <CalendarView space={{ current: currentSpace, switchTo: space => { if (space !== currentSpace) switchWorkspace(space) } }} cursor={cursor} setCursor={setCursor} mode={mode} setMode={setMode} tasks={viewFiltered} open={open} today={todayDate} readOnly={viewOnly} create={date => {
              if (!viewOnly) setDrawer({ date })
            }} />
          </>}
          {currentView === 'board' && !detailWorkId && <>
            <div className="sw-page-intro">
              <h1 className="sw-page-title">업무 현황</h1>
              <span>{companySpace ? spaceName : personal ? '개인 캘린더' : teamName ?? '팀'} · 상태를 바꾸려면 카드를 다른 칸으로 끌거나 ‹ › 버튼</span>
              {currentSpace === 'team' && <label className="sw-assignee-filter">담당자 <select aria-label="담당자" value={assignee} onChange={event => setAssignee(event.target.value)}>
                <option value="">팀 전체</option>{user && <option value={user.id}>내 업무</option>}
                {members.filter(member => member.id !== user?.id).map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
              </select></label>}
            </div>
            {workTabs}
            {hasTeam && (!phone || boardTab !== 'board') && <TeamDashboard key={phone ? boardTab : 'all'} embedded pinned={!phone ? undefined : boardTab === 'company' ? 'company' : 'team'} refreshKey={dashboardKey} teamId={teamId} teamName={teamName} hasTeam showCompany={canViewAll(user)} navigate={changeView}
              openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)}
              showMember={id => { setAssignee(String(id)); changeView('calendar') }}
              openTeam={id => { selectTeam?.(id); changeView('board') }} />}
            {(!phone || !hasTeam || boardTab === 'board') && <section className="sw-card sw-board-page" aria-label="칸반">
              <header className="sw-calendar-tools">
                <div className="sw-toolbar">
                  <button className="sw-secondary" type="button" onClick={() => setCursor(todayDate)}>이번 달</button>
                  <div className="sw-period-nav">
                    <button type="button" onClick={() => setCursor(calendarStep(cursor, 'month', -1))} aria-label="이전 달"><ChevronLeft size={18} /></button>
                    <button type="button" onClick={() => setCursor(calendarStep(cursor, 'month', 1))} aria-label="다음 달"><ChevronRight size={18} /></button>
                  </div>
                  <h2>{shownYear}년 {shownNumber}월</h2>
                  {currentMonth && <small className="sw-board-note">지난달 이전부터 밀린 미완료 업무도 함께 보입니다</small>}
                </div>
                {!viewOnly && <button className="sw-primary sw-create" type="button" onClick={() => setDrawer({ date: currentMonth ? todayDate : cursor })}><Plus size={16} /><span>새 업무 등록</span></button>}
              </header>
              {boardCompany && <p className="sw-board-focus" role="status"><b>{boardCompany}</b> 업무만 보는 중 · {shownNumber}월{currentMonth ? '과 밀린 업무' : ''}
                <button type="button" className="sw-secondary" onClick={() => setBoardCompany(undefined)}>전체 보기</button></p>}
              {viewTasks ? <KanbanBoard tasks={kanbanTasks} today={todayDate} open={open} canEdit={canEdit} changeStatus={changeStatus} pendingId={pendingTask}
                groupable={!personal} myId={user?.id} openCompany={sales && currentSpace === 'team' ? name => { setClientOpen(name); changeView('clients') } : undefined} />
                : <p className="sw-empty" role="status">업무를 불러오는 중…</p>}
            </section>}
          </>}
          {currentView === 'dashboard' && showDashboard && <TeamDashboard teamId={teamId} teamName={teamName} hasTeam={hasTeam} showCompany={canViewAll(user)} navigate={changeView}
            openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)}
            showMember={id => { setAssignee(String(id)); changeView('calendar') }}
            openTeam={id => { selectTeam?.(id); changeView('board') }} />}
          {currentView === 'clients' && sales && <ClientsView companies={companies?.path === companiesPath ? companies.rows : undefined} search={search} today={todayDate} loadHistory={loadHistory}
            openWork={id => openDetail(`work/${id}${teamId ? '?team=' + teamId : ''}`)} openName={clientOpen} setOpenName={setClientOpen}
            showOnBoard={name => { setClientOpen(undefined); setBoardCompany(name); setBoardTab('board'); changeView('board') }} />}
          {currentView === 'reports' && !personal && reports}
          {currentView === 'workspace' && workspacePanel}
          {currentView === 'settings' && <section className="sw-card sw-module">{settingsPanel}</section>}
          {currentView in labels && (currentView === 'notifications' ? <NotificationPage notices={notices} taskCount={notifications.length} tasks={workPage} /> : workPage)}
        </main>}
      </div>
      {drawer && renderTask(drawer)}
    </div>
  </KindContext.Provider>
}
