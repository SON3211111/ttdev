// NLU 추론(Node). train/features.py 와 같은 특징을 만들고, JSON 가중치로 선형 분류기와 CRF를 계산한다.
// 모델 파일은 서버 시작 후 한 번 읽고 재사용한다. 외부 입력으로 모델 경로를 바꿀 수 없다.
import { readFileSync, existsSync } from 'node:fs'

const PUNCT = /[?!.,~…"'()[\]{}:;/]+/gu
export const normalize = text => text.normalize('NFC').toLowerCase().replace(PUNCT, ' ').split(/\s+/u).filter(Boolean).join(' ')

export function analyze(text, kinds) {
  const t = normalize(text)
  const toks = t ? t.split(' ') : []
  const feats = []
  if (kinds.includes('w')) {
    for (const x of toks) feats.push('w:' + x)
    for (let i = 0; i + 1 < toks.length; i++) feats.push('b:' + toks[i] + '_' + toks[i + 1])
  }
  if (kinds.includes('c')) {
    for (const x of toks) {
      const p = Array.from(' ' + x + ' ')
      for (const n of [2, 3, 4]) for (let i = 0; i + n <= p.length; i++) feats.push('c:' + p.slice(i, i + n).join(''))
    }
  }
  if (kinds.includes('s')) {
    const s = Array.from(t.replaceAll(' ', ''))
    for (const n of [2, 3]) for (let i = 0; i + n <= s.length; i++) feats.push('s:' + s.slice(i, i + n).join(''))
  }
  return feats
}

const f32 = b64 => { const buf = Buffer.from(b64, 'base64'); return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) }

export function loadModel(path) {
  if (!existsSync(path)) return null
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  const vocab = new Map(raw.features.vocab.map((f, i) => [f, i]))
  const idf = f32(raw.features.idf)
  const heads = {}
  for (const [name, h] of Object.entries(raw.heads)) heads[name] = { ...h, coef: f32(h.coef) }
  return { version: raw.modelVersion, variant: raw.variant, kinds: raw.features.kinds, bgeDims: raw.features.bgeDims ?? 0,
    nFeat: vocab.size, vocab, idf, heads, crf: compileCrf(raw.crf), parity: raw.parity, datasetHash: raw.datasetHash }
}

// TF-IDF(sublinear tf, smooth idf, l2) 희소 벡터
function vectorize(model, text) {
  const counts = new Map()
  for (const f of analyze(text, model.kinds)) { const i = model.vocab.get(f); if (i !== undefined) counts.set(i, (counts.get(i) ?? 0) + 1) }
  const idx = [], val = []
  let norm = 0
  for (const [i, c] of counts) { const v = (1 + Math.log(c)) * model.idf[i]; idx.push(i); val.push(v); norm += v * v }
  norm = Math.sqrt(norm) || 1
  return { idx, val: val.map(v => v / norm), known: counts.size }
}

function softmax(z) { const m = Math.max(...z); const e = z.map(v => Math.exp(v - m)); const s = e.reduce((a, b) => a + b, 0); return e.map(v => v / s) }

// 헤드별 보정 확률. embedding은 BGE 변형일 때만 필요(정규화된 1024차원).
export function predictHeads(model, text, embedding = null) {
  if (model.bgeDims && (!embedding || embedding.length !== model.bgeDims)) throw new Error('embedding required')
  const x = vectorize(model, text)
  const out = {}
  for (const [name, h] of Object.entries(model.heads)) {
    const [rows, cols] = h.shape
    const z = new Array(rows).fill(0)
    for (let r = 0; r < rows; r++) {
      let s = h.intercept[r]
      const base = r * cols
      for (let k = 0; k < x.idx.length; k++) s += h.coef[base + x.idx[k]] * x.val[k]
      if (model.bgeDims) for (let d = 0; d < model.bgeDims; d++) s += h.coef[base + model.nFeat + d] * embedding[d]
      z[r] = s
    }
    const logits = rows === 1 ? [-z[0] / 2, z[0] / 2] : z
    const p = softmax(logits.map(v => v / h.temperature))
    const order = p.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0])
    out[name] = { label: h.classes[order[0][1]], p: order[0][0], margin: order[0][0] - (order[1]?.[0] ?? 0),
      alternatives: order.slice(1, 3).map(([v, i]) => ({ label: h.classes[i], p: v })), probs: p }
  }
  return { heads: out, knownFeatures: x.known }
}

