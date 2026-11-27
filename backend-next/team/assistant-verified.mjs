// 검증된 질문 저장소: 사람이 확인한 "질문 → 의미 프레임"(nlu/registry/verified.jsonl).
// 비슷한 질문의 의미 해석을 보조할 뿐이다. 저장된 질문의 날짜·개체·권한·건수는 재사용하지 않는다.
// 추가는 검수 승인(nlu/feedback/review.mjs approve --verified)으로만 한다. 최종 독립 평가 질문은 넣지 않는다.
import { readFileSync, existsSync } from 'node:fs'
import { embedQuestion } from '../nlu/runtime/embed.mjs'
import { nluPath } from '../nlu/runtime/paths.mjs'

const file = nluPath('registry', 'verified.jsonl')
const semanticFields = ['domain', 'intent', 'status', 'overdue', 'scope', 'date_field', 'group_by', 'has_target']
let state = null

function load() {
  if (state) return state
  const entries = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(e => typeof e.question === 'string' && e.frame && typeof e.frame === 'object') : []
  state = { entries: entries.map(e => ({ ...e, frame: Object.fromEntries(semanticFields.filter(f => f in e.frame).map(f => [f, e.frame[f]])) })), vectors: null, warming: null }
  return state
}

async function vectors() {
  const s = load()
  if (s.vectors) return s.vectors
  s.warming ??= (async () => {
    const out = []
    for (const e of s.entries) out.push((await embedQuestion(e.question, { timeoutMs: 15000 })).vector)
    s.vectors = out
    return out
  })().catch(() => { s.warming = null; return null })
  return s.warming
}
export const warmVerified = () => { void vectors() }

// embedding은 NLU 분석 때 받은 질문 임베딩을 재사용한다. 준비가 안 됐으면 null(기다리지 않음).
export function nearestVerified(embedding, minimum = Number(process.env.NLU_VERIFIED_MIN ?? 0.9)) {
  const s = load()
  if (!embedding || !s.entries.length) return null
  if (!s.vectors) { warmVerified(); return null }
  let best = null
  s.vectors.forEach((v, i) => {
    let dot = 0
    for (let d = 0; d < v.length; d++) dot += v[d] * embedding[d]
    if (!best || dot > best.similarity) best = { similarity: dot, entry: s.entries[i] }
  })
  return best && best.similarity >= minimum ? { id: best.entry.id, similarity: +best.similarity.toFixed(3), frame: best.entry.frame } : null
}
export const verifiedCount = () => load().entries.length
