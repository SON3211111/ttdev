import { useEffect, useEffectEvent } from 'react'
import { openOverlay } from '../navigation'
import { usePhone } from './use-phone'

// 휴대폰에서 화면 위에 뜨는 창(업무 상세·날짜 창·전체 메뉴 등)은 옆으로 밀기(뒤로 가기)로 그 창만 닫는다(2026-12-28).
export function useBackClose(open: boolean, close: () => void) {
  const phone = usePhone()
  const onBack = useEffectEvent(close)
  useEffect(() => phone && open ? openOverlay(() => onBack()) : undefined, [phone, open])
}
