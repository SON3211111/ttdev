// 공유 화면은 변경 알림을 받으면 기존 API를 다시 읽는다. 연결이 없으면 주기 조회로 돌아간다.
export function watchTeamChanges(path: string, read: (signal: AbortSignal) => void) {
  let controller = new AbortController()
  const load = () => {
    controller.abort()
    controller = new AbortController()
    read(controller.signal)
  }
  const visible = () => { if (document.visibilityState === 'visible') load() }
  const source = typeof EventSource === 'undefined' ? undefined : new EventSource('/api/team/' + path)
  source?.addEventListener('data-changed', visible)
  source?.addEventListener('open', visible)
  const timer = window.setInterval(() => {
    if (!source || source.readyState !== EventSource.OPEN) visible()
  }, 60_000)
  window.addEventListener('focus', visible)
  document.addEventListener('visibilitychange', visible)
  load()
  return () => {
    source?.close()
    controller.abort()
    window.clearInterval(timer)
    window.removeEventListener('focus', visible)
    document.removeEventListener('visibilitychange', visible)
  }
}
