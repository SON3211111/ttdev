import { useEffect, useState } from 'react'
import TeamWorkspace from './pages/TeamWorkspace'
import { InstallBanner } from './components/InstallApp'
import { reportDetailRoute, smartViews, workDetailRoute } from './components/smartwork-data'
import { inAppState, markEntry, markLinkNavigation } from './navigation'

function readLocation() {
  return window.location.hash.slice(1) || 'portal'
}

export default function App() {
  const [section, setLocation] = useState(readLocation)

  useEffect(() => {
    function restoreLocation() {
      setLocation(readLocation())
    }
    function followLink() {
      markLinkNavigation()
      restoreLocation()
    }
    markEntry()
    window.addEventListener('popstate', restoreLocation)
    window.addEventListener('hashchange', followLink)
    return () => {
      window.removeEventListener('popstate', restoreLocation)
      window.removeEventListener('hashchange', followLink)
    }
  }, [])

  function navigate(next: string) {
    if (section !== next) {
      window.history.pushState(inAppState, '', `#${next}`)
      setLocation(next)
    }
    window.scrollTo(0, 0)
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
