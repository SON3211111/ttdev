// 필수 칸·형식 안내(2026-12-30 사용자 요청): 브라우저 말풍선 대신 칸 아래에 빨간 글씨로 보인다.
// 모든 양식에 한 번에 적용되므로 새 양식은 required·type="email"만 쓰면 된다.
import './field-errors.css'

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
const isField = (target: unknown): target is Field =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
const shown = new Map<Field, HTMLElement>()
let count = 0

function nameOf(field: Field) {
  const label = field.labels?.[0]
  const text = label && [...label.childNodes].filter(node => node !== field && !node.contains(field)).map(node => node.textContent).join('').trim()
  return field.getAttribute('aria-label') || text || field.getAttribute('placeholder') || '내용'
}

/** 받침이 있으면 '을', 없으면 '를'. 한글로 끝나지 않으면 둘 다 적는다. */
function withObject(name: string) {
  const code = name.charCodeAt(name.length - 1) - 0xac00
  return name + (code < 0 || code > 11171 ? '을(를)' : code % 28 ? '을' : '를')
}

function textOf(field: Field) {
  if (field.validity.valueMissing) return withObject(nameOf(field)) + (field instanceof HTMLSelectElement ? ' 골라 주세요.' : ' 입력해 주세요.')
  if (field.validity.typeMismatch && field.type === 'email') return '이메일 형식을 확인해 주세요.'
  return field.validationMessage
}

function clear(field: Field) {
  shown.get(field)?.remove()
  if (shown.delete(field)) {
    field.removeAttribute('aria-invalid')
    field.removeAttribute('aria-describedby')
  }
}

export function installFieldErrors() {
  // invalid는 위로 퍼지지 않으므로 내려가는 단계(capture)에서 받는다. 저장을 누르면 틀린 칸마다 한 번씩 온다.
  document.addEventListener('invalid', event => {
    const field = event.target
    if (!isField(field)) return
    event.preventDefault()
    for (const old of shown.keys()) if (!old.isConnected) clear(old)
    clear(field)
    const note = document.createElement('small')
    note.id = 'field-error-' + ++count
    note.className = 'sw-field-error'
    note.textContent = textOf(field)
    // 라벨 안에 놓여도 칸 이름에 섞여 읽히지 않게 숨기고, aria-describedby로만 읽힌다.
    note.setAttribute('aria-hidden', 'true')
    // 여러 칸이 한 줄인 표 입력 줄에서는 CSS가 이 번호로 같은 열 아래에 놓는다.
    const cells = [...field.parentElement!.children].filter(cell => !cell.classList.contains('sw-field-error'))
    note.style.setProperty('--field-column', String(cells.indexOf(field) + 1))
    field.after(note)
    field.setAttribute('aria-invalid', 'true')
    field.setAttribute('aria-describedby', note.id)
    shown.set(field, note)
    // 말풍선을 막으면 브라우저가 칸으로 옮겨 주지 않는다. 첫 번째 틀린 칸으로 직접 옮긴다.
    const first = [...field.form?.elements ?? []].find(item => isField(item) && item.willValidate && !item.validity.valid)
    if (!first || first === field) {
      field.focus({ preventScroll: true })
      // 안내 글씨까지 보이게 맞춘다. 다른 칸의 안내도 다 생긴 뒤라야 줄 높이가 정해진다.
      requestAnimationFrame(() => { note.scrollIntoView({ block: 'nearest' }); field.scrollIntoView({ block: 'nearest' }) })
    }
  }, true)
  const recheck = (event: Event) => {
    const field = event.target
    if (isField(field) && shown.has(field) && field.validity.valid) clear(field)
  }
  document.addEventListener('input', recheck, true)
  document.addEventListener('change', recheck, true)
  document.addEventListener('reset', event => {
    for (const field of [...shown.keys()]) if (field.form === event.target) clear(field)
  }, true)
}
