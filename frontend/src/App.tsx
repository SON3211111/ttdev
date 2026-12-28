import { useEffect, useEffectEvent, useRef, useState } from 'react'
import TeamWorkspace from './pages/TeamWorkspace'
import { InstallBanner } from './components/InstallApp'
import { reportDetailRoute, smartViews, workDetailRoute } from './components/smartwork-data'
import { setSettingsSection, settingsSection } from './components/settings-section'
import { followOverlay, inAppState, leaveSafely, markEntry, markLinkNavigation, pushScreen, samePlace, savedPlace, savePlace, type Place } from './navigation'

function readLocation() {
  return window.location.hash.slice(1) || 'portal'
}

// 이름만 다른 같은 화면. 같은 화면을 다시 눌러 기록이 겹쳐 쌓이면 뒤로 가도 그대로인 것처럼 보인다.
const sameScreens: Record<string, string> = { 'team-calendar': 'smart-calendar', 'team-reports': 'smart-reports', 'team-settings': 'smart-settings', workspaces: 'smart-workspace' }
const screenOf = (section: string) => sameScreens[section] ?? section

export default function App() {
  const [section, setLocation] = useState(readLocation)
  const [place, setPlace] = useState<Place>(() => savedPlace() ?? { section: settingsSection() })

  // 뒤로가기·링크로 주소가 먼저 바뀐 경우. 쓰던 글이 있어 멈추면 화면은 그대로 두고, 머물기로 하면 주소를 원래대로 돌린다.
  // held: 멈춘 이동이 링크로 새 화면을 연 것인지(true) 뒤로가기인지(false). 한 번의 이동에 popstate·hashchange가 같이 온다.
  const held = useRef<boolean>(undefined)
  const arrive = useEffectEvent((link: boolean) => {
    // 링크로 새로 열린 화면에는 적어 둔 상태가 없으므로 지금 상태를 이어 쓴다.
    const next = savedPlace() ?? place
    const stayed = () => readLocation() === section && samePlace(savedPlace() ?? place, place)
    if (stayed()) { held.current = undefined; return }
    const opened = held.current ??= link
    leaveSafely(() => {
      held.current = undefined
      if (!savedPlace()) savePlace(next)
      if (next.section && next.section !== settingsSection()) setSettingsSection(next.section, false)
      setPlace(next)
      setLocation(readLocation())
    }, () => {
      held.current = undefined
      if (stayed()) return
      if (opened) window.history.back()
      else window.history.pushState({ ...inAppState, place }, '', `#${section}`)
    })
  })

  const rememberEntry = useEffectEvent(() => { if (!savedPlace()) savePlace(place) })

  useEffect(() => {
    // 표시(inApp)를 먼저 붙여야 새 화면이 '뒤로'로 그려진다. 링크로 열린 화면은 popstate가 hashchange보다 먼저 올 수 있다.
    function follow() {
      const link = window.history.state === null
      markLinkNavigation()
      arrive(link)
    }
    markEntry()
    rememberEntry()
    window.addEventListener('popstate', follow)
    window.addEventListener('popstate', followOverlay)
    window.addEventListener('hashchange', follow)
    return () => {
      window.removeEventListener('popstate', follow)
      window.removeEventListener('popstate', followOverlay)
      window.removeEventListener('hashchange', follow)
    }
  }, [])

  // change: 화면과 함께 바꿀 상태(팀·보고서 종류). 설정의 부분은 메뉴가 먼저 정해 둔 값을 적는다.
  function navigate(next: string, change?: Place) {
    const nextPlace = { ...place, ...change, section: settingsSection() }
    if (screenOf(section) === screenOf(next) && samePlace(place, nextPlace)) return window.scrollTo(0, 0)
    leaveSafely(() => {
      pushScreen(`#${next}`, nextPlace)
      setPlace(nextPlace)
      setLocation(next)
      window.scrollTo(0, 0)
    })
  }

  const smartView = section.startsWith('smart-') ? section.slice(6) : ''
  const workspaceRoute = smartViews.has(smartView) || workDetailRoute.test(section) || reportDetailRoute.test(section) || section.startsWith('personal-') || section.startsWith('company-') ||
    ['team', 'workspaces', 'team-calendar', 'team-reports', 'team-settings', 'assistant', 'chat'].includes(section)
  // 앱 설치 안내 띠는 로그인 화면에서도 보인다(휴대폰으로 처음 들어온 사람이 설치 방법을 바로 알도록).
  return <>
    <TeamWorkspace view={workspaceRoute ? section : 'portal'} navigate={navigate} place={place} onOpenChat={() => navigate('chat')} />
    <InstallBanner />
  </>
}
