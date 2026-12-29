// window.confirm 대신 쓰는 앱 팝업(2026-12-29 사용자 요청): 실행 버튼을 누르면 true, Esc·바깥 누르기·다른 버튼이면 false.
// 예) if (!await askConfirm({ title: '삭제할까요?', text: '되돌릴 수 없어요.', action: '삭제', tone: 'danger' })) return
import { createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import ConfirmPopup from './ConfirmPopup'

type Ask = Pick<ComponentProps<typeof ConfirmPopup>, 'title' | 'name' | 'text' | 'action' | 'tone'> & { stay?: string }

export function askConfirm({ stay, ...ask }: Ask) {
  return new Promise<boolean>(resolve => {
    const before = document.activeElement
    const root = createRoot(document.createElement('div'))
    const answer = (yes: boolean) => {
      root.unmount()
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
      resolve(yes)
    }
    root.render(createElement(ConfirmPopup, { ...ask, other: stay ? { label: stay, run: () => answer(false) } : undefined, cancel: () => answer(false), confirm: () => answer(true) }))
  })
}

/** 저장하지 않은 입력을 버릴지 묻는다. */
export const askDiscard = (text = '저장하지 않은 내용은 사라져요.') => askConfirm({ title: '변경을 버릴까요?', text, action: '버리기', tone: 'danger', stay: '계속 수정' })
