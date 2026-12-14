// 첫 화면을 그리기 전에 저장된 테마·글자 크기를 붙여 깜빡임을 막습니다(src/components/preferences.ts와 같은 키).
// 보안 정책(CSP)이 페이지 안 스크립트를 막으므로 별도 파일로 둡니다. index.html에서 동기로 불러옵니다.
try {
  var p = JSON.parse(localStorage.getItem('ttech-preferences') || '{}')
  var t = p.theme === 'dark' || p.theme === 'light' ? p.theme : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  document.documentElement.dataset.theme = t
  document.documentElement.dataset.fontSize = p.fontSize === 'large' ? 'large' : 'normal'
} catch (e) {}

// 앱(홈 화면에서 연 PWA)에서는 두 손가락 확대를 막아 화면이 늘어나지 않게 합니다(글자 크기는 설정 → 화면에서 키움).
try {
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) {
    document.addEventListener('gesturestart', function (event) { event.preventDefault() })
  }
} catch (e) {}
