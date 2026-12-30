import { useState, type KeyboardEvent } from 'react'
import { Check } from 'lucide-react'
import { PickSheet } from './PickMenu'
import ColorSpectrum from './ColorSpectrum'
import { colorPalette } from './color-palette'

const columns = 6
const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }

/**
 * 색 고르기(2026-12-29 사용자 요청): 브라우저 기본 색상창(RGB) 대신 앱의 고르기 창에 색 견본을 펼친다. 견본에 없는 색은
 * 색 코드로 넣거나, 코드 옆 색 칸을 눌러 여는 팔레트(ColorSpectrum)에서 고르고 적용한다.
 * used: 다른 항목이 이미 쓰는 색(색 코드 → 이름). 점으로 표시만 하고 고를 수는 있다.
 */
export default function ColorPick({ name, value, onPick, used = {} }: {
  name: string; value: string; onPick: (color: string) => void; used?: Record<string, string>
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [typed, setTyped] = useState('')
  const [free, setFree] = useState(false)
  const close = () => setAnchor(null)
  const pick = (color: string) => { close(); onPick(color) }
  const code = '#' + typed.trim().replace(/^#/, '').toLowerCase()
  const valid = /^#[\da-f]{6}$/.test(code)
  const label = colorPalette.find(([color]) => color === value)?.[1] ?? value
  const focusable = colorPalette.some(([color]) => color === value) ? value : colorPalette[0][0]
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = steps[event.key]
    if (!step) return
    event.preventDefault()
    const swatches = [...event.currentTarget.querySelectorAll<HTMLElement>('button')]
    swatches[swatches.indexOf(document.activeElement as HTMLElement) + step]?.focus()
  }
  return <>
    <button type="button" className="sw-color-pick" aria-haspopup="dialog" aria-expanded={!!anchor} aria-label={`${name}: ${label}`} title="색 고르기"
      onClick={event => { setTyped(value.slice(1).toUpperCase()); setFree(false); setAnchor(event.currentTarget) }}><i style={{ background: value }} /></button>
    {anchor && <PickSheet name="색 고르기" anchor={anchor} close={close} height={290}>
      <div className="sw-color-sheet">
        {free ? <ColorSpectrum value={valid ? code : value} onChange={color => setTyped(color.slice(1).toUpperCase())} /> : <><div className="sw-color-grid" role="group" aria-label="색 견본" onKeyDown={move}>{colorPalette.map(([color, text]) =>
          <button key={color} type="button" aria-pressed={color === value} aria-label={text + (used[color] ? `, ${used[color]}에서 쓰는 색` : '')} title={text + (used[color] ? ` · ${used[color]}` : '')}
            tabIndex={color === focusable ? 0 : -1} data-pick-first={color === focusable ? '' : undefined} style={{ background: color }} onClick={() => pick(color)}>
            {color === value ? <Check size={18} strokeWidth={3} aria-hidden="true" /> : used[color] && <span aria-hidden="true" />}</button>)}</div>
        {Object.keys(used).length > 0 && <p><span aria-hidden="true" />다른 업무구분이 쓰는 색</p>}</>}
        <div className="sw-color-code"><button type="button" className="sw-color-free" aria-pressed={free} aria-label={free ? '색 견본 보기' : '팔레트에서 직접 고르기'} title={free ? '색 견본 보기' : '팔레트에서 직접 고르기'}
            style={{ background: valid ? code : value }} onClick={() => setFree(!free)} />
          <label><span className="sr-only">색 코드</span>#<input value={typed} maxLength={7} spellCheck={false} autoComplete="off" placeholder="4F9D8F"
            onChange={event => setTyped(event.target.value.replace(/[^\da-f]/gi, '').slice(0, 6).toUpperCase())}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (valid) pick(code) } }} /></label>
          <button type="button" disabled={!valid} onClick={() => pick(code)}>적용</button></div>
      </div>
    </PickSheet>}
  </>
}
