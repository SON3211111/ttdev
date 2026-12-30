import { useState, type KeyboardEvent, type PointerEvent } from 'react'

type Hsv = [hue: number, saturation: number, value: number]

function toHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
  const max = Math.max(r, g, b), range = max - Math.min(r, g, b)
  const hue = !range ? 0 : max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4
  return [(hue * 60 + 360) % 360, max && range / max, max]
}

function toHex([hue, saturation, value]: Hsv) {
  const part = (n: number) => {
    const k = (n + hue / 60) % 6
    return Math.round((value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0')
  }
  return '#' + part(5) + part(3) + part(1)
}

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const steps: Record<string, [number, number]> = { ArrowRight: [.02, 0], ArrowLeft: [-.02, 0], ArrowUp: [0, .02], ArrowDown: [0, -.02] }

/** 자유 색 팔레트(2026-12-30 사용자 요청): 네모에서 진하기·밝기를, 아래 막대에서 색상을 끌어 고른다. 색 코드 칸과 서로 맞춘다. */
export default function ColorSpectrum({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const [picked, setPicked] = useState<Hsv>(() => toHsv(value))
  // 색 코드를 직접 적으면 그 색을 따른다. 그 밖에는 고른 값을 써야 회색·검정에서도 색상 막대가 제자리에 남는다.
  const hsv = toHex(picked) === value ? picked : toHsv(value)
  const [hue, saturation, bright] = hsv
  const change = (next: Hsv) => { setPicked(next); onChange(toHex(next)) }
  const drag = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    change([hue, clamp((event.clientX - box.left) / box.width), clamp(1 - (event.clientY - box.top) / box.height)])
  }
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = steps[event.key]
    if (!step) return
    event.preventDefault()
    change([hue, clamp(saturation + step[0]), clamp(bright + step[1])])
  }
  return <div className="sw-color-spectrum">
    <div className="sw-color-area" role="slider" tabIndex={0} aria-label="진하기와 밝기" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(saturation * 100)}
      aria-valuetext={`진하기 ${Math.round(saturation * 100)}%, 밝기 ${Math.round(bright * 100)}%`} style={{ backgroundColor: `hsl(${hue} 100% 50%)` }} onKeyDown={move}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag(event) }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) drag(event) }}>
      <span style={{ left: saturation * 100 + '%', top: (1 - bright) * 100 + '%', background: value }} /></div>
    <input type="range" className="sw-color-hue" aria-label="색상" min={0} max={359} value={Math.round(hue) % 360} onChange={event => change([Number(event.target.value), saturation, bright])} />
  </div>
}
