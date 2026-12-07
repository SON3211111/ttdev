// 대표 문항 30턴(2026-12-07 사용자 지시: 새 방식은 대표 30문항으로 먼저 비교). H1 제외.
// 고르는 규칙(결과를 보지 않음): 세트별 대화를 sha256(세트/id) 순으로 늘어놓고 턴 할당량(persona 9, R1~R3 각 7)을 넘지 않게 앞에서부터 담는다.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const here = new URL('../', import.meta.url)
const QUOTA = { persona: 9, R1: 7, R2: 7, R3: 7 }
const out = []
for (const [set, quota] of Object.entries(QUOTA)) {
  const convs = JSON.parse(readFileSync(new URL(`rounds/${set}/gold.json`, here), 'utf8'))
    .map(c => ({ ...c, key: createHash('sha256').update(`${set}/${c.id}`).digest('hex') })).sort((a, b) => a.key.localeCompare(b.key))
  let n = 0
  for (const c of convs) { if (n + c.turns.length > quota) continue; out.push({ ...c, id: `${set}/${c.id}`, key: undefined }); n += c.turns.length; if (n === quota) break }
}
writeFileSync(new URL('rep30/gold.json', here), JSON.stringify(out, null, 1))
const actions = {}; for (const c of out) for (const t of c.turns) actions[t.accept[0][0].action] = (actions[t.accept[0][0].action] ?? 0) + 1
console.log(`대화 ${out.length}개, 턴 ${out.reduce((s, c) => s + c.turns.length, 0)}`, actions)
