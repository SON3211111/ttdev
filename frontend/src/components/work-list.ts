import { categoryLabel } from './work-categories'
import { shiftDate, visibilityLabels, workCode, type Task } from './smartwork-data'
import type { SheetColumn } from './xlsx'

// 업무 목록 화면(2026-12-29)의 조건과 항목. 표와 엑셀이 같은 항목을 쓴다.
export type ListQuery = { from: string; to: string; category: string; status: string; assignee: string; columns: string[] }
export type ListColumn = SheetColumn & { key: string; value: (task: Task) => string }

const person = (name = '') => name.replace(/\s*\(.*\)$/u, '')
export const listColumns: ListColumn[] = [
  { key: 'code', name: '번호', width: 11, value: task => workCode(task.id) },
  { key: 'title', name: '업무명', width: 32, value: task => task.title || task.company },
  { key: 'company', name: '업체', width: 20, value: task => task.company },
  { key: 'category', name: '구분', width: 14, value: task => task.categories.map(categoryLabel).join(', ') },
  { key: 'status', name: '상태', width: 9, value: task => task.status },
  { key: 'start', name: '시작일', width: 12, date: true, value: task => task.start },
  { key: 'end', name: '마감일', width: 12, date: true, value: task => task.end },
  { key: 'time', name: '시간', width: 13, value: task => task.time ? task.time + (task.endTime ? '~' + task.endTime : '') : '' },
  { key: 'assignee', name: '담당자', width: 11, value: task => person(task.assigneeName) },
  { key: 'members', name: '멤버', width: 18, value: task => (task.collaborators ?? []).map(({ name }) => person(name)).join(', ') },
  { key: 'done', name: '완료일', width: 12, date: true, value: task => task.completedDate ?? '' },
  { key: 'visibility', name: '공개 범위', width: 10, value: task => visibilityLabels[task.companyVisible ? 'company' : task.ownerTeamId ? 'team' : 'personal'] },
  { key: 'creator', name: '등록자', width: 11, value: task => person(task.createdByName) },
  { key: 'notes', name: '내용', width: 40, value: task => task.notes },
]

const monthEnd = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10)
export const monthPeriod = (month: string) => ({ from: month + '-01', to: monthEnd(month) })
export const newListQuery = (today: string): ListQuery => ({ ...monthPeriod(today.slice(0, 7)), category: '', status: '', assignee: '',
  columns: ['title', 'company', 'category', 'status', 'start', 'end', 'assignee', 'done', 'notes'] })

// 서버는 한 번에 1년(366일)까지 읽는다. 한쪽을 고르면 다른 쪽을 그 안으로 맞춘다.
const longest = 365
export function movePeriod(query: ListQuery, side: 'from' | 'to', date: string): ListQuery {
  if (side === 'from') {
    const limit = shiftDate(date, longest)
    return { ...query, from: date, to: query.to < date ? monthEnd(date) : query.to > limit ? limit : query.to }
  }
  const limit = shiftDate(date, -longest)
  return { ...query, to: date, from: query.from > date ? date.slice(0, 8) + '01' : query.from < limit ? limit : query.from }
}
