// Kaggle 추론 이관 공통(2026-12-07). 요청 해시·기록/재생 가짜 Ollama·가명 처리·JSONL.
// 원칙: 프롬프트를 여기서 다시 만들지 않는다. 기존 채점 코드가 실제로 보내는 /api/chat 본문을 그대로 받아 적고(export),
// Kaggle이 그 본문을 그대로 보내 얻은 원문을 기존 코드에 그대로 돌려준다(replay).
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const HERE = dirname(fileURLToPath(import.meta.url))
export const FINETUNE = dirname(HERE)
export const UPLOAD_ROOT = `${HERE}/upload` // Kaggle에 올리는 폴더(가명 처리된 요청만)
export const LOCAL_ROOT = `${HERE}/local` // 로컬 전용(가명 대응표·원본 요청·결과). 올리지 않는다. .gitignore

// 고정 엔진(바꾸지 않는다). 값의 근거: D:\models\v2-e2-q4_k_m.gguf sha256 = Ollama 블롭 이름(ollama show --modelfile의 FROM),
// modelfileSha = `ollama show <모델> --modelfile`에서 # 줄과 FROM 줄을 뺀 나머지(TEMPLATE·PARAMETER)의 sha256.
export const ENGINE = {
  ollamaVersion: '0.40.16',
  contextLength: 4096, // num_ctx를 안 보내는 요청(답변 생성)의 서버 기본값. 로컬 dev-ollama 기본값(ollama ps 4096)과 맞춘다
  numParallel: 1, // 로컬 dev-ollama와 같게(OLLAMA_NUM_PARALLEL=1, 한 번에 한 요청)
  flashAttention: false, // 로컬 서버 로그 OLLAMA_FLASH_ATTENTION:false. GPU에서 자동으로 켜지지 않게 명시한다
  kvCacheType: '', // 로컬 기본값(f16)
  models: {
    'ttech-planner-v2-e2': { source: 'gguf', ggufFile: 'v2-e2-q4_k_m.gguf', ggufSha: '343058bde8336d9be6e6ac0142026939c7891ca4e6c7695a1677e7b6bc8e818e',
      ggufBytes: 4683073664, modelfile: 'Modelfile.e2', modelfileSha: '948264655b84094921f63684e873d6fe23294b80b1be85bc35e5519dd95049da' },
    // e3(2026-12-09 등록): 템플릿·파라미터는 e2와 같다(ollama show 비교, FROM 줄만 다름)
    'ttech-planner-v2-e3': { source: 'gguf', ggufFile: 'v2-e3-q4_k_m.gguf', ggufSha: '7a211f7a514b6d87110b54a8a8ec725c760a276abfab4baede1bd919e9e7acfb',
      ggufBytes: 4683073664, modelfile: 'Modelfile.e3', modelfileSha: '948264655b84094921f63684e873d6fe23294b80b1be85bc35e5519dd95049da' },
    'qwen2.5:7b': { source: 'pull', ggufSha: '2bada8a7450677000f678be90653b85d364de7db25eb5ea54136ada5f3933730',
      modelfileSha: 'e496b53d8935defa99131453b75689cfb934d017b691d1ec631c11fa3ce9437d' },
  },
}

export const sha256 = value => createHash('sha256').update(value).digest('hex')
// 키 순서와 무관한 직렬화(해시용)
export const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
    : JSON.stringify(value)
// 요청 해시: 출력에 영향을 주는 칸만(model·messages·format·options). stream·keep_alive는 뺀다.
export const requestSha = body => sha256(canonical({ model: body.model, messages: body.messages, format: body.format ?? null, options: body.options ?? null }))

export const readJsonl = file => existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(Boolean).map(l => JSON.parse(l)) : []
export const writeJsonl = (file, rows) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, rows.map(r => JSON.stringify(r) + '\n').join('')) }
export const writeJson = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 1) + '\n') }
export const arg = (args, name, fallback = null) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback

