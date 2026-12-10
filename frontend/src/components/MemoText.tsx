import type { ReactNode } from 'react'

// 업무 메모의 간단한 서식(마크다운 일부)을 React 요소로 그립니다. HTML 문자열을 넣지 않으므로 메모에 태그가 있어도 글자로 보입니다.
// 지원: # 제목, - 목록, 1. 번호 목록, - [ ] 할 일, > 인용, ``` 코드 블록, **굵게**, *기울임*, ~~취소선~~, `코드`, [글](https://…), 맨 주소.
const inline = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\*[^*\s][^*\n]*\*)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,!?])/gu

function spans(text: string, key = 's'): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(inline)) {
    const at = match.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const [all, code, bold, strike, italic, label, href, url] = match
    const k = `${key}-${at}`
    if (code) out.push(<code key={k}>{code.slice(1, -1)}</code>)
    else if (bold) out.push(<strong key={k}>{spans(bold.slice(2, -2), k)}</strong>)
    else if (strike) out.push(<del key={k}>{spans(strike.slice(2, -2), k)}</del>)
    else if (italic) out.push(<em key={k}>{spans(italic.slice(1, -1), k)}</em>)
    else if (label) out.push(<a key={k} href={href} target="_blank" rel="noopener noreferrer">{label}</a>)
    else if (url) out.push(<a key={k} href={url} target="_blank" rel="noopener noreferrer">{url}</a>)
    else out.push(all)
    last = at + all.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const bullet = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(.*)$/u
const numbered = /^\s*\d+[.)]\s+(.*)$/u

export function MemoText({ text, empty = '메모 없음' }: { text: string; empty?: string }) {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: ReactNode[] = []
  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    const key = `b${i}`
    if (!line.trim()) { i++; continue }
    if (/^\s*```/u.test(line)) {
      const body: string[] = []
      for (i++; i < lines.length && !/^\s*```/u.test(lines[i]); i++) body.push(lines[i])
      i++
      blocks.push(<pre key={key}><code>{body.join('\n')}</code></pre>)
      continue
    }
    const heading = /^(#{1,3})\s+(.*)$/u.exec(line)
    if (heading) {
      const Tag = (['h3', 'h4', 'h5'] as const)[heading[1].length - 1]
      blocks.push(<Tag key={key}>{spans(heading[2], key)}</Tag>)
      i++
      continue
    }
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = !bullet.test(line)
      const items: ReactNode[] = []
      for (; i < lines.length && (ordered ? numbered : bullet).test(lines[i]); i++) {
        if (ordered) { items.push(<li key={i}>{spans(numbered.exec(lines[i])![1], `${key}-${i}`)}</li>); continue }
        const [, check, body] = bullet.exec(lines[i])!
        items.push(<li key={i} className={check ? 'sw-memo-check' : undefined}>
          {check && <input type="checkbox" checked={check !== ' '} readOnly disabled aria-label={check !== ' ' ? '완료' : '미완료'} />}
          {spans(body, `${key}-${i}`)}</li>)
      }
      blocks.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>)
      continue
    }
    if (/^\s*>\s?/u.test(line)) {
      const quote: string[] = []
      for (; i < lines.length && /^\s*>\s?/u.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/u, ''))
      blocks.push(<blockquote key={key}>{quote.map((q, j) => <p key={j}>{spans(q, `${key}-${j}`)}</p>)}</blockquote>)
      continue
    }
    const para: string[] = []
    for (; i < lines.length && lines[i].trim() && !/^(#{1,3}\s|\s*```|\s*>)/u.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i]); i++) para.push(lines[i])
    if (!para.length) para.push(lines[i++])
    blocks.push(<p key={key}>{para.flatMap((p, j) => j ? [<br key={`br${j}`} />, ...spans(p, `${key}-${j}`)] : spans(p, `${key}-${j}`))}</p>)
  }
  return <div className="sw-memo">{blocks.length ? blocks : <p className="sw-memo-empty">{empty}</p>}</div>
}

