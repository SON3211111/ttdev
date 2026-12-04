// 회차 세트 검사(2026-12-04): 형식·문항 수·묶음 할당·이전 세트와의 중복(완전 일치 + 비슷한 문장)을 확인한다.
// 사용: node rounds/check-round.mjs R1
import { readFileSync, existsSync, readdirSync } from 'node:fs'
const round = process.argv[2]
// persona: 고정 세트(질문은 stress/persona에서 옮긴 것)의 v2 정답 파일만 검사한다(질문 형식·중복 검사 없음)
const FIXED = round === 'persona'
if (!FIXED && !/^R\d+$/u.test(round ?? '')) { console.error('사용: node rounds/check-round.mjs R1 | persona'); process.exit(2) }
const here = new URL('./', import.meta.url), bench = new URL('../', import.meta.url)
const dir = new URL(`${round}/`, here)
const norm = s => String(s).replace(/[\s?.!~,'"·…]+/gu, '').toLowerCase()
const grams = s => { const t = norm(s), g = new Set(); for (let i = 0; i < t.length - 2; i++) g.add(t.slice(i, i + 3)); return g }
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n || 1) }
const problems = []
const lines = readFileSync(new URL('questions.jsonl', dir), 'utf8').split('\n').filter(Boolean).map((l, i) => { try { return JSON.parse(l) } catch { problems.push(`questions.jsonl ${i + 1}행 JSON 아님`); return null } }).filter(Boolean)
const ids = new Set(), groups = {}
let turns = 0
for (const q of lines) {
  if (FIXED) { turns += q.turns.length; continue }
  if (!q.id?.startsWith(`${round}-`)) problems.push(`${q.id}: id는 ${round}-001 형식`)
  if (ids.has(q.id)) problems.push(`${q.id}: id 중복`); ids.add(q.id)
  if (!Array.isArray(q.turns) || !q.turns.length || q.turns.length > 3) problems.push(`${q.id}: turns는 1~3개`)
  for (const k of ['group', 'persona', 'intent', 'grounding']) if (!q[k]) problems.push(`${q.id}: ${k} 없음`)
  groups[q.group] = (groups[q.group] ?? 0) + q.turns.length; turns += q.turns.length
}
if (!FIXED && (turns < 80 || turns > 110)) problems.push(`턴 수 ${turns}: 80~110이어야 함`)
// 이전 세트: 고정(persona)·이전 회차·blind·blind-v2·학습 데이터
const previous = []
const addText = (t, from) => previous.push({ t, from, g: grams(t) })
for (const f of ['blind/questions.jsonl', 'blind-v2/questions.jsonl']) if (existsSync(new URL(f, bench))) for (const l of readFileSync(new URL(f, bench), 'utf8').split('\n').filter(Boolean)) for (const t of JSON.parse(l).turns) addText(t, f)
for (const f of ['sets/persona.mjs', 'sets/e2e-cases.txt']) if (existsSync(new URL(f, bench))) for (const m of readFileSync(new URL(f, bench), 'utf8').matchAll(/['"]([^'"\n]{4,120})['"]/gu)) addText(m[1], f)
for (const d of readdirSync(here).filter(n => /^R\d+$/u.test(n) && n !== round)) { const f = new URL(`${d}/questions.jsonl`, here); if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) for (const t of JSON.parse(l).turns) addText(t, `rounds/${d}`) }
const train = new URL('../data/train.jsonl', bench)
if (existsSync(train)) for (const l of readFileSync(train, 'utf8').split('\n').filter(Boolean)) { const m = JSON.parse(l).messages; addText(m[m.length - 2].content.split('질문: ').pop(), 'data/train') }
const mine = FIXED ? [] : lines.flatMap(q => q.turns.map(t => ({ id: q.id, t, g: grams(t) })))
for (let i = 0; i < mine.length; i++) {
  const a = mine[i]
  for (const p of previous) { const j = jaccard(a.g, p.g); if (norm(a.t) === norm(p.t)) problems.push(`${a.id}: 이전 세트와 같은 문장(${p.from}) ${a.t}`); else if (j >= 0.7) problems.push(`${a.id}: 이전 세트와 비슷함 ${j.toFixed(2)}(${p.from}) ${a.t} ≈ ${p.t}`) }
  for (let k = i + 1; k < mine.length; k++) if (jaccard(a.g, mine[k].g) >= 0.8) problems.push(`${a.id}·${mine[k].id}: 회차 안에서 비슷한 문장`)
}
for (const name of ['gold-codex.json', 'gold-claude.json']) {
  const gold = new URL(name, dir)
  if (!existsSync(gold)) continue
  const g = JSON.parse(readFileSync(gold, 'utf8')), byId = new Map(lines.map(q => [q.id, q]))
  for (const c of g) { const q = byId.get(c.id); if (!q) { problems.push(`${name} ${c.id}: 질문 없음`); continue } c.turns.forEach((t, i) => { if (t.q !== q.turns[i]) problems.push(`${name} ${c.id}#${i + 1}: q가 질문과 다름`) }); if (c.turns.length !== q.turns.length) problems.push(`${name} ${c.id}: 턴 수 다름`); c.turns.forEach((t, i) => { if (!Array.isArray(t.accept) || !t.accept.length || !t.accept.every(a => Array.isArray(a) && a.length && a.every(r => r && r.action))) problems.push(`${name} ${c.id}#${i + 1}: accept는 [[{action…}]] 형식`) }) }
  if (g.length !== lines.length) problems.push(`${name} 문항 수 ${g.length} ≠ 질문 ${lines.length}`)
}
console.log(`${round}: 문항 ${lines.length}, 턴 ${turns}`, groups)
console.log(problems.length ? `문제 ${problems.length}건\n- ${problems.join('\n- ')}` : '문제 없음')
process.exit(problems.length ? 1 : 0)
