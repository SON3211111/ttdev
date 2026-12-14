import { useEffect, useState } from 'react'

// 휴대폰 폭(720px 이하)인지. 화면을 돌리거나 창 크기가 바뀌면 다시 알려 준다.
const PHONE = '(max-width: 720px)'
export function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches)
  useEffect(() => {
    const query = window.matchMedia(PHONE), update = () => setPhone(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return phone
}
