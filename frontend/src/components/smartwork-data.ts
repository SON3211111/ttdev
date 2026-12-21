export type Category = 'estimate' | 'meeting' | 'delivery' | 'etc' | 'develop' | 'test' | 'field' | 'purchase' | 'approval' | 'hr' | 'accounting'
export type WorkStatus = '대기' | '진행 중' | '완료'
export const visibilityLabels = { personal: '개인', team: '팀원', company: '전체' }
export const todayOpenLabel = '오늘 미완료 업무'
export type Task = {
  companyVisible?: boolean
  id: string; category: Category; categories: Category[]; company: string; start: string; end: string; notes: string
  alerts: string[]; repeat: string; status: WorkStatus; time?: string; title?: string
  assigneeId?: number; assigneeName?: string; completedDate?: string
  endTime?: string; createdAt?: string; createdByName?: string
  sourceQuoteId?: number
  version?: string
  // 협업자(2026-12-21): 사람 단위. 협업자의 팀 캘린더에도 같은 업무 1개가 보이고, 협업자도 수정할 수 있다(삭제·담당 변경은 주담당자만).
  collaborators?: Person[]
}
// 캘린더·칸반의 협업 표시 문구: '협업 · 김철수(솔루션개발 2팀), 이영희'.
export const collabText = (task: Task) => task.collaborators?.length
  ? '멤버 · ' + task.collaborators.map(person => person.name.replace(/\s*\(.*\)$/u, '') + (person.teamName ? `(${person.teamName})` : '')).join(', ') : ''
export type Person = { id: number; name: string; teamId?: number | null; teamName?: string | null; title?: string | null }
export type View = 'portal' | 'dashboard' | 'calendar' | 'board' | 'clients' | 'reports' | 'settings' | 'today' | 'notifications' | 'overdue' | 'completed' | 'workspace'
// 업무 현황 메뉴에 묶인 화면(칸반 + 오늘·지연·완료 업무 탭, 2026-12-15).
export const workTabViews: readonly View[] = ['board', 'today', 'overdue', 'completed', 'notifications']
export const smartViews = new Set<string>(['portal', 'dashboard', 'calendar', 'board', 'clients', 'reports', 'settings', 'today', 'notifications', 'overdue', 'completed', 'workspace'])
export const workDetailRoute = /^(work|personal-work|company-work)\/(\d+)(?:\?team=(\d+))?$/
export type WorkDetailLocation = `work/${string}` | `personal-work/${string}` | `company-work/${string}`
export const reportDetailRoute = /^team-reports\?kind=(daily|weekly|personal)&date=(\d{4}-\d{2}-\d{2})(?:&team=(\d+))?$/
export const workCode = (id: string) => 'TSK-' + id.padStart(4, '0')
// 업무 구분(2026-12-17 통합): 팀 유형과 상관없이 모두 같은 목록에서 여러 개 고른다.
// Task.category는 처음 고른 대표(캘린더 색), Task.categories는 고른 순서대로 전부(집계·검색에 모두 포함).
export const allCategories: Category[] = ['estimate', 'delivery', 'meeting', 'develop', 'test', 'field', 'purchase', 'approval', 'hr', 'accounting', 'etc']
// 업무 등록 화면에서 구분을 찾기 쉽게 묶어 보여 주는 단위(고를 수 있는 범위는 팀과 상관없이 전부).
export const categoryGroups: { label: string; items: Category[] }[] = [
  { label: '영업', items: ['estimate', 'delivery'] },
  { label: '개발·기술', items: ['develop', 'test', 'field'] },
  { label: '지원', items: ['purchase', 'approval', 'hr', 'accounting'] },
  { label: '공통', items: ['meeting', 'etc'] },
]
const labels: Record<Category, string> = {
  estimate: '견적', meeting: '회의·협의', delivery: '납품', etc: '기타', develop: '개발', test: '테스트', field: '현장지원',
  purchase: '구매', approval: '결재', hr: '인사', accounting: '회계',
}
export function categoryLabel(category: Category) {
  return labels[category]
}
// 알림 시점과 시작일 기준 며칠 전인지. 90일 전은 3개월 뒤 견적 같은 장기 일정용입니다.
export const alertOffsets: Record<string, number> = { '90일 전': 90, '30일 전': 30, '7일 전': 7, '3일 전': 3, '1일 전': 1, '당일': 0 }
export const alertOptions = Object.keys(alertOffsets)

export const seoulDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())

export function dateKey(date: Date) {
  return date.toISOString().slice(0, 10)
}
export function shiftDate(value: string, days: number) {
  const date = new Date(value)
  date.setUTCDate(date.getUTCDate() + days)
  return dateKey(date)
}
// 캘린더 화면에 보이는 칸: 월 보기는 그 달 1일이 든 주 일요일부터 말일이 든 주 토요일까지, 주 보기는 일~토, 일 보기는 하루입니다.
export function calendarGrid(cursor: string, mode: 'month' | 'week' | 'day') {
  const [year, month] = cursor.split('-').map(Number)
  const first = new Date(Date.UTC(year, month - 1, 1))
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const firstKey = mode === 'month' ? shiftDate(dateKey(first), -first.getUTCDay())
    : mode === 'week' ? shiftDate(cursor, -new Date(cursor).getUTCDay()) : cursor
  const count = mode === 'month' ? Math.ceil((length + first.getUTCDay()) / 7) * 7 : mode === 'week' ? 7 : 1
  return { year, month, first, firstKey, count, lastKey: shiftDate(firstKey, count - 1) }
}
// 캘린더의 이전(-1)·다음(1) 기간으로 옮긴 커서입니다. 월 보기는 그 달 1일, 주·일 보기는 7일·1일씩 옮깁니다.
export function calendarStep(cursor: string, mode: 'month' | 'week' | 'day', direction: number) {
  const { year, month, count } = calendarGrid(cursor, mode)
  return mode === 'month' ? dateKey(new Date(Date.UTC(year, month - 1 + direction, 1))) : shiftDate(cursor, direction * count)
}
export function overlaps(task: Task, start: string, end = start) {
  return task.start <= end && task.end >= start
}
export function overdueDays(task: Task, today = seoulDate()) {
  if (task.status === '완료') return 0
  return Math.max(0, Math.round((Date.parse(today) - Date.parse(task.end)) / 86_400_000))
}

export function reminderDue(task: Task, today: string) {
  if (task.status === '완료' || task.end < today) return false
  return task.alerts.some(alert => {
    const trigger = shiftDate(task.start, -(alertOffsets[alert] ?? 0))
    const days = Math.round((Date.parse(today) - Date.parse(trigger)) / 86_400_000)
    return days === 0 || (days > 0 && (task.repeat === '매일' || (task.repeat === '매주' && days % 7 === 0)))
  })
}

// 한 줄 미리보기(목록·위젯)용: 서식 기호를 뺀 글자만 남깁니다.
export function plainMemo(text: string) {
  return text.replace(/```/gu, '').replace(/^\s*(?:#{1,3}|[-*](?:\s+\[[ xX]\])?|\d+[.)]|>)\s+/gmu, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gu, '$1').replace(/(\*\*|~~|`)(.+?)\1/gu, '$2').replace(/\*([^*\s][^*\n]*)\*/gu, '$1')
    .replace(/\s*\n\s*/gu, ' ').trim()
}
