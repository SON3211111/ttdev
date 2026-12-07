// H1 두 정답 대조(2026-12-07): 기간을 날짜로 풀어 같은 뜻이면 합의. 합의 턴은 두 표기를 모두 정답으로, 갈린 턴은 목록으로 낸다.
import { readFileSync } from 'node:fs'
import { resolve, sameRequests, rangeObj } from '../gold-lib.mjs'
const load = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'))
const A = load('gold-A.json'), B = new Map(load('gold-B.json').map(c => [c.id, c]))
let agree = 0, total = 0; const split = []
for (const a of A) {
  let prev = []
  a.turns.forEach((t, i) => {
    total++
    const b = B.get(a.id).turns[i]
    const res = alt => alt.map((r, j) => resolve(r, { prev: prev[j] ?? prev.at(-1) ?? null }))
    const ra = t.accept.map(res), rb = b.accept.map(res)
    const hit = ra.some(x => rb.some(y => sameRequests(x, y)))
    if (hit) agree++; else split.push({ id: `${a.id}#${i + 1}`, q: t.q, A: t.accept, B: b.accept, noteA: t.note, noteB: b.note })
    prev = ra[0].map(r => rangeObj(r.range))
  })
}
console.log(`합의 ${agree}/${total}, 갈림 ${split.length}`)
for (const s of split) console.log(`\n${s.id} ${s.q}\n  A ${JSON.stringify(s.A)}${s.noteA ? ` — ${s.noteA}` : ''}\n  B ${JSON.stringify(s.B)}${s.noteB ? ` — ${s.noteB}` : ''}`)
