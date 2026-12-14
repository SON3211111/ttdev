import { useEffect, useState } from 'react'
import { Download, EllipsisVertical, Menu, Share, ShieldAlert, X } from 'lucide-react'
import { onServiceWorkerChange, serviceWorkerFailed } from './service-worker'

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

const DISMISSED = 'ttech-install-dismissed'
// 크롬이 설치 신호(beforeinstallprompt)를 보내지 않을 때 직접 메뉴 안내로 바꾸기까지 기다리는 시간.
const PROMPT_WAIT_MS = 4000
let deferred: InstallEvent | null = null
const listeners = new Set<() => void>()
// 안드로이드·PC 크롬은 설치할 수 있을 때 beforeinstallprompt를 한 번 보낸다. 화면이 뜨기 전에 올 수 있어 모듈에서 바로 받아 둔다.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferred = event as InstallEvent; listeners.forEach(fn => fn()) })
  window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach(fn => fn()) })
}

function standalone() {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

// 기기·브라우저 구분. 아이패드는 Mac으로 보이므로 터치 여부로 구분한다.
function platform() {
  const agent = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
  if (ios) return /CriOS|FxiOS|EdgiOS|KAKAOTALK|NAVER/.test(agent) ? 'ios-other' : 'ios-safari'
  if (/Android/.test(agent)) {
    if (/KAKAOTALK|NAVER|Instagram|FBAN|Line\//.test(agent)) return 'android-inapp'
    return /SamsungBrowser/.test(agent) ? 'android-samsung' : 'android-chrome'
  }
  return 'desktop'
}

// 설치 안내 띠(로그인 전후 모두). 이미 앱으로 열었거나 닫기를 누르면 보이지 않는다.
// 순서: 인증서 문제 → 크롬 설치 버튼 → 기기별 메뉴 안내. PC는 설치 신호가 있을 때만 보인다.
export function InstallBanner() {
  const [, rerender] = useState(0)
  const [waited, setWaited] = useState(false)
  const [hidden, setHidden] = useState(() => { try { return standalone() || localStorage.getItem(DISMISSED) === '1' } catch { return true } })
  useEffect(() => {
    const update = () => rerender(n => n + 1)
    listeners.add(update)
    const stop = onServiceWorkerChange(update)
    const timer = window.setTimeout(() => setWaited(true), PROMPT_WAIT_MS)
    return () => { listeners.delete(update); stop(); window.clearTimeout(timer) }
  }, [])
  if (hidden) return null
  const kind = platform()
  const certProblem = serviceWorkerFailed()
  let body: React.ReactNode = null
  let action: React.ReactNode = null
  if (certProblem) {
    body = <p><strong><ShieldAlert size={15} aria-hidden="true" /> 이 기기에 사내 인증서가 없어 앱 설치가 안 됩니다</strong>
      <small>설치 안내 페이지에서 인증서를 먼저 설치한 뒤 브라우저를 다시 열어 주세요.</small></p>
    action = <a className="sw-primary" href={`http://${location.hostname}:8080/`}>설치 안내</a>
  } else if (deferred) {
    body = <p><strong>앱으로 설치하기</strong><small>홈 화면에서 바로 열고, 전체 화면으로 씁니다.</small></p>
    action = <button type="button" className="sw-primary" onClick={install}><Download size={16} aria-hidden="true" />설치</button>
  } else if (kind === 'ios-safari') {
    body = <p><strong>홈 화면에 추가하면 앱처럼 쓸 수 있어요</strong><small>아래 <Share size={14} aria-label="공유" /> 버튼 → ‘홈 화면에 추가’를 누르세요.</small></p>
  } else if (kind === 'ios-other') {
    body = <p><strong>사파리에서 열어야 설치할 수 있어요</strong><small>이 주소를 사파리로 열고 공유 → ‘홈 화면에 추가’를 누르세요.</small></p>
  } else if (kind === 'android-inapp') {
    body = <p><strong>크롬에서 열어야 설치할 수 있어요</strong><small>메뉴에서 ‘다른 브라우저로 열기’를 누르세요.</small></p>
  } else if (kind === 'android-samsung' && waited) {
    body = <p><strong>홈 화면에 추가하면 앱처럼 쓸 수 있어요</strong><small>아래 <Menu size={14} aria-label="메뉴" /> 메뉴 → ‘현재 페이지 추가’ → ‘홈 화면’을 누르세요.</small></p>
  } else if (kind === 'android-chrome' && waited) {
    body = <p><strong>앱으로 설치하기</strong><small>오른쪽 위 <EllipsisVertical size={14} aria-label="메뉴" /> 메뉴 → ‘홈 화면에 추가’ → ‘설치’를 누르세요.</small></p>
  }
  if (!body) return null
  function dismiss() {
    try { localStorage.setItem(DISMISSED, '1') } catch { /* 저장 못 해도 이번 화면에서는 닫는다 */ }
    setHidden(true)
  }
  async function install() {
    const event = deferred
    if (!event) return
    await event.prompt()
    const { outcome } = await event.userChoice
    deferred = null
    if (outcome === 'accepted') setHidden(true)
    else rerender(n => n + 1)
  }
  return <aside className={`sw-install${certProblem ? ' sw-install-warn' : ''}`} aria-label="앱 설치 안내">
    <img src="/icons/icon-192.png" alt="" width={36} height={36} />
    {body}
    {action}
    <button type="button" className="sw-install-close" aria-label="설치 안내 닫기" onClick={dismiss}><X size={18} /></button>
  </aside>
}
