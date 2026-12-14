// 앱 설치(PWA)용 서비스 워커(public/sw.js)는 배포된 화면(https)에서만 등록한다.
// 개발 서버(vite)에서는 캐시가 개발을 방해하므로 등록하지 않는다.
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}) })
}
