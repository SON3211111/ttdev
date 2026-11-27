// 데이터 품질 검사. 실패 항목이 있으면 exit 1.
// 사용: node backend-next/nlu/data/check.mjs [추가 jsonl ...]
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const dir = new URL('./', import.meta.url)
const labels = JSON.parse(readFileSync(new URL('../labels.json', import.meta.url), 'utf8'))
const files = ['train', 'val', 'test'].map(s => new URL(`${s}.jsonl`, dir))
const extra = process.argv.slice(2).map(p => new URL(p, `file:///${process.cwd().replace(/\\/g, '/')}/`))
const load = url => readFileSync(url, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const rows = [...files, ...extra].filter(f => existsSync(f)).flatMap(load)
const errors = []
const err = (r, msg) => errors.push(`${r.id}: ${msg}`)
const norm = t => t.replace(/[\s?!.,~]/gu, '')

// 1. 라벨 값·span 위치
const heads = labels.heads
for (const r of rows) {
  for (const [head, def] of Object.entries(heads)) {
    const v = r[head]
    if (v == null) { if (!(r.dialogue !== 'new' && ['domain', 'intent'].includes(head))) err(r, `missing ${head}`); continue }
    if (def.type === 'binary' ? ![0, 1].includes(v) : !def.values.includes(v)) err(r, `invalid ${head}=${v}`)
  }
  for (const s of r.spans ?? []) {
    if (!labels.spans.labels.includes(s.label)) err(r, `invalid span label ${s.label}`)
    if (r.text.slice(s.start, s.end) !== s.text) err(r, `span offset mismatch ${s.label}:${s.text}`)
    if (/^\s|\s$/u.test(s.text) || !s.text) err(r, `span has edge whitespace`)
  }
  const target = (r.spans ?? []).some(s => ['company', 'keyword'].includes(s.label))
  if (target !== Boolean(r.has_target)) err(r, `has_target=${r.has_target} but target spans=${target}`)
  if (r.overdue && !['none', 'open'].includes(r.status)) err(r, `overdue with status ${r.status}`)
  if (r.group_by !== 'none' && r.intent !== 'aggregate') err(r, `group_by without aggregate`)
}

// 2. 중복·모순·분할 간 누출
const byText = new Map()
for (const r of rows) {
  const k = norm(r.text)
  if (!byText.has(k)) byText.set(k, [])
  byText.get(k).push(r)
}
let exactLeak = 0, contradictions = 0
const sig = r => Object.keys(heads).map(h => r[h]).join('|')
for (const list of byText.values()) {
  if (list.length < 2) continue
  if (new Set(list.map(r => r.split)).size > 1) { exactLeak++; err(list[0], `text appears in splits ${[...new Set(list.map(r => r.split))]}`) }
  if (new Set(list.map(sig)).size > 1) { contradictions++; err(list[0], `contradictory labels for same text`) }
}
// 그룹이 여러 분할에 걸치지 않는지
const groupSplit = new Map()
for (const r of rows) { const s = groupSplit.get(r.group_id); if (s && s !== r.split) err(r, `group ${r.group_id} in ${s} and ${r.split}`); groupSplit.set(r.group_id, r.split) }

// 근접 중복: 문자 3-gram Jaccard ≥ 0.9 (평가 문장이 학습 문장과 거의 같으면 누출로 본다)
const grams = t => { const s = norm(t); const g = new Set(); for (let i = 0; i < s.length - 2; i++) g.add(s.slice(i, i + 3)); return g }
const train = rows.filter(r => r.split === 'train').map(r => [r, grams(r.text)])
const index = new Map()
train.forEach(([, g], i) => { for (const x of g) { if (!index.has(x)) index.set(x, []); index.get(x).push(i) } })
let nearLeak = 0
const nearExamples = []
for (const r of rows.filter(r => r.split !== 'train')) {
  const g = grams(r.text)
  const counts = new Map()
  for (const x of g) for (const i of index.get(x) ?? []) counts.set(i, (counts.get(i) ?? 0) + 1)
  for (const [i, c] of counts) {
    const tg = train[i][1]
    const j = c / (g.size + tg.size - c)
    if (j >= 0.9) { nearLeak++; if (nearExamples.length < 8) nearExamples.push([r.text, train[i][0].text, j.toFixed(2)]); break }
  }
}

// 3. 분포
const dist = {}
for (const r of rows) {
  for (const h of ['domain', 'intent', 'status', 'scope', 'date_field', 'group_by', 'dialogue', 'overdue', 'has_target']) {
    const key = `${h}=${r[h]}`
    dist[key] ??= {}
    dist[key][r.split] = (dist[key][r.split] ?? 0) + 1
  }
  for (const t of r.tags ?? []) { const key = `tag=${t}`; dist[key] ??= {}; dist[key][r.split] = (dist[key][r.split] ?? 0) + 1 }
}
const sizes = Object.fromEntries(['train', 'val', 'test', 'handwritten'].map(s => [s, rows.filter(r => r.split === s).length]))
const report = { sizes, groups: groupSplit.size, exactLeak, nearLeak, nearLeakRate: +(nearLeak / Math.max(1, rows.length - train.length)).toFixed(3), contradictions, errors: errors.length, nearExamples, distribution: dist }
writeFileSync(new URL('stats.json', dir), JSON.stringify(report, null, 1))
console.log(JSON.stringify({ sizes, groups: report.groups, exactLeak, nearLeak, nearLeakRate: report.nearLeakRate, contradictions, errors: errors.length }))
if (errors.length) { console.log(errors.slice(0, 25).join('\n')); process.exitCode = 1 }
