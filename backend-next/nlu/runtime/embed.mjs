// BGE-M3 문장 임베딩(Ollama). RAG 색인과 같은 모델 인스턴스를 재사용하며 모델을 바꾸거나 덮어쓰지 않는다.
const cache = new Map()
const MAX_CACHE = 500
// 미리 계산한 실제 BGE 벡터(오프라인 시험·워밍업). 캐시 상한에 밀려나지 않으며, 없는 문장은 기존대로 Ollama를 호출한다.
const pinned = new Map()
let onMiss = null

export function pinEmbeddings(entries, { miss = null } = {}) {
  for (const [text, vector] of entries) pinned.set(text.normalize('NFC'), Float32Array.from(vector))
  onMiss = miss
}

export async function embedQuestion(text, { timeoutMs = 800, signal } = {}) {
  const key = text.normalize('NFC')
  if (pinned.has(key)) return { vector: pinned.get(key), cached: true, ms: 0 }
  onMiss?.(key)
  if (cache.has(key)) return { vector: cache.get(key), cached: true, ms: 0 }
  const started = performance.now()
  const url = new URL('/api/embed', process.env.OLLAMA_URL ?? 'http://ollama:11434')
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'bge-m3', input: [key], keep_alive: process.env.NLU_EMBED_KEEP_ALIVE ?? '30m' }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`embed HTTP ${response.status}`)
  const { embeddings } = await response.json()
  const raw = embeddings?.[0]
  if (!Array.isArray(raw) || raw.length !== 1024) throw new Error('unexpected embedding')
  const norm = Math.sqrt(raw.reduce((s, v) => s + v * v, 0)) || 1
  const vector = Float32Array.from(raw, v => v / norm)
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value)
  cache.set(key, vector)
  return { vector, cached: false, ms: performance.now() - started }
}