export function kindOf(body) {
  const props = body.format?.properties ?? {}
  if (props.requests) return body.options?.temperature > 0 ? 'plan-second' : 'plan'
  if (props.answer) return 'answer'
  return 'other'
}
// 사람이 읽을 질문(로컬 색인용)
export function questionOf(body) {
  const last = String(body.messages?.at(-1)?.content ?? '')
  const m = last.match(/질문: ([^\n]*)$/u)
  if (m) return m[1]
  try { const o = JSON.parse(last); return o.question ?? o.질문 ?? null } catch { return null }
}

// JSON 스키마를 만족하는 가장 작은 값(기록할 때 돌려줄 자리 채움 답). 실행 경로를 바꾸지 않도록 형식만 맞춘다.
export function placeholderFor(schema) {
  if (!schema || typeof schema !== 'object') return {}
  if (schema.enum) return schema.enum[0]
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'object' || schema.properties) return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map(k => [k, placeholderFor(schema.properties?.[k])]))
  if (type === 'array') return Array.from({ length: Math.max(schema.minItems ?? 0, 0) }, () => placeholderFor(schema.items))
  if (type === 'string') return schema.minLength ? 'x'.repeat(schema.minLength) : 'x'
  if (type === 'boolean') return false
  if (type === 'integer' || type === 'number') return schema.minimum ?? 0
  return null
}

// Ollama 응답 모양(ollamaChat·generate.mjs가 읽는 것은 message.content뿐)
export const ollamaReply = (model, content, extra = {}) => ({ model, created_at: new Date().toISOString(), message: { role: 'assistant', content }, done: true, done_reason: 'stop', ...extra })