// ── CRF (문자 BIO, Viterbi) ──
function compileCrf(raw) {
  const labels = raw.labels
  const li = new Map(labels.map((l, i) => [l, i]))
  const trans = Array.from({ length: labels.length }, () => new Float64Array(labels.length))
  for (const [a, b, w] of raw.transitions) if (li.has(a) && li.has(b)) trans[li.get(a)][li.get(b)] = w
  const state = new Map()
  for (const [attr, per] of Object.entries(raw.state)) {
    const v = new Float64Array(labels.length)
    for (const [l, w] of Object.entries(per)) if (li.has(l)) v[li.get(l)] = w
    state.set(attr, v)
  }
  return { labels, trans, state }
}
const charType = c => c === ' ' ? 'SP' : /[가-힣]/u.test(c) ? 'HG' : /\p{Nd}/u.test(c) ? 'DG' : /^[A-Za-z]$/u.test(c) ? 'LT' : 'OT'
export function crfFeatures(text) {
  const chars = Array.from(text.normalize('NFC'))
  const n = chars.length
  return chars.map((c, i) => {
    const g = k => i + k >= 0 && i + k < n ? chars[i + k] : i + k < 0 ? '<s>' : '</s>'
    const lc = s => s.toLowerCase()
    return ['b', 'c0=' + lc(c), 'c-1=' + lc(g(-1)), 'c+1=' + lc(g(1)), 'c-2=' + lc(g(-2)), 'c+2=' + lc(g(2)),
      'c-1c0=' + lc(g(-1) + c), 'c0c+1=' + lc(c + g(1)), 'c+1c+2=' + lc(g(1) + g(2)), 'c-2c-1=' + lc(g(-2) + g(-1)),
      't0=' + charType(c), 't-1=' + (i - 1 >= 0 ? charType(g(-1)) : 'BOS'), 't+1=' + (i + 1 < n ? charType(g(1)) : 'EOS')]
  })
}
export function crfTags(model, text) {
  const { labels, trans, state } = model.crf
  const feats = crfFeatures(text)
  const L = labels.length
  if (!feats.length) return []
  const emit = feats.map(fs => { const e = new Float64Array(L); for (const f of fs) { const v = state.get(f); if (v) for (let l = 0; l < L; l++) e[l] += v[l] } return e })
  let score = Float64Array.from(emit[0])
  const back = []
  for (let t = 1; t < emit.length; t++) {
    const next = new Float64Array(L), bp = new Int32Array(L)
    for (let j = 0; j < L; j++) {
      let best = -Infinity, arg = 0
      for (let i = 0; i < L; i++) { const s = score[i] + trans[i][j]; if (s > best) { best = s; arg = i } }
      next[j] = best + emit[t][j]; bp[j] = arg
    }
    back.push(bp); score = next
  }
  let last = 0
  for (let j = 1; j < L; j++) if (score[j] > score[last]) last = j
  const path = [last]
  for (let t = back.length - 1; t >= 0; t--) path.unshift(back[t][path[0]])
  return path.map(i => labels[i])
}
// BIO → span(UTF-16 오프셋). 한국어·ASCII 입력은 코드포인트와 같다.
export function crfSpans(model, text) {
  const tags = crfTags(model, text)
  const chars = Array.from(text.normalize('NFC'))
  const offsets = []
  let pos = 0
  for (const c of chars) { offsets.push(pos); pos += c.length }
  offsets.push(pos)
  const spans = []
  let cur = null
  tags.concat('O').forEach((t, i) => {
    if (cur && (t === 'O' || t.startsWith('B-') || t.slice(2) !== cur.label)) { spans.push({ ...cur, end: offsets[i], text: text.normalize('NFC').slice(cur.start, offsets[i]) }); cur = null }
    if (t.startsWith('B-') || (t.startsWith('I-') && !cur)) cur = { label: t.slice(2), start: offsets[i] }
  })
  return spans.map(s => ({ ...s, text: s.text.trim() })).filter(s => s.text)
}
