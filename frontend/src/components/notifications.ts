// 알림 센터 데이터(2026-12-11): GET notifications를 1분마다, 탭으로 돌아올 때 새로 읽고, 읽음 처리를 바로 화면에 반영합니다.
import { useCallback, useEffect, useState } from 'react'
import { teamGet, teamWrite } from '../api/team'

export type Notice = { id: number; kind: string; title: string; body: string; link: string; createdAt: string; readAt: string | null; gone?: boolean }
export type Notices = { items: Notice[]; unread: number; loaded: boolean; read: (ids?: number[]) => void; go: (notice: Notice) => void }

export function useNotifications(enabled: boolean): Notices {
  const [state, setState] = useState<{ items: Notice[]; unread: number; loaded: boolean }>({ items: [], unread: 0, loaded: false })
  const load = useCallback((signal?: AbortSignal) => {
    teamGet<{ items: Notice[]; unread: number }>('notifications', signal)
      .then(value => setState({ ...value, loaded: true })).catch(() => {})
  }, [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    load(controller.signal)
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load() }, 60_000)
    const visible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', visible)
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', visible) }
  }, [enabled, load])
  const read = useCallback((ids?: number[]) => {
    const now = new Date().toISOString()
    setState(value => {
      const items = value.items.map(item => !item.readAt && (!ids || ids.includes(item.id)) ? { ...item, readAt: now } : item)
      return { ...value, items, unread: items.filter(item => !item.readAt).length }
    })
    void teamWrite('notifications/read', 'POST', ids ? { ids } : {}).catch(() => load())
  }, [load])
  const go = useCallback((notice: Notice) => {
    if (!notice.readAt) read([notice.id])
    if (notice.link) location.hash = notice.link
  }, [read])
  return { ...state, read, go }
}

