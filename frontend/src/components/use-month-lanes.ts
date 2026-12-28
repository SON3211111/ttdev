import { useLayoutEffect, useRef, useState } from 'react'
import { usePhone } from './use-phone'

const maxLanes = 3
// 월 보기의 한 주에 보여 줄 업무 줄 수. PC는 늘 3줄이고, 휴대폰은 스크롤 없이 한 달이 들어가게 화면 높이에 맞춰 1~3줄로 줄인다(2026-12-28).
// 화면 최소 높이(CSS의 min-height)와 달력 위쪽 도구 줄 높이로만 계산해, 줄 수가 바뀌어도 계산값이 흔들리지 않는다.
export function useMonthLanes(weeks: number, monthly: boolean) {
  const days = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const [fit, setFit] = useState(maxLanes)
  useLayoutEffect(() => {
    const grid = days.current, page = grid?.closest<HTMLElement>('.sw-calendar-page')
    if (!phone || !monthly || !grid || !page) return
    const measure = () => {
      const row = grid.querySelector<HTMLElement>('.sw-week-row'), weekday = grid.querySelector<HTMLElement>('.sw-weekday')
      if (!row || !weekday) return
      const pageStyle = getComputedStyle(page), rowStyle = getComputedStyle(row)
      // 글자 크기 '크게'는 화면을 확대(zoom)하므로 화면 좌표를 CSS 길이로 되돌린다.
      const pageBox = page.getBoundingClientRect(), zoom = pageBox.height / page.offsetHeight || 1
      const above = (grid.getBoundingClientRect().top - pageBox.top + weekday.getBoundingClientRect().height) / zoom
      const space = (parseFloat(pageStyle.minHeight) - parseFloat(pageStyle.paddingBottom) - above - 2) / weeks
      const date = parseFloat(rowStyle.getPropertyValue('--sw-week-date-height')), event = parseFloat(rowStyle.getPropertyValue('--sw-month-event-height'))
      const next = Math.floor((space - date) / event)
      if (!Number.isNaN(next)) setFit(Math.min(maxLanes, Math.max(1, next)))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(page)
    observer.observe(grid)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [phone, monthly, weeks])
  return { days, monthLanes: phone ? fit : maxLanes }
}
