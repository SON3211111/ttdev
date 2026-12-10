// 다크 모드 색 만들기: node scripts/theme-colors.mjs (frontend 폴더에서)
// 1) 아래 CSS 파일에 직접 적은 #색을 변수로 바꿉니다. 글자색(color 등)은 var(--tf-rrggbb), 배경·테두리·그림자는 var(--tb-rrggbb).
//    변수 이름에 원래 색이 그대로 남으므로 밝은 화면 색은 읽던 대로 읽힙니다. 이미 바뀐 곳은 건드리지 않아 여러 번 돌려도 됩니다.
// 2) src/theme-colors.css를 새로 씁니다. :root에는 원래 색, :root[data-theme="dark"]에는 밝기를 뒤집은 색을 둡니다.
//    어두운 사이드바(셀렉터에 sidebar·space-switch·team-select·theme-preview가 들어간 규칙)와 --로 시작하는 변수 선언(이름이 -fg·-text, -bg·-border로 끝나는 것은 바꿈)은 그대로 둡니다.
// 새 CSS에 색을 적었으면 이 스크립트를 다시 돌리면 됩니다. 손으로 고칠 다크 색은 theme.css에 적습니다.
import fs from 'node:fs'

const files = ['src/pages/Smartwork.css', 'src/pages/TeamWorkspace.css', 'src/pages/WorkAssistant.css']
const keep = /sidebar|space-switch|team-select|theme-preview/
const fgProps = new Set(['color', 'fill', 'stroke', 'caret-color', 'text-decoration-color', 'outline-color', '-webkit-text-fill-color'])

function normal(hex) {
  let h = hex.slice(1).toLowerCase()
  if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('')
  return h
}

const used = new Set()
function rewrite(css) {
  let out = '', selector = '', depth = []
  let i = 0
  while (i < css.length) {
    if (css.startsWith('/*', i)) { const end = css.indexOf('*/', i) + 2; out += css.slice(i, end); i = end; continue }
    const ch = css[i]
    if (ch === '{') { depth.push(selector.trim()); selector = ''; out += ch; i++; continue }
    if (ch === '}') { depth.pop(); selector = ''; out += ch; i++; continue }
    // 선언 하나(속성: 값;)인지, 셀렉터 앞부분인지 판단합니다.
    const rest = css.slice(i)
    const decl = /^(\s*)([-a-zA-Z]+)(\s*:\s*)([^;{}]*)(;|(?=}))/.exec(rest)
    const inRule = depth.length && !depth[depth.length - 1].startsWith('@')
    if (inRule && decl) {
      const [whole, space, prop, colon, value, end] = decl
      const sel = depth.join(' ')
      let v = value
      const custom = prop.startsWith('--') ? /-(fg|text)$/.test(prop) ? 'tf' : /-(bg|border)$/.test(prop) ? 'tb' : '' : null
      if (custom !== '' && !keep.test(sel)) {
        const kind = custom ?? (fgProps.has(prop.toLowerCase()) ? 'tf' : 'tb')
        v = value.replace(/#[0-9a-fA-F]{3,8}\b|\bwhite\b/g, m => {
          const h = m === 'white' ? 'ffffff' : normal(m)
          if (![6, 8].includes(h.length)) return m
          used.add(kind + '-' + h)
          return `var(--${kind}-${h})`
        })
      }
      // 그대로 둘 규칙에 변수가 들어가 있으면 원래 색으로 되돌립니다.
      else if (keep.test(sel)) v = value.replace(/var\(--t[fb]-([0-9a-f]{6,8})\)/g, '#$1')
      out += space + prop + colon + v + end
      i += whole.length
      continue
    }
    selector += ch; out += ch; i++
  }
  return out
}

// 다시 돌릴 때 이미 쓴 변수도 목록에 넣습니다.
for (const file of files) {
  const css = fs.readFileSync(file, 'utf8')
  for (const m of css.matchAll(/var\(--(t[fb]-[0-9a-f]{6,8})\)/g)) used.add(m[1])
  fs.writeFileSync(file, rewrite(css))
}

// sRGB ↔ OKLCH
const lin = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
const gam = c => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
function toOklch([r, g, b]) {
  ;[r, g, b] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [L, Math.hypot(a, bb), Math.atan2(bb, a)]
}
function fromOklch([L, C, h]) {
  const a = C * Math.cos(h), b = C * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
}
function hexOf([L, C, h]) {
  // 화면에 낼 수 없는 색이면 채도를 줄여 맞춥니다.
  for (let c = C; c >= 0; c -= 0.005) {
    const rgb = fromOklch([L, c, h])
    if (rgb.every(v => v >= -0.001 && v <= 1.001)) return rgb.map(v => Math.round(gam(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0')).join('')
  }
  return fromOklch([L, 0, h]).map(v => Math.round(gam(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0')).join('')
}

function dark(kind, hex) {
  const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))
  const alpha = hex.slice(6)
  let [L, C, h] = toOklch(rgb)
  // 흰색·회색처럼 색조가 없는 바탕은 어두운 남색 바탕(--sw-canvas)과 어울리게 slate 색조를 조금 넣습니다.
  if (kind === 'tb' && C < 0.01) [C, h] = [0.018, toOklch([100, 116, 139])[2]]
  let next
  if (kind === 'tf') {
    // 흰 글자는 색 바탕 위에 있으므로 그대로, 어두운 글자는 밝게(진할수록 더 밝게).
    next = L > 0.9 ? [L, C, h] : [Math.min(0.94, 1 - L * 0.55), C, h]
  } else if (alpha && L < 0.9) {
    next = [L, C, h] // 어두운 그림자·반투명 막은 그대로(밝은 반투명 바탕은 아래에서 다른 바탕처럼 어둡게)
  } else if (C > 0.1 && L > 0.4 && L < 0.78) {
    next = [Math.min(0.72, L + 0.04), C, h] // 진한 색 채움(주 버튼·배지)은 그대로 둡니다.
  } else if (L < 0.4) {
    next = [L + 0.04, C, h] // 원래 어두운 바탕(말풍선 등)
  } else {
    next = [0.215 + (1 - L) * 0.85, Math.min(C * 1.1, 0.09), h] // 밝은 바탕·테두리는 어둡게, 옅은 색은 어두운 같은 색조로
  }
  return hexOf(next) + alpha
}

const names = [...used].sort()
const light = names.map(n => `  --${n}: #${n.slice(3)};`).join('\n')
const darkVars = names.map(n => `    --${n}: #${dark(n.slice(0, 2), n.slice(3))};`).join('\n')
fs.writeFileSync('src/theme-colors.css', `/* scripts/theme-colors.mjs가 만든 파일입니다. 직접 고치지 말고 스크립트를 다시 돌리세요. */
:root {
${light}
}
@media screen {
  :root[data-theme="dark"] {
${darkVars}
  }
}
`)
console.log(`${names.length} colors`)
