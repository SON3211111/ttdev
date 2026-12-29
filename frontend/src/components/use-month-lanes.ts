import { useLayoutEffect, useRef, useState } from 'react'
import { usePhone } from './use-phone'

// PC 월 보기의 막대 모양과 한 줄 자리의 높이(px). 큰 것부터 그 달 업무가 모두 들어가는 첫 모양을 쓴다.
// full·tight: 업무구분 / 제목 / 업체명 · 담당자 세 줄, two·slim: 두 줄, one: 한 줄. 글자 크기는 Smartwork.css의 .sw-bar-*.
const shapes = [['full', 55], ['tight', 43], ['two', 38], ['slim', 28], ['one', 22]] as const
type Shape = typeof shapes[number][0]

// 월 보기를 스크롤과 '+N건' 없이 한 화면에 넣는다(2026-12-29 사용자 요청): 주 높이를 겹친 업무 수(lanes)에 맞추고, 그래도 모자라면 막대를 낮춘다.
// 한 달 안의 막대는 모두 같은 모양이다. 가장 낮은 막대로도 안 들어갈 때만 cap 줄까지 보이고 나머지는 '+N건'으로 연다.
export function useMonthLanes(lanes: number[], monthly: boolean) {
  const days = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const [box, setBox] = useState({ space: 0, date: 0, event: 0 })
  useLayoutEffect(() => {
    const grid = days.current, page = grid?.closest<HTMLElement>('.sw-calendar-page')
    if (!monthly || !grid || !page) return
    // 화면 최소 높이(CSS의 min-height)와 달력 위쪽 도구 줄 높이로만 계산해, 주 높이가 바뀌어도 계산값이 흔들리지 않는다.
    const measure = () => {
      const row = grid.querySelector<HTMLElement>('.sw-week-row'), weekday = grid.querySelector<HTMLElement>('.sw-weekday')
      if (!row || !weekday) return
      const pageStyle = getComputedStyle(page), rowStyle = getComputedStyle(row)
      // 글자 크기 '크게'는 화면을 확대(zoom)하므로 화면 좌표를 CSS 길이로 되돌린다.
      const pageBox = page.getBoundingClientRect(), zoom = pageBox.height / page.offsetHeight || 1
      const above = (grid.getBoundingClientRect().top - pageBox.top + weekday.getBoundingClientRect().height) / zoom
      const space = Math.floor(parseFloat(pageStyle.minHeight) - parseFloat(pageStyle.paddingBottom) - above - 4)
      const date = parseFloat(rowStyle.getPropertyValue('--sw-week-date-height')), event = parseFloat(rowStyle.getPropertyValue('--sw-month-event-height'))
      if (![space, date, event].some(Number.isNaN)) setBox(old => old.space === space && old.date === date && old.event === event ? old : { space, date, event })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(page)
    observer.observe(grid)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [phone, monthly])

  // 막대 아래에 2px을 남겨 다음 주 선에 붙지 않게 한다. PC는 빈 주도 납작해지지 않게 최소 높이(62px)를 두되, 한 줄 막대로도 모자라면 빈 주부터 줄인다.
  const weekHeight = (count: number, height: number, floor: number) => Math.max(floor, box.date + count * height + 2)
  const fits = (height: number, floor: number, cap = Infinity) => lanes.reduce((sum, count) => sum + weekHeight(Math.min(count, cap), height, floor), 0) <= box.space
  const options: readonly (readonly [Shape, number])[] = phone ? [['one', box.event]] : shapes
  const found = options.find(([, height]) => fits(height, phone ? 0 : 62))
  const [shape, height] = found ?? options[options.length - 1]
  const floor = found && !phone ? 62 : 0
  let cap = Math.max(1, ...lanes)
  if (!found && box.space) while (cap > 1 && !fits(height, floor, cap)) cap -= 1
  // 주 높이는 되도록 같게 하고, 업무가 많아 더 필요한 주만 높인다. 큰 주부터 제 높이를 주고 남은 자리를 나머지 주가 똑같이 나눈다.
  const needs = lanes.map(count => weekHeight(Math.min(count, cap), height, floor))
  let left = box.space, rest = needs.length, even = 0
  for (const need of [...needs].sort((a, b) => b - a)) {
    even = Math.floor(left / rest)
    if (need <= even) break
    left -= need
    rest -= 1
  }
  return { days, shape, height, cap, weekRows: needs.map(need => `minmax(${Math.max(need, even)}px, auto)`).join(' ') }
}
