// 오프라인 NLU 평가(실제 Node 추론 경로). 사용: node nlu/eval/offline.mjs <split> [--errors head] [--text]
// split: val | test | handwritten. --text 는 BGE 없이 텍스트 대체 모델만 평가한다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { analyzeText, models } from '../runtime/analyze.mjs'

const [split = 'test'] = process.argv.slice(2)
const errorsHead = process.argv.includes('--errors') ? process.argv[process.argv.indexOf('--errors') + 1] : null
const textOnly = process.argv.includes('--text')
const rows = readFileSync(new URL(`../data/${split}.jsonl`, import.meta.url), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const HEADS = ['domain', 'intent', 'status', 'overdue', 'scope', 'date_field', 'group_by', 'dialogue', 'has_target']
const fail = () => { throw Object.assign(new Error('forced'), { name: 'TimeoutError' }) }

const per = Object.fromEntries(HEADS.map(h => [h, { ok: 0, n: 0 }]))
// 상태 헤드는 업무 질문·후속 발화에서만 실행에 쓰인다. 정책 기본값 적용 후 실행 상태 일치도 따로 센다.
const effective = (status, intent) => status !== 'none' ? status : intent === 'priority' ? 'open' : 'all'
const eff = { ok: 0, n: 0 }
const spanStat = {}
let frameOk = 0, frameN = 0
const errors = []
const latency = []
const results = []
for (const r of rows) {
  const t0 = performance.now()
  const a = await analyzeText(r.text, { embedTimeoutMs: 20000, ...(textOnly && { embed: fail }) })
  latency.push(performance.now() - t0)
  let allOk = true
  for (const h of HEADS) {
    if (r[h] == null) continue
    if (h === 'status' && r.domain && r.domain !== 'work') continue
    const ok = a.heads[h].label === r[h]
    per[h].n++; if (ok) per[h].ok++
    if (!ok) allOk = false
    if (!ok && h === errorsHead) errors.push(`${r.id} | ${r.text} | gold=${r[h]} pred=${a.heads[h].label} p=${a.heads[h].p.toFixed(2)}`)
  }
  // span: 업체·키워드 정확 일치
  const key = s => `${s.label}:${s.start}:${s.end}`
  const gold = new Set(r.spans.map(key)), pred = new Set(a.spans.map(key))
  for (const lab of ['company', 'keyword', 'team', 'person']) {
    const g = [...gold].filter(k => k.startsWith(lab + ':')), p = [...pred].filter(k => k.startsWith(lab + ':'))
    const s = spanStat[lab] ??= { tp: 0, p: 0, g: 0 }
    s.tp += g.filter(k => pred.has(k)).length; s.p += p.length; s.g += g.length
  }
  if (r.dialogue === 'new') { frameN++; if (allOk) frameOk++ }
  if (r.domain === 'work') { eff.n++; if (effective(a.heads.status.label, a.heads.intent.label) === effective(r.status, r.intent) && a.heads.overdue.label === r.overdue) eff.ok++ }
  results.push({ id: r.id, text: r.text, pred: Object.fromEntries(HEADS.map(h => [h, [a.heads[h].label, +a.heads[h].p.toFixed(3)]])), gold: Object.fromEntries(HEADS.map(h => [h, r[h]])), tags: r.tags, spans: a.spans })
}
const pct = (a, b) => b ? +(100 * a / b).toFixed(1) : null
latency.sort((a, b) => a - b)
const report = {
  split, n: rows.length, model: textOnly ? models().text.version : models().primary.version,
  heads: Object.fromEntries(HEADS.map(h => [h, `${pct(per[h].ok, per[h].n)}% (${per[h].ok}/${per[h].n})`])),
  statusEffectiveWork: `${pct(eff.ok, eff.n)}% (${eff.ok}/${eff.n})`,
  frameExactNewQuestions: `${pct(frameOk, frameN)}% (${frameOk}/${frameN})`,
  spans: Object.fromEntries(Object.entries(spanStat).map(([k, s]) => [k, { p: pct(s.tp, s.p), r: pct(s.tp, s.g), support: s.g }])),
  latencyMs: { p50: +latency[Math.floor(latency.length / 2)].toFixed(1), p95: +latency[Math.floor(latency.length * 0.95)].toFixed(1) },
}
mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
writeFileSync(new URL(`./results/${split}${textOnly ? '-text' : ''}.json`, import.meta.url), JSON.stringify({ report, results }, null, 1))
console.log(JSON.stringify(report, null, 1))
if (errors.length) console.log(errors.join('\n'))
