import { transaction } from '../db/db.mjs'
import { requireUser } from './team-auth.mjs'
import { invalidateWorkLists } from './work-list-queries.mjs'

// 개발 서버가 코드를 다시 불러와도 명단을 유지한다(2026-12-21). 모듈마다 새 Set을 만들면 이미 열린 연결은
// 예전 명단에만 남아, 연결은 살아 있는데 알림을 못 받는다(창을 클릭해야 갱신되던 원인).
const subscribers = globalThis.__ttechChangeSubscribers ??= new Set()
const encoder = new TextEncoder()

export async function changeTransaction(db, mutate) {
  const changes = []
  const result = await transaction(db, tx => mutate(tx, change => changes.push(change)))
  if (changes.some(change => change.type === 'work')) invalidateWorkLists(db)
  if (changes.length) for (const subscriber of subscribers) subscriber(changes)
  return result
}

export function subscribeChanges(db, request, user, matches, authorized, event = 'data-changed') {
  const { signal } = request
  let cleanup = () => {}
  const stream = new ReadableStream({
    start(controller) {
      let closed = false
      let pending
      let heartbeat
      cleanup = () => {
        closed = true
        clearTimeout(pending)
        clearInterval(heartbeat)
        subscribers.delete(changed)
        signal.removeEventListener('abort', close)
      }
      const close = () => {
        if (closed) return
        cleanup()
        controller.close()
      }
      const send = message => {
        if (controller.desiredSize <= 0) close()
        else controller.enqueue(encoder.encode(message))
      }
      const changed = changes => {
        if (pending || !changes.some(change => matches(change, user))) return
        pending = setTimeout(async () => {
          try {
            // 조직 변경이나 로그아웃 뒤 기존 연결로 변경 알림이 전달되지 않게 한다.
            const current = await requireUser(db, request)
            if (closed) return
            if (current.id !== user.id || !authorized(current)) close()
            else if (changes.some(change => matches(change, current))) send(`event: ${event}\ndata: {}\n\n`)
          } catch {
            close()
          } finally {
            pending = undefined
          }
        }, 200)
      }
      if (signal.aborted) return close()
      signal.addEventListener('abort', close, { once: true })
      subscribers.add(changed)
      heartbeat = setInterval(() => send(': keep-alive\n\n'), 20_000)
      send('retry: 2000\n\n')
    },
    cancel() { cleanup() },
  })
  return new Response(stream, { headers: {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  } })
}
