// 시험에서 쓰는 질문 문장의 실제 BGE-M3 벡터를 기록한다(모델·학습 데이터는 바꾸지 않는다).
// 사용: OLLAMA_URL=http://127.0.0.1:11434 node testing/record-embeddings.mjs <미보유 문장 목록 파일>
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const file = new URL('./fixtures/nlu-embeddings.json', import.meta.url)
const stored = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { model: 'bge-m3', normalized: true, vectors: {} }
const texts = [...new Set(readFileSync(process.argv[2], 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)))].filter(t => !stored.vectors[t])
const base = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'
for (let i = 0; i < texts.length; i += 32) {
  const batch = texts.slice(i, i + 32)
  const response = await fetch(new URL('/api/embed', base), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'bge-m3', input: batch }) })
  if (!response.ok) throw new Error('embed HTTP ' + response.status)
  const { embeddings } = await response.json()
  batch.forEach((text, j) => {
    const raw = embeddings[j]; const norm = Math.sqrt(raw.reduce((s, v) => s + v * v, 0)) || 1
    stored.vectors[text] = Buffer.from(Float32Array.from(raw, v => v / norm).buffer).toString('base64')
  })
}
stored.digest = process.env.BGE_DIGEST ?? stored.digest ?? null
writeFileSync(file, JSON.stringify(stored))
console.log('recorded', texts.length, 'total', Object.keys(stored.vectors).length)
