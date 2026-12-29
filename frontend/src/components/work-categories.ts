// 업무구분 목록(2026-12-29): 이름·색·묶음은 서버의 work_categories 표에서 읽는다. 추가·수정·삭제는 관리 > 업무관리.
// 화면 어디서나 코드(예: QUOTE)로 이름과 색을 찾도록 한 곳에 두고, 바뀌면 useWorkCategories를 쓰는 화면이 다시 그려진다.
import { useSyncExternalStore, type CSSProperties } from 'react'
import { teamGet, type TeamKind } from '../api/team'

export type Category = string
export type WorkCategory = { code: Category; name: string; color: string; groupName: string; sortOrder: number; defaultKinds: TeamKind[]; isSystem: boolean }

let items: WorkCategory[] = []
let loading: Promise<void> | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const workCategories = () => items
export const useWorkCategories = () => useSyncExternalStore(subscribe, workCategories)

export function loadWorkCategories() {
  loading ??= teamGet<WorkCategory[]>('categories').then(next => {
    if (JSON.stringify(next) === JSON.stringify(items)) return
    items = next
    listeners.forEach(listener => listener())
  }).finally(() => { loading = undefined })
  return loading
}

const find = (code: Category) => items.find(item => item.code === code)
export const knownCategory = (code: Category) => !!find(code)
export const categoryLabel = (code: Category) => find(code)?.name ?? code
// 색은 CSS 변수 --cat 하나로 넘긴다(캘린더 막대, 날짜 창 띠, 배지 점, 도넛).
export const categoryStyle = (code: Category) => ({ '--cat': find(code)?.color ?? '#8f959c' }) as CSSProperties

// 밝은 색 바탕에는 어두운 글자를 쓴다(WCAG 상대 휘도 기준).
export function isLightCategory(code: Category) {
  const color = find(code)?.color
  if (!color) return false
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.42
}

// 새 업무에 처음 켜 둘 구분. '기타(OTHER)'는 삭제할 수 없는 기본 구분이라 늘 있다.
export const defaultCategory = (kind: TeamKind): Category => items.find(item => item.defaultKinds.includes(kind))?.code ?? 'OTHER'

// 구분 고르기 묶음: 내 팀 유형의 처음 구분이 든 묶음을 맨 위에, '기타'가 든 묶음을 맨 아래에 둔다.
export function categoryGroups(kind: TeamKind) {
  const groups = new Map<string, Category[]>()
  for (const { groupName, code } of items) groups.set(groupName, [...groups.get(groupName) ?? [], code])
  const own = defaultCategory(kind)
  const rank = (codes: Category[]) => codes.includes('OTHER') ? 2 : codes.includes(own) ? 0 : 1
  return [...groups].map(([label, codes]) => ({ label, items: codes })).sort((a, b) => rank(a.items) - rank(b.items))
}
