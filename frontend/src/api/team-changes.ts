// 변경 신호를 모아 받는 시간(ms). 첫 신호 뒤 이만큼 기다리며 그 사이 온 신호를 합쳐 한 번만 다시 읽는다.
export const CHANGE_GATHER_MS = 500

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
  let gather: number | undefined
  source?.addEventListener('data-changed', () => {
    // 첫 신호부터 잰다(신호가 계속 와도 다시 읽기가 끝없이 밀리지 않게).
    if (gather !== undefined) return
    gather = window.setTimeout(() => { gather = undefined; visible() }, CHANGE_GATHER_MS)
  })
  source?.addEventListener('open', visible)
  const timer = window.setInterval(() => {
    if (!source || source.readyState !== EventSource.OPEN) visible()
  }, 60_000)
  window.addEventListener('focus', visible)
  document.addEventListener('visibilitychange', visible)
  load()
  return () => {
    source?.close()
    window.clearTimeout(gather)
    controller.abort()
    window.clearInterval(timer)
    window.removeEventListener('focus', visible)
    document.removeEventListener('visibilitychange', visible)
  }
}
