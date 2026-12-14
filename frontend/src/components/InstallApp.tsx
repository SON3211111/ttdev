import { useEffect, useState } from 'react'
import { Download, Share, X } from 'lucide-react'

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

const DISMISSED = 'ttech-install-dismissed'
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

// 아이폰·아이패드 사파리: 설치 이벤트가 없어 '공유 → 홈 화면에 추가'를 안내한다(아이패드는 Mac으로 보이므로 터치 여부로 구분).
function iosSafari() {
  const agent = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
  return ios && !/CriOS|FxiOS|EdgiOS/.test(agent)
}

// 설치 안내 띠. 이미 앱으로 열었거나, 닫기를 눌렀거나, 설치할 방법이 없으면 보이지 않는다.
export function InstallBanner() {
  const [, rerender] = useState(0)
  const [hidden, setHidden] = useState(() => { try { return standalone() || localStorage.getItem(DISMISSED) === '1' } catch { return true } })
  useEffect(() => {
    const update = () => rerender(n => n + 1)
    listeners.add(update)
    return () => { listeners.delete(update) }
  }, [])
  if (hidden) return null
  const ios = !deferred && iosSafari()
  if (!deferred && !ios) return null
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
  return <aside className="sw-install" aria-label="앱 설치 안내">
    <img src="/icons/icon-192.png" alt="" width={36} height={36} />
    {ios
      ? <p><strong>홈 화면에 추가하면 앱처럼 쓸 수 있어요</strong><small>아래 <Share size={14} aria-label="공유" /> 버튼 → ‘홈 화면에 추가’를 누르세요.</small></p>
      : <p><strong>앱으로 설치하기</strong><small>홈 화면에서 바로 열고, 전체 화면으로 씁니다.</small></p>}
    {!ios && <button type="button" className="sw-primary" onClick={install}><Download size={16} aria-hidden="true" />설치</button>}
    <button type="button" className="sw-install-close" aria-label="설치 안내 닫기" onClick={dismiss}><X size={18} /></button>
  </aside>
}
