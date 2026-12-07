// H1 정답 확정(2026-12-07): 두 독립 정답(A·B)이 모두 인정한 해석만 남긴다(교집합, 기간은 날짜로 풀어 비교). H1은 최종 검증 전용 — 수정·학습에 쓰지 않는다.
// 갈린 턴 결정: H1-009#1 ‘몇 개나 되나요’ → 건수(output count). A 채택 + 같은 범위의 this_month 표기.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, sameRequests, rangeObj } from '../gold-lib.mjs'
const here = new URL('./', import.meta.url)
const load = f => JSON.parse(readFileSync(new URL(f, here), 'utf8'))
const A = load('gold-A.json'), B = new Map(load('gold-B.json').map(c => [c.id, c]))
const decided = { 'H1-009#1': [[{ action: 'work', status: 'open', period_range: ['2026-12-01', '2026-12-31'], date_field: 'due', output: 'count' }], [{ action: 'work', status: 'open', period: 'this_month', date_field: 'due', output: 'count' }]] }
const gold = A.map(a => { let prev = []; return { id: a.id, turns: a.turns.map((t, i) => {
  const b = B.get(a.id).turns[i]
  const res = alt => alt.map((r, j) => resolve(r, { prev: prev[j] ?? prev.at(-1) ?? null }))
  const key = `${a.id}#${i + 1}`
  const accept = decided[key] ?? [...t.accept.filter(x => b.accept.some(y => sameRequests(res(x), res(y)))),
    ...b.accept.filter(y => t.accept.some(x => sameRequests(res(x), res(y))) && !t.accept.some(x => JSON.stringify(x) === JSON.stringify(y)))]
  prev = res(accept[0]).map(r => rangeObj(r.range))
  return { q: t.q, accept, ...(decided[key] ? { decided: true } : {}), ...(t.note ? { note: t.note } : {}) }
}) } })
writeFileSync(new URL('gold.json', here), JSON.stringify(gold, null, 1))
const turns = gold.flatMap(c => c.turns)
console.log(`H1 gold.json: ${gold.length}문항 ${turns.length}턴, 대안 2개 이상 ${turns.filter(t => t.accept.length > 1).length}턴, 결정 ${Object.keys(decided).length}턴`)
