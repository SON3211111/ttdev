// 예시 찾아주기(검색 few-shot) 실험(2026-12-07): 질문과 비슷한 학습 예시(질문 → 정답 요청 JSON)를 벡터 검색으로 찾아
// 질문 이해 프롬프트(시스템 다음, 실제 질문 앞)에 user/assistant 쌍으로 넣는다. e2 가중치·시스템 프롬프트·스키마는 그대로다.
// 예시 출처: finetune/v2/data/train.jsonl(e2 학습 데이터)만. 평가 세트(persona·R1~R3·H1) 질문과 같은 문장은 뺀다.
// 거의 같은 문장(코사인 ≥ NEAR)도 뺀다: 평가 질문의 바꿔 쓰기를 답째로 보여 주는 것을 막는다.
// 이전 조건이 있는 질문에는 이전 조건이 있는 예시만, 없는 질문에는 없는 예시만 찾는다(입력 모양이 같아야 예시가 된다).
// 임베딩: bge-m3(Ollama /api/embed, EMBED_URL. 기록 스텁의 OLLAMA_URL과 따로다). 학습 예시 벡터는 cache/에 저장해 다시 쓴다.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'

const here = new URL('./', import.meta.url)
const EMBED_URL = process.env.EMBED_URL ?? 'http://127.0.0.1:11434'
const EMBED_MODEL = 'bge-m3'
export const NEAR = 0.97
const norm = s => String(s).replace(/\s+/gu, '')
const questionOfUser = text => String(text).match(/^질문: (.*)$/mu)?.[1] ?? ''

async function embed(texts) {
  const out = []
  for (let i = 0; i < texts.length; i += 64) {
    const res = await fetch(`${EMBED_URL}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, input: texts.slice(i, i + 64) }) })
    if (!res.ok) throw new Error(`임베딩 실패 ${res.status}: ${await res.text()}`)
    out.push(...(await res.json()).embeddings)
  }
  return out.map(v => { const n = Math.hypot(...v) || 1; return Float32Array.from(v, x => x / n) })
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }

// 평가 세트 질문 전부(H1 포함: 내용을 보지 않고 같은 문장만 빼는 데 쓴다)
function evalQuestions() {
  const rounds = new URL('rounds/', here), qs = new Set()
  for (const set of readdirSync(rounds, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
    const file = new URL(`${set}/gold.json`, rounds)
    if (existsSync(file)) for (const conv of JSON.parse(readFileSync(file, 'utf8'))) for (const t of conv.turns) qs.add(norm(t.q))
  }
  return qs
}

export async function loadPool(file = new URL('../v2/data/train.jsonl', here)) {
  const text = readFileSync(file, 'utf8')
  const evalQs = evalQuestions()
  const rows = text.split('\n').filter(Boolean).map(l => JSON.parse(l).messages)
    .map(([, user, assistant]) => ({ question: questionOfUser(user.content), hasContext: user.content.startsWith('이전 조건:'), user: user.content, assistant: assistant.content }))
    .filter(r => r.question && !evalQs.has(norm(r.question)))
  const key = createHash('sha256').update(EMBED_MODEL).update(text).digest('hex').slice(0, 12)
  const cacheDir = new URL('fewshot-cache/', here), cache = new URL(`pool-${key}.json`, cacheDir)
  let vecs
  if (existsSync(cache)) {
    const saved = JSON.parse(readFileSync(cache, 'utf8'))
    vecs = rows.map(r => saved[r.question] && new Float32Array(Uint8Array.from(Buffer.from(saved[r.question], 'base64')).buffer))
  }
  if (!vecs || vecs.some(v => !v)) {
    const uniq = [...new Set(rows.map(r => r.question))]
    const got = await embed(uniq)
    const byQ = Object.fromEntries(uniq.map((q, i) => [q, got[i]]))
    vecs = rows.map(r => byQ[r.question])
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(cache, JSON.stringify(Object.fromEntries(uniq.map(q => [q, Buffer.from(byQ[q].buffer).toString('base64')]))))
  }
  rows.forEach((r, i) => { r.vec = vecs[i] })
  return { rows, excludedEval: text.split('\n').filter(Boolean).length - rows.length }
}

// 질문 → 비슷한 예시 k개. 반환 순서: 덜 비슷한 것부터(가장 비슷한 예시가 실제 질문 바로 앞).
export async function retrieve(pool, question, { hasContext, k }) {
  const [q] = await embed([question])
  const seen = new Set()
  const scored = pool.rows.filter(r => r.hasContext === hasContext).map(r => ({ r, sim: dot(q, r.vec) })).sort((a, b) => b.sim - a.sim)
  const nearDropped = scored.filter(s => s.sim >= NEAR).length
  const picked = []
  for (const s of scored) {
    if (s.sim >= NEAR || seen.has(norm(s.r.question))) continue
    seen.add(norm(s.r.question)); picked.push(s)
    if (picked.length === k) break
  }
  return { picked: picked.reverse(), nearDropped, top: scored[0]?.sim ?? 0 }
}
export const withExamples = (messages, picked) => [messages[0],
  ...picked.flatMap(s => [{ role: 'user', content: s.r.user }, { role: 'assistant', content: s.r.assistant }]), ...messages.slice(1)]
