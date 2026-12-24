import type { MouseEvent, ReactNode } from 'react'
import { leaveSafely } from '../navigation'

/** 누른 업무의 팀(다른 팀을 볼 때만)과 돌아올 보고서 화면. tab은 주간 업무보고의 탭. */
export type ReportPlace = { teamId?: number; route: string; tab?: string }

// 회의록·주간보고에 넣은 업무 이름을 누르면 업무 상세로 간다(2026-12-24 사용자 요청).
// 화면에서 날짜나 탭을 바꿨을 수 있으므로 떠나기 직전에 지금 보던 곳을 주소에 적어, '뒤로'가 그 자리로 돌아오게 한다.
export default function ReportWorkLink({ id, place, children }: { id: number; place: ReportPlace; children: ReactNode }) {
  const href = `#work/${id}${place.teamId ? '?team=' + place.teamId : ''}`
  function go(event: MouseEvent) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    leaveSafely(() => {
      window.history.replaceState({ ...window.history.state, reportTab: place.tab }, '', '#' + place.route)
      window.location.hash = href
    })
  }
  return <a className="sw-rp-work-link" href={href} title="업무 상세 열기" onClick={go}>{children}</a>
}
