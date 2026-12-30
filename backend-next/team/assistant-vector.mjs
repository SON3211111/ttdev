import { createHash } from 'node:crypto'
import { canViewAll, canViewMeetings } from './team-auth.mjs'

// v2: 담당자·기간·상태 같은 메타데이터를 임베딩 문장에서 빼고 payload로 옮겼으며, 회의록은 안건·결정·후속 조치를 따로 색인합니다.
const collection = 'ttech_' + (process.env.SQLSERVER_DATABASE ?? 'appdb') + '_bge_m3_v2'
const dimensions = 1024

export function sourceFingerprint({ route, title, context, date, excerpt, owner, team }) {
  return createHash('sha256').update(JSON.stringify([route, title, context, date, excerpt, owner, team])).digest('hex')
}

const dayNumber = date => /^\d{4}-\d{2}-\d{2}$/u.test(date ?? '') ? Number(date.replaceAll('-', '')) : null

export function vectorFilter(user, range = null) {
  const should = [{ key: 'scope', match: { value: 'owner:' + user.id } }]
  // 색인에는 업무·회의록 구분이 없어 넓게 찾고, 찾은 원문은 SQL 열람 조건으로 다시 거른다(team-assistant.mjs findSources).
  if (canViewAll(user) || canViewMeetings(user)) should.push({ key: 'kind', match: { value: 'team' } })
  else if (user.teamId) should.push({ key: 'scope', match: { value: 'team:' + user.teamId } })
  return range ? { should, must: [{ key: 'day', range: { gte: dayNumber(range[0]), lte: dayNumber(range[1]) } }] } : { should }
}

// 임베딩할 문장입니다. 업무는 제목과 본문(업체·메모)만, 회의는 안건과 각 항목을 한 덩어리씩 만듭니다.
export function indexChunks(source) {
  if (!source.route.startsWith('team-reports')) return [[source.title, source.body].filter(Boolean).join('\n')]
  const lines = (source.excerpt ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  const agenda = lines.find(line => line.startsWith('안건:'))
  const chunks = lines.map(line => line === agenda ? line : [agenda, line].filter(Boolean).join('\n'))
  return chunks.length ? chunks : [source.title]
}

// 키워드 순위와 벡터 순위를 RRF(Reciprocal Rank Fusion)로 합칩니다. 한쪽에만 있어도 후보가 됩니다.
export function fuseRankings(lists, k = 60) {
  const scores = new Map()
  for (const list of lists) list.forEach((route, rank) => scores.set(route, (scores.get(route) ?? 0) + 1 / (k + rank + 1)))
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([route]) => route)
}

// 리랭커가 없을 때 쓰는 이전 합치기 방식입니다(키워드 상위 3건 → 벡터 → 나머지 키워드).
export function mergeAssistantSources(keywords, current, hits) {
  const byRoute = new Map(current.map(source => [source.route, source]))
  const semantic = hits.flatMap(hit => {
    const source = byRoute.get(hit.route)
    return source && sourceFingerprint(source) === hit.fingerprint ? [source] : []
  })
  const results = new Map()
  for (const source of [...keywords.slice(0, 3), ...semantic, ...keywords.slice(3)]) {
    if (!results.has(source.route)) results.set(source.route, source)
    if (results.size === 5) break
  }
  return [...results.values()]
}

async function request(base, path, method, data, signal) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
    signal,
  })
  if (!response.ok) throw Object.assign(new Error(`${method} ${path} HTTP ${response.status}`), { status: response.status })
  return response.json()
}

function qdrant(path, method, data, signal = AbortSignal.timeout(10000)) {
  return request(process.env.QDRANT_URL ?? 'http://qdrant:6333', '/collections/' + collection + path, method, data, signal)
}

async function embed(input, signal) {
  const { embeddings } = await request(process.env.OLLAMA_URL ?? 'http://ollama:11434', '/api/embed', 'POST',
    { model: 'bge-m3', input }, signal)
  if (embeddings?.length !== input.length || embeddings.some(vector => vector.length !== dimensions)) {
    throw new Error('Unexpected bge-m3 embedding dimensions')
  }
  return embeddings
}

