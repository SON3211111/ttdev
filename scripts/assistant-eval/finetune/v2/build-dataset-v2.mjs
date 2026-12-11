// 스키마 v2 학습 데이터 2단계(2026-12-04): 작성자 답(v2/data/answers/*.jsonl) + spec → 자동 검증 → train/val(채팅 형식).
// 정답 = spec의 요청 + 질문에 실제로 쓴 말(status_text·period_text, 주제어는 spec 값이 질문에 있어야 함).
// 자동 검증(사람 대신):
//  1) 형식: 옮겨 적은 말이 질문의 부분 문자열인가, spec의 업체·직원(또는 지시한 별칭)이 질문이나 이전 조건에 나오는가
//  2) 의미: 실제 서버 어댑터(assistant-llm-v2.mjs)로 ‘질문+정답’과 ‘spec’을 각각 실행 호출로 바꿔 같은지 비교
//     - 업무 목록·건수: workListCall(v1 서버 규칙: 상태·기간 정의, ‘내/제가’ 고정, 이름 확인) 결과 조건 = spec이 뜻하는 조건
//     - 묶음·회의록·보고·조직·비교: 같은 어댑터에 근거 말이 있을 때와 없을 때 호출이 같은지(기간 말이 spec 기간으로 풀리는지)
//  3) 평가 세트 오염: persona·blind·blind-v2·R{N}·e2e·사용자 회귀 문장과 같으면(공백·문장부호 무시) 버림
//  4) 중복 질문 제거
// 학습 입력 = 서버가 보내는 것(planMessagesV2: 시스템 + 사용자 메시지, 별칭 포함). 출력 = {"requests":[v2 요청…]}
// 사용: node v2/build-dataset-v2.mjs            → train/val/rejects 전체
//       node v2/build-dataset-v2.mjs --only claude-03 → 그 답 파일만 검사, data/check-claude-03.jsonl에 거른 사유만 쓴다(train·val은 건드리지 않음)
import { canonicalPeriod } from '../../../../backend-next/team/assistant-canonical.mjs'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { BASE_V2, BASE_V2_WIDE, planMessagesV2, workListCall, workGroupCall, workCompareCall, meetingToolCall, reportCall, orgCall, turnRecordV2, serverContextV2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'
import { validateQueryPlan } from '../../../../backend-next/team/assistant-query-plan.mjs'
import { companiesInQuestion, periodOf } from '../../../../backend-next/team/assistant-llm-path.mjs'
import { companyAliasesFor, personAliasesFor } from '../../../../backend-next/team/assistant-aliases.mjs'
import { COMPANIES, PEOPLE } from './names-v2.mjs'

const dir = new URL('./data/', import.meta.url)
const today = '2026-12-04'
const viewerName = '나사용자'
// e3 보강 spec(2026-12-07, make-specs-e3.mjs)은 뒤에 붙인다(기존 spec 순서·검증 몫은 그대로).
const specs = [...JSON.parse(readFileSync(new URL('./specs.json', dir), 'utf8')),
  ...(existsSync(new URL('./specs-e3.json', dir)) ? JSON.parse(readFileSync(new URL('./specs-e3.json', dir), 'utf8')) : []),
  // e4 보강 spec(2026-12-11, make-specs-e4.mjs)
  ...(existsSync(new URL('./specs-e4.json', dir)) ? JSON.parse(readFileSync(new URL('./specs-e4.json', dir), 'utf8')) : []),
  // e5 보강 spec(2026-12-11, make-specs-e5.mjs, id G…)
  ...(existsSync(new URL('./specs-e5.json', dir)) ? JSON.parse(readFileSync(new URL('./specs-e5.json', dir), 'utf8')) : [])]
const byId = new Map(specs.map(s => [s.id, s]))
const allCompanies = [...new Set([...COMPANIES, 'LG CNS', '포스코', '현대자동차', 'SK하이닉스'])]
const allPeople = [...PEOPLE, viewerName]
const companyAliases = companyAliasesFor(allCompanies)
const personAliases = personAliasesFor(allPeople)
// e4(2026-12-11): 넓힌 형식으로 만든다(include_zero 칸, 넓힌 시스템 문장). 예전 형식이 필요하면 V2_NARROW=1.
const wide = process.env.V2_NARROW !== '1'
if (wide) process.env.ASSISTANT_V2_WIDE = '1'
// e4 spec(F…)은 지금 서버 경로(v3 확정 계획: 상태는 모델 토큰, 날짜는 canonicalPeriod)로 검산한다. 앞 spec은 예전 그대로.
const archSpec = spec => /^[FG]/u.test(String(spec.id))
const fieldOrder = Object.keys(wide ? BASE_V2_WIDE : BASE_V2)

// ── 평가 세트 문장(오염 검사). 파일이 없으면 멈춘다 ──
const norm = s => String(s).replace(/[\s?.!~,'"·…]+/gu, '').toLowerCase()
const evalTexts = new Set()
const finetune = new URL('../', import.meta.url)
const need = url => { if (!existsSync(url)) throw new Error(`평가 세트 없음: ${url.pathname}`); return readFileSync(url, 'utf8') }
for (const c of JSON.parse(need(new URL('../stress/persona/persona-questions-20261203.json', finetune)))) for (const t of c.turns) evalTexts.add(norm(t))
for (const file of ['bench/blind/questions.jsonl', 'bench/blind-v2/questions.jsonl']) for (const line of need(new URL(file, finetune)).split('\n').filter(Boolean)) for (const t of JSON.parse(line).turns) evalTexts.add(norm(t))
for (const round of readdirSync(new URL('bench/rounds/', finetune), { withFileTypes: true }).filter(d => d.isDirectory() && /^R\d+$/u.test(d.name))) {
  const file = new URL(`bench/rounds/${round.name}/questions.jsonl`, finetune)
  if (existsSync(file)) for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) for (const t of JSON.parse(line).turns) evalTexts.add(norm(t))
}
for (const file of ['bench/sets/persona.mjs', 'bench/sets/e2e-cases.txt']) for (const m of need(new URL(file, finetune)).matchAll(/['"]([^'"\n]{4,120})['"]/gu)) evalTexts.add(norm(m[1]))
for (const file of ['llm-user-regression.mjs', 'llm-basic-e2e.mjs', 'llm-extra-cases.mjs']) {
  const url = new URL(`../stress/${file}`, finetune)
  if (existsSync(url)) for (const m of readFileSync(url, 'utf8').matchAll(/'([^'\n]{4,120})'/gu)) evalTexts.add(norm(m[1]))
}

// ── 작성자 답 ──
const answers = []
const answerDir = new URL('./answers/', dir)
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null
if (existsSync(answerDir)) for (const name of readdirSync(answerDir).filter(f => f.endsWith('.jsonl') && (!only || f === `${only}.jsonl`)).sort()) {
  for (const [index, line] of readFileSync(new URL(name, answerDir), 'utf8').split(/\r?\n/u).entries()) {
    if (!line.trim()) continue
    try { answers.push({ ...JSON.parse(line), source: `${name}:${index + 1}` }) } catch { answers.push({ source: `${name}:${index + 1}`, parseError: true }) }
  }
}

// ── 말투 변형(2026-12-04): 실제 직원 말투(붙여쓰기·반말 줄임·흔한 오타)에 대비해 학습 몫 답 일부를 자동으로 바꿔 한 번 더 넣는다 ──
// 같은 바꾸기를 질문과 근거 말(status_text·period_text)에 똑같이 적용하고, 원래 답과 같은 검사를 모두 거친다.
// 검증 몫(val)은 작성자 원문만 둔다. 변형에서 걸러진 것은 data/noise-rejects.jsonl(서버가 못 읽는 말투를 찾는 단서).
const valIds = new Set(specs.filter((_, index) => index % 10 === 3).map(s => s.id))
const hash = text => { let h = 2166136261; for (const ch of text) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0 } return h }
const NOISE = {
  space: [[/\s+(?=(?:중|개|건|주|달|명|거|것|쪽)(?![가-힣]{2}))/gu, ''], [/(몇|이번|지난|다음|이|그|저)\s+(?=[가-힣])/gu, '$1']],
  casual: [[/(보여|알려|찾아|뽑아|정리해)\s*주(?:세요|실래요|시겠어요|실\s*수\s*있을까요|시겠습니까)/gu, '$1줘'], [/있(?:나요|을까요|어요|습니까)/gu, '있음'], [/(?:인가요|일까요|이에요|예요|입니까)/gu, '임'], [/[.?!]+$/u, '']],
  typo: [[/결재/gu, '결제'], [/됐/gu, '됬'], [/몇\s*개/gu, '몇게'], [/어떻게/gu, '어떻해'], [/([가-힣])줘/gu, '$1조']],
}
function noisy(a) {
  const h = hash(`${a.id}|${a.question}`)
  if (h % 100 >= 35) return null // 학습 몫 답의 약 35%
  const kinds = Object.keys(NOISE).filter((_, i) => (h >> (8 + i)) & 1)
  const use = kinds.length ? kinds : [Object.keys(NOISE)[h % 3]]
  const apply = text => use.reduce((t, kind) => NOISE[kind].reduce((x, [re, to]) => x.replace(re, to), t), String(text ?? ''))
  const question = apply(a.question).trim()
  if (!question || question === a.question) return null
  return { ...a, question, status_text: apply(a.status_text), period_text: apply(a.period_text), noise: use.join('+'), source: `noise-${a.source}` }
}
if (!only) for (const a of [...answers]) if (!a.parseError && !valIds.has(a.id)) { const n = noisy(a); if (n) answers.push(n) }

const key = s => String(s).replace(/\s+/gu, '').toLowerCase()
const has = (question, text) => !text || question.includes(text)
const ordered = r => Object.fromEntries(fieldOrder.map(k => [k, r[k] ?? (k === 'include_zero' ? false : undefined)]))

// spec이 뜻하는 업무 조건(서버 코드를 거치지 않고 spec 값으로 직접 계산) — v1 build-dataset과 같은 규칙 + 정렬
// phrase: 날짜 표현 spec(e3, period=none + 기준 표현)이면 그 표현을 서버 해석기로 풀어 기대 기간으로 쓴다(작성자 표현도 같은 해석기로 풀려 같아야 한다).
function expectedWork(r, context, phrase = '', arch = false) {
  const range = arch ? canonicalPeriod({ ...r, period_text: phrase }, { today, context, question: phrase }).range : periodOf({ ...r, period_text: phrase }, { today, context, question: phrase })
  return { status: r.overdue && ['all', 'done'].includes(r.status) ? 'open' : r.status, overdue: Boolean(r.overdue),
    period: range ? { start: range.start ?? null, end: range.end ?? null, field: r.date_field } : null,
    scope: r.scope === 'company' ? 'company' : r.scope === 'my_team' ? 'team' : 'authorized',
    person: r.scope === 'self' ? viewerName : r.person || null,
    companies: r.include_companies.length ? r.include_companies : undefined, excludeCompanies: r.exclude_companies, keyword: r.keyword || null,
    sort: r.output === 'list' && ['due_asc', 'due_desc'].includes(r.sort) ? r.sort.slice(4) : null }
}
const actualWork = plan => ({ status: plan.filters.status, overdue: Boolean(plan.filters.overdue),
  period: plan.filters.period ? { start: plan.filters.period.start ?? null, end: plan.filters.period.end, field: plan.filters.period.field } : null, scope: plan.scope,
  person: plan.filters.person, companies: plan.filters.companies?.length ? plan.filters.companies : undefined, excludeCompanies: plan.filters.excludeCompanies ?? [],
  keyword: plan.filters.keyword ?? null, sort: plan.sort?.direction ?? null })

// 질문+정답 → 실행 호출, spec → 실행 호출. 다르면 사유 문자열
function semanticProblem(spec, requests, question, record) {
  const ctxFor = i => serverContextV2(record, i)
  const arch = archSpec(spec)
  const workCtx = i => ({ question, today, viewerName, companies: allCompanies, context: ctxFor(i), people: allPeople, companyAliases, personAliases, arch })
  const action = requests[0].action
  if (['ask', 'unsupported'].includes(action)) return null
  if (requests.length > 1) {
    // 업무가 아닌 요청이 섞이면(예: 인원 수 + 부서 목록) 서버처럼 요청마다 따로 실행하므로 요청마다 대조한다(2026-12-07)
    if (!requests.every(r => r.action === 'work')) {
      if (requests.length !== spec.requests.length || requests.some((r, i) => r.action !== spec.requests[i].action)) return '요청 종류 불일치'
      for (const [i, r] of requests.entries()) { const p = semanticProblem({ ...spec, requests: [spec.requests[i]] }, [r], question, record); if (p) return `요청 ${i + 1} ${p}` }
      return null
    }
    const call = workCompareCall(requests, workCtx)
    if (!call) return '비교로 묶이지 않음'
    for (const [i, plan] of call.plans.entries()) {
      validateQueryPlan(plan)
      const want = expectedWork({ ...spec.requests[i], output: 'list', sort: 'due_asc' }, ctxFor(i), spec.phrase ?? '', arch), have = actualWork(plan)
      if (JSON.stringify(have) !== JSON.stringify(want)) return `비교 ${i + 1} 불일치: 질문→${JSON.stringify(have)} / spec→${JSON.stringify(want)}`
    }
    return null
  }
  const [r] = requests, s = { ...spec.requests[0], status_text: '', period_text: spec.phrase ?? '' }
  const same = (a, b, label) => JSON.stringify(a) === JSON.stringify(b) ? null : `${label} 불일치: 질문→${JSON.stringify(a)} / spec→${JSON.stringify(b)}`
  const ctx = { today, context: ctxFor(0), question, arch }
  if (action === 'work' && r.output === 'group_count') return same(workGroupCall(r, ctx), workGroupCall(s, { today, context: ctxFor(0), question: spec.phrase ?? '', arch }), '묶음')
  if (action === 'work') {
    const plan = validateQueryPlan(workListCall(r, workCtx(0)))
    return same(actualWork(plan), expectedWork(spec.requests[0], ctxFor(0), spec.phrase ?? '', arch), '업무')
  }
  if (action === 'meeting') return same(meetingToolCall(r, ctx), meetingToolCall(s, { today, context: ctxFor(0), arch }), '회의록')
  if (action === 'report') return same(reportCall(r, ctx), reportCall(s, { today, context: ctxFor(0), arch }), '업무보고')
  if (action === 'org') return same(orgCall(r), orgCall(s), '조직')
  return `알 수 없는 action ${action}`
}

const kept = [], rejects = [], noiseRejects = [], seen = new Set()
for (const a of answers) {
  const reject = reason => (a.noise ? noiseRejects : rejects).push({ source: a.source, id: a.id, question: a.question, reason, ...(a.noise ? { noise: a.noise } : {}) })
  if (a.parseError) { reject('JSON 오류'); continue }
  const spec = byId.get(a.id)
  if (!spec) { reject('없는 spec id'); continue }
  const question = String(a.question ?? '').trim()
  if (!question || question.length > 300) { reject('빈 질문·너무 긴 질문'); continue }
  // 변형은 원문과 띄어쓰기·문장부호만 달라도 학습에 쓴다(말투 차이가 바로 그것). 그래서 변형끼리만 글자 그대로 비교한다
  if (a.noise ? seen.has(`=${question}`) : seen.has(norm(question))) { reject('중복 질문'); continue }
  if (evalTexts.has(norm(question))) { reject('평가 세트와 같은 문장'); continue }
  const bad = ['status_text', 'period_text', 'keyword'].find(field => !has(question, a[field]))
  if (bad) { reject(`${bad}가 질문에 없음`); continue }
  if (spec.phrase && !String(a.period_text ?? '').trim()) { reject('날짜 표현(period_text)을 적지 않음'); continue }
  // 이전 조건(후속): spec.context(요청 하나 또는 비교 배열) → 서버 기록·LLM에 보일 모양
  const contextList = spec.context ? (Array.isArray(spec.context) ? spec.context : [spec.context]) : null
  const record = contextList ? turnRecordV2(contextList, { today }) : null
  const shown = contextList ? (contextList.length === 1 ? contextList[0] : contextList) : null
  // 이름: 지시한 표기(정식 이름 또는 별칭)가 질문에 있거나, 이전 조건에 있는 이름
  const contextNames = (contextList ?? []).flatMap(c => [...c.include_companies, ...c.exclude_companies, c.person]).filter(Boolean)
  const missing = spec.said.filter((said, i) => !key(question).includes(key(said)) && !contextNames.includes([...spec.companies, ...spec.people][i]))
  if (missing.length) { reject(`이름 누락: ${missing.join(',')}`); continue }
  // 정답: spec 요청 + 근거 말. 상태 말은 업무에서만, 기간 말은 기간이 있는 요청에만. 주제어는 spec 값이 질문에 있어야 한다
  // 주제어는 질문에 있어야 한다. 단 후속 질문이 이전 조건의 주제어를 그대로 이어받으면 다시 말하지 않아도 된다
  const contextKeywords = (contextList ?? []).map(c => c.keyword).filter(Boolean)
  if (spec.requests.some(r => r.keyword && !key(question).includes(key(r.keyword)) && !contextKeywords.includes(r.keyword))) { reject('주제어를 질문에 쓰지 않음'); continue }
  // 지시하지 않은 업체·직원 이름이 질문에 있으면 버린다(모델이 ‘질문에 나온 업체’를 무시하도록 배우지 않게)
  const extra = [...companiesInQuestion(question, allCompanies, companyAliases).filter(n => !spec.companies.includes(n) && !contextNames.includes(n)),
    ...companiesInQuestion(question, allPeople, personAliases).filter(n => n !== viewerName && !spec.people.includes(n) && !contextNames.includes(n))]
  // 확인 질문·지원 밖 요청은 업체·사람을 말해도 정답이 같다(조회하지 않음)
  if (extra.length && !['ask', 'unsupported'].includes(spec.requests[0].action)) { reject(`지시 없는 이름: ${extra.join(',')}`); continue }
  const requests = spec.requests.map(r => ordered({ ...r,
    status_text: r.action === 'work' && r.status !== 'all' ? a.status_text ?? '' : '',
    period_text: (r.period !== 'none' && r.period !== 'previous') || spec.phrase ? a.period_text ?? '' : '' }))
  let problem
  try { problem = semanticProblem(spec, requests, question, record) } catch (error) { problem = `계획 오류: ${error.message}` }
  if (problem) { reject(problem); continue }
  seen.add(norm(question)); seen.add(`=${question}`)
  const messages = planMessagesV2(question, { companies: allCompanies, context: shown, people: allPeople, companyAliases, personAliases, wide })
  kept.push({ id: a.id, kind: spec.kind, action: spec.requests[0].action, source: a.source.split(':')[0],
    messages: [...messages, { role: 'assistant', content: JSON.stringify({ requests }) }] })
}

if (only) {
  writeFileSync(new URL(`./check-${only}.jsonl`, dir), rejects.map(r => JSON.stringify(r)).join('\n') + (rejects.length ? '\n' : ''))
  console.log(`[${only}] answers ${answers.length} → kept ${kept.length}, rejected ${rejects.length} (${answers.length ? Math.round(rejects.length / answers.length * 100) : 0}%) → data/check-${only}.jsonl`)
  process.exit(0)
}
// spec 단위로 train/val 나누기(같은 spec을 바꿔 쓴 질문이 양쪽에 들어가지 않게)
const train = kept.filter(k => !valIds.has(k.id)), val = kept.filter(k => valIds.has(k.id))
const jsonl = rows => rows.map(r => JSON.stringify({ messages: r.messages })).join('\n') + (rows.length ? '\n' : '')
writeFileSync(new URL('./train.jsonl', dir), jsonl(train))
writeFileSync(new URL('./val.jsonl', dir), jsonl(val))
writeFileSync(new URL('./noise-rejects.jsonl', dir), noiseRejects.map(r => JSON.stringify(r)).join('\n') + (noiseRejects.length ? '\n' : ''))
writeFileSync(new URL('./rejects.jsonl', dir), rejects.map(r => JSON.stringify(r)).join('\n') + (rejects.length ? '\n' : ''))
const tally = (rows, f) => Object.entries(rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] ?? 0) + 1; return m }, {})).map(([k, v]) => `${k}:${v}`).join(' ')
const noiseKept = kept.filter(k => k.source.startsWith('noise-')).length
console.log(`말투 변형 ${noiseKept + noiseRejects.length}개 → 학습에 ${noiseKept}개, 걸러짐 ${noiseRejects.length}개`, noiseRejects.length ? tally(noiseRejects, r => r.reason.split(':')[0]) : '')
console.log(`answers ${answers.length} → kept ${kept.length} (train ${train.length}, val ${val.length}), rejected ${rejects.length}`)
if (rejects.length) console.log('reject reasons', tally(rejects, r => r.reason.split(':')[0]))
if (kept.length) console.log('kept by action', tally(kept, k => k.action), '\nkept by kind', tally(kept, k => k.kind), '\nkept by source', tally(kept, k => k.source))
