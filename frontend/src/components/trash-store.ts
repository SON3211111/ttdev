// 휴지통 공용 상태(2026-12-22): 업무 상세(전체 화면)에서 지우면 화면이 바뀌며 컴포넌트가 새로 만들어지므로 모듈에 둔다.
// version: 휴지통 건수를 다시 셀 때 올린다. last: 방금 지운 업무(되돌리기 띠, 8초 뒤 사라짐). notice: 띠에 잠깐 보이는 결과 문구.
// openRequest: 띠의 '휴지통 보기'가 휴지통 팝업을 열어 달라고 남기는 표시(팝업이 열리면 지운다).
import { useSyncExternalStore } from 'react'

type Trashed = { id: number; title: string }
type TrashState = { version: number; last: Trashed | null; notice: string; openRequest: boolean }

let state: TrashState = { version: 0, last: null, notice: '', openRequest: false }
const listeners = new Set<() => void>()
let lastTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined

export function updateTrash(next: Partial<TrashState>) {
  state = { ...state, ...next }
  listeners.forEach(listener => listener())
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useTrashState = () => useSyncExternalStore(subscribe, () => state)
export const trashState = () => state

export const UNDO_MS = 8000
// 업무를 휴지통으로 옮긴 직후 부른다: 되돌리기 띠를 8초 띄우고 휴지통 건수를 다시 센다.
export function noteTrashed(id: number, title: string) {
  clearTimeout(lastTimer)
  updateTrash({ version: state.version + 1, last: { id, title }, notice: '' })
  lastTimer = setTimeout(() => { if (state.last?.id === id) updateTrash({ last: null }) }, UNDO_MS)
}
export const trashChanged = () => updateTrash({ version: state.version + 1 })
export function showTrashNotice(notice: string) {
  clearTimeout(noticeTimer)
  updateTrash({ last: null, notice })
  noticeTimer = setTimeout(() => updateTrash({ notice: '' }), 3000)
}
