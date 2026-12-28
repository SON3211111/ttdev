// 앱 안 '뒤로'(2026-12-15). 앱 안에서 넘어온 화면이면 브라우저 뒤로가기로 직전 화면(칸반·오늘·업무·회의록 등)에 돌아가고,
// 링크를 붙여 넣거나 새로 열어 돌아갈 화면이 없으면 fallback(목록·캘린더)으로 간다.
// 표시는 history.state.inApp: App.navigate가 붙이고, 일반 링크(<a href="#...">)로 생긴 화면은 hashchange에서 붙인다.
import type { SettingsSection } from './components/settings-section'

// 주소에 나오지 않는 화면 상태: 관리자가 고른 팀, 보고서 종류, 설정의 부분. 기록마다 함께 적어 뒤로 가면 그때 화면이 그대로 나온다(2026-12-28).
export type Place = { team?: number; report?: 'daily' | 'weekly' | 'personal'; section?: SettingsSection }
type NavState = { inApp?: boolean; overlay?: boolean; place?: Place } | null

export const inAppState = { inApp: true }

export const samePlace = (a: Place, b: Place) => a.team === b.team && a.report === b.report && a.section === b.section
export const savedPlace = () => (window.history.state as NavState)?.place
export function savePlace(place: Place) {
  window.history.replaceState({ ...window.history.state, place }, '')
}

// 쓰던 글이 있을 때 화면을 떠나기 전에 묻기(2026-12-23). 작성 화면이 지킴이를 등록하면 화면 이동이 모두 여기를 거친다.
// go: 떠난다, stay: 떠나지 않는다(뒤로가기로 이미 바뀐 주소를 되돌린다). 지킴이가 true를 주면 이동을 멈추고 둘 중 하나를 부를 때까지 기다린다.
export type Leave = { go: () => void; stay: () => void }
let guard: ((leave: Leave) => boolean) | undefined
export function setLeaveGuard(next: (leave: Leave) => boolean) {
  guard = next
  return () => { if (guard === next) guard = undefined }
}
export function leaveSafely(go: () => void, stay: () => void = () => {}) {
  if (!guard?.({ go, stay })) go()
}

// 화면 위에 뜨는 창의 뒤로 가기(2026-12-28). 창이 열려 있는 동안 같은 주소의 기록(overlay)을 하나 얹어, 뒤로 가면 직전 화면 대신 맨 위 창이 닫힌다.
// 창이 몇 개든 기록은 하나다. 다른 버튼으로 닫으면 얹은 기록을 걷어 내고, 창에서 다른 화면으로 가면 그 기록을 새 화면이 대신한다(pushScreen).
const overlays: { close: () => void }[] = []
let overlayHash = ''
let removing = false
const onOverlayEntry = () => !!(window.history.state as NavState)?.overlay

function syncOverlay() {
  if (removing) return
  if (overlays.length && !onOverlayEntry()) {
    overlayHash = window.location.hash
    window.history.pushState({ ...window.history.state, overlay: true }, '')
  } else if (!overlays.length && onOverlayEntry()) {
    removing = true
    window.history.back()
  }
}

// 창이 바뀌는 순간(날짜 창 → 업무 상세)에는 닫힘과 열림이 이어서 오므로, 다 끝난 뒤에 한 번 맞춘다.
const syncLater = () => window.setTimeout(syncOverlay)

export function openOverlay(close: () => void) {
  const item = { close }
  overlays.push(item)
  syncLater()
  return () => {
    overlays.splice(overlays.indexOf(item), 1)
    syncLater()
  }
}

export function followOverlay() {
  if (removing) removing = false
  else if (overlays.length && !onOverlayEntry() && window.location.hash === overlayHash) overlays.at(-1)?.close()
  // 저장 중이라 안 닫혔거나 아래에 창이 더 있으면 기록을 다시 얹는다.
  syncLater()
}

export function pushScreen(hash: string, place: Place) {
  const state = { ...inAppState, place }
  if (onOverlayEntry()) window.history.replaceState(state, '', hash)
  else window.history.pushState(state, '', hash)
}

export function canGoBack() {
  return !!(window.history.state as NavState)?.inApp
}

export function goBack(fallback: () => void) {
  if (canGoBack()) window.history.back()
  else fallback()
}

// 앱을 처음 연 화면은 '앱 밖에서 들어옴'으로 표시해 둔다(뒤로가기로 이 화면에 돌아와 hashchange가 나도 앱 안 화면으로 착각하지 않게).
export function markEntry() {
  if (window.history.state === null) window.history.replaceState({ inApp: false }, '')
}

// 일반 링크로 새로 생긴 화면(상태 없음)은 앱 안에서 넘어온 화면이다.
export function markLinkNavigation() {
  if (window.history.state === null) window.history.replaceState(inAppState, '')
}
