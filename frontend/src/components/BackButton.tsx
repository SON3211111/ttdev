import { ChevronLeft } from 'lucide-react'
import { canGoBack } from '../navigation'

// 상세 화면의 '뒤로'(2026-12-23 사용자 요청): 카드 밖 페이지 제목 왼쪽(PC), 맨 위 헤더 이름 왼쪽(휴대폰)에 같은 모양으로 둔다.
// 앱 안에서 돌아갈 화면이 없으면 fallback(목록·캘린더)으로 가므로 이름도 그렇게 부른다.
export default function BackButton({ onBack, fallback }: { onBack: () => void; fallback: string }) {
  const label = canGoBack() ? '뒤로' : fallback
  return <button type="button" className="sw-back" aria-label={label} title={label} onClick={onBack}><ChevronLeft size={20} aria-hidden="true" /></button>
}
