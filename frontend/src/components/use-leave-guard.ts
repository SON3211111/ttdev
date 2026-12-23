import { useEffect, useEffectEvent, useState } from 'react'
import { setLeaveGuard, type Leave } from '../navigation'

// 작성 화면에서 저장하지 않은 글이 있으면(dirty) 화면 이동을 멈추고 leave를 돌려준다. 화면은 leave가 있으면 저장할지 묻는다.
// 새로고침·창 닫기는 브라우저가 정한 문구로만 물을 수 있다.
export function useLeaveGuard(dirty: () => boolean) {
  const [leave, setLeave] = useState<Leave>()
  const isDirty = useEffectEvent(dirty)
  useEffect(() => {
    const release = setLeaveGuard(next => {
      if (!isDirty()) return false
      setLeave(next)
      return true
    })
    const unload = (event: BeforeUnloadEvent) => { if (isDirty()) event.preventDefault() }
    window.addEventListener('beforeunload', unload)
    return () => { release(); window.removeEventListener('beforeunload', unload) }
  }, [])
  return [leave, setLeave] as const
}