// 원문 route별 가장 높은 점수 하나만 남깁니다(회의록은 여러 덩어리로 색인됨).
export async function vectorHits(text, user, requestSignal, range = null) {
  if (process.env.ASSISTANT_VECTOR_ENABLED === 'false') return []
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(3000)])
  try {
    const [vector] = await embed([text], signal)
    const { result } = await qdrant('/points/query', 'POST', {
      query: vector, filter: vectorFilter(user, range), limit: 24, score_threshold: 0.35,
      with_payload: ['route', 'fingerprint'],
    }, signal)
    const best = new Map()
    for (const point of result.points) {
      const { route, fingerprint } = point.payload ?? {}
      if (typeof route === 'string' && typeof fingerprint === 'string' && !best.has(route)) best.set(route, { route, fingerprint, score: point.score })
    }
    return [...best.values()]
  } catch {
    return []
  }
}

// 질문과 후보 원문을 교차 인코더(bge-reranker-v2-m3)로 다시 점수 매깁니다. 실패하면 null을 돌려 이전 순서를 씁니다.
export async function rerankScores(question, documents, requestSignal) {
  if (process.env.ASSISTANT_RERANK_ENABLED === 'false' || !documents.length) return null
  try {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(Number(process.env.ASSISTANT_RERANK_TIMEOUT_MS ?? 4000))])
    const { scores } = await request(process.env.AI_SERVICE_URL ?? 'http://ai:8000', '/rerank', 'POST', { query: question, documents }, signal)
    return Array.isArray(scores) && scores.length === documents.length && scores.every(Number.isFinite) ? scores : null
  } catch {
    return null
  }
}

function pointId(key) {
  const hex = createHash('sha256').update(key).digest('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

export async function syncAssistantIndex(sources) {
  let payloadSchema
  try {
    payloadSchema = (await qdrant('', 'GET')).result.payload_schema
  } catch (error) {
    if (error.status !== 404) throw error
    await qdrant('', 'PUT', { vectors: { size: dimensions, distance: 'Cosine' } })
  }
  // Qdrant 작업이 중단되면 다음 실행에서 동일한 포인트 ID로 다시 시도합니다.
  for (const [field_name, field_schema] of [['scope', 'keyword'], ['kind', 'keyword'], ['day', 'integer']]) {
    if (!payloadSchema?.[field_name]) await qdrant('/index?wait=true', 'PUT', { field_name, field_schema })
  }
  const existing = new Map()
  let offset
  do {
    const { result } = await qdrant('/points/scroll', 'POST', { offset, limit: 256, with_payload: ['fingerprint'], with_vector: false })
    for (const point of result.points) existing.set(point.id, point.payload?.fingerprint)
    offset = result.next_page_offset
  } while (offset != null)

  const pending = []
  for (const source of sources) {
    const fingerprint = sourceFingerprint(source)
    indexChunks(source).forEach((text, index) => {
      const id = pointId(source.route + '#' + index)
      if (existing.get(id) !== fingerprint) pending.push({ source, id, fingerprint, text })
      existing.delete(id)
    })
  }

  const deleted = [...existing.keys()]
  for (let i = 0; i < deleted.length; i += 256) {
    await qdrant('/points/delete?wait=true', 'POST', { points: deleted.slice(i, i + 256) })
  }
  for (let i = 0; i < pending.length; i += 16) {
    const batch = pending.slice(i, i + 16)
    const vectors = await embed(batch.map(({ text }) => text), AbortSignal.timeout(180000))
    await qdrant('/points?wait=true', 'PUT', { points: batch.map(({ source, id, fingerprint }, index) => ({
      id, vector: vectors[index], payload: {
        route: source.route, fingerprint, kind: source.owner == null ? 'team' : 'personal',
        scope: source.owner == null ? 'team:' + source.team : 'owner:' + source.owner, day: dayNumber(source.date),
      },
    })) })
  }
  return { total: sources.length, upserted: pending.length, deleted: deleted.length }
}
