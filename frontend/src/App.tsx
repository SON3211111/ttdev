import { useEffect, useEffectEvent, useRef, useState } from 'react'
import TeamWorkspace from './pages/TeamWorkspace'
import { InstallBanner } from './components/InstallApp'
import { reportDetailRoute, smartViews, workDetailRoute } from './components/smartwork-data'
import { inAppState, leaveSafely, markEntry, markLinkNavigation } from './navigation'

function readLocation() {
  return window.location.hash.slice(1) || 'portal'
}

export default function App() {
  const [section, setLocation] = useState(readLocation)

  // 뒤로가기·링크로 주소가 먼저 바뀐 경우. 쓰던 글이 있어 멈추면 화면은 그대로 두고, 머물기로 하면 주소를 원래대로 돌린다.
  // held: 멈춘 이동이 링크로 새 화면을 연 것인지(true) 뒤로가기인지(false). 한 번의 이동에 popstate·hashchange가 같이 온다.
  const held = useRef<boolean>(undefined)
  const arrive = useEffectEvent((link: boolean) => {
    if (readLocation() === section) { held.current = undefined; return }
    const opened = held.current ??= link
    leaveSafely(() => { held.current = undefined; setLocation(readLocation()) }, () => {
      held.current = undefined
      if (readLocation() === section) return
      if (opened) window.history.back()
      else window.history.pushState(inAppState, '', `#${section}`)
    })
  })

  useEffect(() => {
    // 표시(inApp)를 먼저 붙여야 새 화면이 '뒤로'로 그려진다. 링크로 열린 화면은 popstate가 hashchange보다 먼저 올 수 있다.
    function follow() {
      const link = window.history.state === null
      markLinkNavigation()
      arrive(link)
    }
    markEntry()
    window.addEventListener('popstate', follow)
    window.addEventListener('hashchange', follow)
    return () => {
      window.removeEventListener('popstate', follow)
      window.removeEventListener('hashchange', follow)
    }
  }, [])

  function navigate(next: string) {
    if (section === next) return window.scrollTo(0, 0)
    leaveSafely(() => {
      window.history.pushState(inAppState, '', `#${next}`)
      setLocation(next)
      window.scrollTo(0, 0)
    })
  }

  const smartView = section.startsWith('smart-') ? section.slice(6) : ''
  const workspaceRoute = smartViews.has(smartView) || workDetailRoute.test(section) || reportDetailRoute.test(section) || section.startsWith('personal-') || section.startsWith('company-') ||
    ['team', 'workspaces', 'team-calendar', 'team-reports', 'team-settings', 'assistant', 'chat'].includes(section)
  // 앱 설치 안내 띠는 로그인 화면에서도 보인다(휴대폰으로 처음 들어온 사람이 설치 방법을 바로 알도록).
  return <>
    <TeamWorkspace view={workspaceRoute ? section : 'portal'} navigate={navigate} onOpenChat={() => navigate('chat')} />
    <InstallBanner />
  </>
}
