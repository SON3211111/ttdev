// 앱 안 '뒤로'(2026-12-15). 앱 안에서 넘어온 화면이면 브라우저 뒤로가기로 직전 화면(칸반·오늘·업무·회의록 등)에 돌아가고,
// 링크를 붙여 넣거나 새로 열어 돌아갈 화면이 없으면 fallback(목록·캘린더)으로 간다.
// 표시는 history.state.inApp: App.navigate가 붙이고, 일반 링크(<a href="#...">)로 생긴 화면은 hashchange에서 붙인다.
type NavState = { inApp?: boolean } | null

export const inAppState = { inApp: true }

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
