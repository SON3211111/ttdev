// 사용: node cmp-rep30.mjs <정답 결과.json> <모델 결과.json> [이전 모델 결과.json]
import fs from 'node:fs'
const L = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const [gold, live, prev] = process.argv.slice(2).map(f => f && L(f))
const norm = s => (s || '').replace(/\s+/g, ' ').trim()
const key = r => r.id + '#' + r.turn
const verdict = (r, g) => norm(r.answer) === norm(g?.answer) ? 'ok' : r.decision === 'answered' ? 'silent' : 'flagged'
const count = { ok: 0, flagged: 0, silent: 0 }
for (const r of live) {
  const g = gold.find(x => key(x) === key(r)); const v = verdict(r, g); count[v]++
  const p = prev?.find(x => key(x) === key(r)); const pv = p && verdict(p, prev === live ? g : gold.find(x => key(x) === key(p)))
  if (v !== 'ok' || (pv && pv !== 'ok')) console.log(`[${v}${pv ? ' / 이전 ' + pv : ''}] ${key(r)} ${r.decision}\n  Q: ${r.q}\n  모델: ${norm(r.answer).slice(0, 260)}\n  정답: ${norm(g?.answer).slice(0, 260)}\n`)
}
console.log(`정답 ${count.ok}/30 · 경고·되묻기로 다름 ${count.flagged} · 경고 없이 다름 ${count.silent}`)
