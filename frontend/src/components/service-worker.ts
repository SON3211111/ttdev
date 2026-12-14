// 앱 설치(PWA)용 서비스 워커(public/sw.js)는 배포된 화면(https)에서만 등록한다.
// 개발 서버(vite)에서는 캐시가 개발을 방해하므로 등록하지 않는다.
// 등록이 실패하면(대부분 이 기기가 사내 인증서를 신뢰하지 않아 경고를 넘겨 들어온 경우) 설치 안내 띠가 인증서 안내를 보여 준다.
let failed = false
const listeners = new Set<() => void>()

export function serviceWorkerFailed() { return failed }
export function onServiceWorkerChange(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { failed = true; listeners.forEach(fn => fn()) })
  })
}