// 가짜 Ollama(HTTP). handler(body) → { content, extra } 또는 null(모름 → 500)
export async function startStub(handler, { host = '127.0.0.1' } = {}) {
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', c => { raw += c })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url !== '/api/chat') { res.statusCode = 404; return res.end(JSON.stringify({ error: `stub: ${req.url} 없음` })) }
      let body
      try { body = JSON.parse(raw) } catch { res.statusCode = 400; return res.end(JSON.stringify({ error: 'stub: JSON 아님' })) }
      const got = handler(body)
      if (!got) { res.statusCode = 500; return res.end(JSON.stringify({ error: 'stub: 기록에 없는 요청' })) }
      res.end(JSON.stringify(ollamaReply(body.model, got.content, got.extra)))
    })
  })
  await new Promise(r => server.listen(0, host, r))
  return { server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) }
}
// generate.mjs처럼 fetch를 주입받는 코드용(같은 handler)
export const stubFetch = handler => async (_url, init) => {
  const body = JSON.parse(init.body)
  const got = handler(body)
  if (!got) return new Response(JSON.stringify({ error: 'stub: 기록에 없는 요청' }), { status: 500 })
  return new Response(JSON.stringify(ollamaReply(body.model, got.content, got.extra)), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

// ── 가명 처리 ──
// 업체·직원 이름을 같은 종류의 가상 이름으로 일관되게 바꾼다(같은 이름 → 늘 같은 가명). 대응표는 local/에만 둔다.
// 가명 풀: 실재 대기업 이름·학습 데이터(v2/data)·평가 질문에 없는 지어낸 이름. export가 실제 내보낼 글에 가명이 원래 들어 있으면 멈춘다(역변환 모호).
const POOL = {
  hangul: ['다올정밀', '세움소재', '하람바이오', '누베물산', '온결에너지', '라온항공', '미르케미칼', '보람은행', '아라중공업', '솔빛화학', '청람전자',
    '가람로직스', '이음시스템', '단비제약', '버금건설', '여울식품', '마루통신', '나래정보', '해솔디스플레이', '진솔모터스', '두레기계', '한울상선', '초롱엔지니어링', '든솔산업'],
  latinHangul: ['QJ소재', 'VX통신', 'ZB식품', 'WM조선', 'QJ패널', 'QJ배터리', 'VX반도체', 'RT상사', 'NX물산', 'JQ중공업'],
  hangulLatin: ['다솜QDI', '다솜QDS', '누리VX', '마중ZT', '하늬JR'],
  latinSpace: ['QJ DMX', 'VR TNX', 'ZK PLD'],
  latin: ['QX', 'ZV', 'JR', 'XQ'],
  person: ['탁예준', '편서율', '여하윤', '봉지후', '함도현', '국시온', '엄채원', '변우진', '남윤슬', '표이안', '설가온', '추하린', '어서준', '방예린', '도은호', '명지안', '석다인', '음태린', '피재율', '경소담', '용해찬', '빈다올', '염나은', '육로하'],
}
const shapeOf = name => /^[A-Za-z]+$/u.test(name) ? 'latin' : /^[A-Za-z]+ [A-Za-z]+$/u.test(name) ? 'latinSpace'
  : /^[A-Za-z]+[가-힣]/u.test(name) ? 'latinHangul' : /^[가-힣]+[A-Za-z]+$/u.test(name) ? 'hangulLatin' : 'hangul'
const GENERIC = new Set(['관리자', '데모 관리자', '개인업무 테스트', '개인업무테스트']) // 사람·업체 이름이 아닌 역할·시험 문자열
const baseName = n => String(n).replace(/\s+\([^)]*\)$/u, '').trim()
const givenName = n => n.slice(1)
const COMMON_GIVEN = new Set(['하늘']) // 이름만으로는 일반 낱말(‘하늘’)과 구별이 안 된다
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

// names: { companies, people }(names-db.json 모양), companyAliases: { 정식: [별칭] }
export function buildMapping({ companies, people }, companyAliases = {}) {
  const used = { hangul: 0, latinHangul: 0, hangulLatin: 0, latinSpace: 0, latin: 0, person: 0 }
  const take = shape => {
    const pool = POOL[shape]
    if (used[shape] >= pool.length) throw new Error(`가명 풀 부족: ${shape}`)
    return pool[used[shape]++]
  }
  const company = {}, person = {}, given = {}
  for (const name of [...new Set(companies)].filter(n => !GENERIC.has(n)).sort()) company[name] = take(shapeOf(name))
  const alias = {}
  for (const [official, list] of Object.entries(companyAliases)) if (company[official]) for (const a of list) if (a.trim().length >= 2) alias[a] = company[official]
  for (const name of [...new Set(people.map(baseName))].filter(n => !GENERIC.has(n) && /^[가-힣]{2,4}$/u.test(n)).sort()) {
    person[name] = take('person')
    if (givenName(name).length >= 2 && !COMMON_GIVEN.has(givenName(name))) given[givenName(name)] = givenName(person[name])
  }
  return { version: 1, company, alias, person, given }
}

function compile(pairs, givenPairs) {
  // 긴 것부터, 한 번에(바꾼 결과를 다시 바꾸지 않는다). 영문은 앞뒤가 영문이 아닐 때만.
  // 성을 뺀 이름(‘도윤씨’·‘지민이랑’)은 낱말 첫머리(앞이 한글이 아님)에서만 바꾼다. 일반 낱말과 같은 이름(COMMON_GIVEN)은 바꾸지 않는다.
  const alts = [...pairs.map(([from]) => ({ from, re: `${/^[A-Za-z]/u.test(from) ? '(?<![A-Za-z])' : ''}${esc(from)}${/[A-Za-z]$/u.test(from) ? '(?![A-Za-z])' : ''}` })),
    ...givenPairs.map(([from]) => ({ from, re: `(?<![가-힣])${esc(from)}` }))].sort((a, b) => b.from.length - a.from.length)
  const table = new Map([...pairs, ...givenPairs])
  const re = alts.length ? new RegExp(alts.map(a => a.re).join('|'), 'gu') : null
  return text => re ? String(text).replace(re, m => table.get(m) ?? m) : String(text)
}
export function pseudonymizer(map) {
  const fwdPairs = [...Object.entries(map.company), ...Object.entries(map.alias), ...Object.entries(map.person)]
  const forward = compile(fwdPairs, Object.entries(map.given))
  // 역변환: 가명 → 정식 이름(별칭은 정식 이름으로 돌아간다. 모델 출력 칸에는 정식 이름만 쓰므로 문제 없다)
  const backward = compile([...Object.entries(map.company), ...Object.entries(map.person)].map(([a, b]) => [b, a]), Object.entries(map.given).map(([a, b]) => [b, a]))
  const fakes = [...Object.values(map.company), ...Object.values(map.person)]
  const reals = [...Object.keys(map.company), ...Object.keys(map.alias), ...Object.keys(map.person), ...Object.keys(map.given)]
  const givens = new Set(Object.keys(map.given))
  const contains = (text, name) => new RegExp(`${givens.has(name) ? '(?<![가-힣])' : ''}${/^[A-Za-z]/u.test(name) ? '(?<![A-Za-z])' : ''}${esc(name)}${/[A-Za-z]$/u.test(name) ? '(?![A-Za-z])' : ''}`, 'u').test(text)
  return {
    forward, backward,
    collisions: text => fakes.filter(f => contains(text, f)), // 원문에 가명이 이미 있으면 역변환이 모호
    leaks: text => reals.filter(r => contains(text, r)), // 바꾼 뒤 남은 실제 이름
  }
}
// 요청 가명 처리: 고정 문구(시스템 프롬프트·고정 예시)는 코드 상수라 그대로 두고, 데이터가 들어가는 마지막 메시지만 바꾼다.
// all: 시스템(첫 메시지)을 뺀 모든 메시지(예시 찾아주기 실험: 학습 예시에 실제 업체 이름이 있다)
export function pseudonymizeBody(body, p, { all = false } = {}) {
  const messages = body.messages.map((m, i) => i === body.messages.length - 1 || (all && i > 0) ? { ...m, content: p.forward(m.content) } : m)
  return { ...body, messages }
}

// 결과 재사용(2026-12-07 사용자 지시: 요청 해시가 같으면 다시 추론하지 않는다)
// 라벨의 Kaggle 결과 → Map(원본 요청 해시 → { id, content, ms }). 가명 요청의 결과면 정식 이름으로 되돌린다.
export function outputsFileFor(label) {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  return [`D:/models/outputs-${label}.jsonl`, `${home}/Downloads/outputs-${label}.jsonl`].find(f => existsSync(f)) ?? null
}
export function loadAnswers(label, outputsFile = outputsFileFor(label)) {
  if (!outputsFile) throw new Error(`${label}의 outputs 파일이 없다(D:/models 또는 내려받기 폴더의 outputs-${label}.jsonl)`)
  const dir = `${LOCAL_ROOT}/${label}`
  const index = readJsonl(`${dir}/index.jsonl`)
  const map = existsSync(`${dir}/mapping.json`) ? JSON.parse(readFileSync(`${dir}/mapping.json`, 'utf8')) : null
  const p = map ? pseudonymizer(map) : null
  const byId = new Map(index.map(r => [r.id, r]))
  const answers = new Map(); let reversed = 0, rawRows = 0
  for (const o of readJsonl(outputsFile)) {
    const row = byId.get(o.id)
    if (!row) throw new Error(`${label} index에 없는 id: ${o.id}`)
    if (o.error) continue // 실패한 요청은 기록에 없는 요청으로 처리된다
    let content = o.content
    if (o.sha === row.sha && row.sha !== row.shaOrig) { content = p.backward(content); reversed++ }
    else if (o.sha === row.shaOrig) rawRows++
    else throw new Error(`요청 해시가 맞지 않는다(${label} ${o.id}): 다른 export의 결과이거나 요청이 바뀌었다`)
    answers.set(row.shaOrig, { id: o.id, content, ms: Math.round((o.total_duration ? o.total_duration / 1e6 : o.seconds * 1000)) })
  }
  return { answers, reversed, rawRows, outputsFile, indexCount: index.length }
}
