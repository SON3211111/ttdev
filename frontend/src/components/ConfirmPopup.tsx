// 확인 팝업(2026-12-22 사용자 요청): 브라우저 확인창 대신 앱 안의 작은 팝업. 아이콘·취소 버튼 없이 가운데 정렬로
// 제목 · 대상 이름 · 안내 문구 · 실행 버튼 하나. Esc·바깥 누르기로 닫으면 취소다. 다른 팝업 위에 떠도 이것만 닫힌다.
// other: 실행 버튼 왼쪽에 놓는 다른 선택(예: 저장하지 않고 나가기의 '아니오').
// 물어보고 바로 이어서 처리할 때는 askConfirm(ask-confirm.ts)이 이 팝업을 띄운다. 브라우저 확인창(window.confirm)은 쓰지 않는다.
// 업무 삭제(TaskDrawer)와 휴지통의 되살리기·영구 삭제(TrashDialog)가 같이 쓴다.
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export default function ConfirmPopup({ title, name, text, action, tone = 'primary', other, cancel, confirm }: {
  title: string; name?: string; text: string; action: string; tone?: 'primary' | 'danger'; other?: { label: string; run: () => void }; cancel: () => void; confirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  // body에 그린다: 업무 창(dialog)·카드 안에 그리면 그 스타일을 물려받는다.
  return createPortal(<dialog ref={ref} className="sw-trash-confirm" aria-labelledby="sw-confirm-title"
    // React 이벤트는 portal이어도 부모(업무 창)로 올라간다: Esc·클릭이 업무 창까지 닫지 않게 여기서 멈춘다.
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel() }} onKeyDown={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) cancel() }}>
    <h3 id="sw-confirm-title">{title}</h3>
    {name && <p className="sw-trash-confirm-name">{name}</p>}
    <p>{text}</p>
    <div className="sw-trash-confirm-actions">
      {other && <button type="button" className="sw-secondary" onClick={other.run}>{other.label}</button>}
      <button type="button" className={tone === 'danger' ? 'sw-trash-confirm-danger' : 'sw-primary'} autoFocus onClick={confirm}>{action}</button>
    </div>
  </dialog>, document.body)
}
