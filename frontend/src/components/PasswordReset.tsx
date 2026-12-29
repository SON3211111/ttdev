import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RefreshCw } from 'lucide-react'

// 말로 전하기 쉽게 헷갈리는 글자(0·o·1·l·i)를 뺀 임시 비밀번호.
const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
const newPassword = () => {
  const picked: string[] = []
  while (picked.length < 10) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < 248 && picked.length < 10) picked.push(letters[byte % letters.length])
  return picked.join('')
}

/** 직원 비밀번호 재설정 팝업(2026-12-29, 관리자만): 확인 팝업(ConfirmPopup)과 같은 모양에 새 비밀번호 칸이 있다. Esc·바깥 누르기는 취소. */
export default function PasswordReset({ name, close, save }: { name: string; close: () => void; save: (password: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [password, setPassword] = useState(newPassword)
  useEffect(() => { ref.current?.showModal() }, [])
  return createPortal(<dialog ref={ref} className="sw-trash-confirm" aria-labelledby="ttech-reset-title" onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <h3 id="ttech-reset-title">비밀번호를 재설정할까요?</h3>
    <p className="sw-trash-confirm-name">{name}</p>
    <p>모든 기기에서 로그아웃되고, 새 비밀번호로 다시 로그인해야 해요.</p>
    <form className="ttech-reset" onSubmit={event => { event.preventDefault(); save(password) }}>
      <input aria-label="새 비밀번호" value={password} required maxLength={128} autoComplete="off" spellCheck={false} onChange={event => setPassword(event.target.value)} />
      <button type="button" aria-label="다른 비밀번호 만들기" title="다른 비밀번호 만들기" onClick={() => setPassword(newPassword())}><RefreshCw size={17} aria-hidden="true" /></button>
      <div className="sw-trash-confirm-actions"><button type="submit" className="sw-primary">재설정</button></div>
    </form>
  </dialog>, document.body)
}
