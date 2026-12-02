// 합성 학습·검증·평가 데이터 생성기. 고정 seed로 재현 가능.
// 사용: node backend-next/nlu/data/generate.mjs [--seed 20261127]
// 출력: train.jsonl / val.jsonl / test.jsonl (+ review-sample.jsonl, stats.json)
import { writeFileSync } from 'node:fs'
import * as B from './banks.mjs'

const seedArg = process.argv.indexOf('--seed')
const SEED = seedArg > 0 ? Number(process.argv[seedArg + 1]) : 20261127
const SIZES = { train: 3000, val: 450, test: 450 }
const out = new URL('./', import.meta.url)

function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const rand = mulberry32(SEED)
export const fnv = s => { let h = 0x811c9dc5; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 } return h }
// 표현별 풀: 약 1/4이 eval 전용.
export const poolOf = s => fnv('pool:' + s) % 4 === 0 ? 'eval' : 'train'
const chance = p => rand() < p

class Ctx {
  constructor(mode) { this.mode = mode; this.usedEval = false }
  pick(list) {
    const allowed = this.mode === 'train' ? list.filter(x => poolOf(String(x)) === 'train') : list
    const items = allowed.length ? allowed : list
    const value = items[Math.floor(rand() * items.length)]
    if (poolOf(String(value)) === 'eval') this.usedEval = true
    return value
  }
}
const weighted = pairs => { const total = pairs.reduce((s, [, w]) => s + w, 0); let r = rand() * total; for (const [v, w] of pairs) { if ((r -= w) <= 0) return v } return pairs.at(-1)[0] }

// ── 조사: 템플릿의 "(은)" 등은 앞 글자의 받침에 맞춘다 ──
const josaPairs = { '은': ['은', '는'], '는': ['은', '는'], '이': ['이', '가'], '가': ['이', '가'], '을': ['을', '를'], '를': ['을', '를'], '과': ['과', '와'], '와': ['과', '와'], '이랑': ['이랑', '랑'], '랑': ['이랑', '랑'], '이나': ['이나', '나'] }
function hasBatchim(text) {
  const ch = text.trim().at(-1) ?? ''
  const code = ch.charCodeAt(0)
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0
  if (/[0-9]/u.test(ch)) return '0136780'.includes(ch) // 영,일,삼,육,칠,팔,공
  return /[a-z]/iu.test(ch) ? /[lmnr]/iu.test(ch) : false
}

// 조각 목록: { t, label? } → 텍스트와 span(UTF-16 오프셋, end exclusive)
function render(pieces) {
  let text = ''
  const spans = []
  pieces.forEach((piece, i) => {
    if (!piece.t) return
    let t = piece.t
    const josa = t.match(/^\((이랑|이나|은|는|이|가|을|를|과|와|랑)\)/u)
    if (josa) t = josaPairs[josa[1]][hasBatchim(text) ? 0 : 1] + t.slice(josa[0].length)
    if (text && !piece.glue && !/^[?!.,]/u.test(t) && !josa) text += piece.tight ? '' : ' '
    if (piece.label) spans.push({ start: text.length, end: text.length + t.length, label: piece.label, text: t })
    text += t
  })
  // 연속 공백을 하나로 줄이면서 span 위치를 함께 옮긴다.
  let clean = ''
  const map = new Array(text.length + 1)
  let space = true
  for (let i = 0; i < text.length; i++) {
    map[i] = clean.length
    if (/\s/u.test(text[i])) { if (!space) { clean += ' '; space = true } } else { clean += text[i]; space = false }
  }
  map[text.length] = clean.length
  if (clean.endsWith(' ')) clean = clean.slice(0, -1)
  return { text: clean, spans: spans.map(sp => ({ ...sp, start: map[sp.start], end: map[sp.end] })) }
}

// 템플릿을 조각으로 나눈다. vars: { N: pieces[], P: str, C: str, K: str, T: str, ... }
function fill(template, vars) {
  const pieces = []
  const re = /\{(N|P|P1|P2|C|K|T|S1|S2|S)\}/gu
  let last = 0
  for (const m of template.matchAll(re)) {
    if (m.index > last) pieces.push({ t: template.slice(last, m.index), glue: true })
    const v = vars[m[1]]
    if (Array.isArray(v)) pieces.push(...v.map((p, i) => i === 0 ? { ...p, glue: true } : p))
    else if (v) pieces.push({ t: v, glue: true, ...(vars.labels?.[m[1]] && { label: vars.labels[m[1]] }) })
    last = m.index + m[0].length
  }
  if (last < template.length) pieces.push({ t: template.slice(last), glue: true })
  if (pieces[0]) pieces[0] = { ...pieces[0], glue: false }
  return pieces
}
// 위 fill은 glue(공백 없음)로 붙이므로 템플릿 안의 공백이 그대로 유지된다.
function joinGlued(pieces) { return pieces }

const typos = [['업무', '업뮤'], ['보여줘', '보여죠'], ['몇 개', '몇게'], ['몇 건', '몇건'], ['완료', '완로'], ['알려줘', '알려쥬'], ['진행', '징행'], ['이번 주', '이번쭈'], ['마감', '마깜'], ['대기', '데기'], ['회의록', '회의룩']]
function noisy(pieces, tags) {
  return pieces.map(p => {
    if (p.label || !p.t) return p
    let t = p.t
    const usable = typos.filter(([a]) => t.includes(a))
    if (usable.length && chance(0.12)) { const [a, b] = usable[Math.floor(rand() * usable.length)]; t = t.replace(a, b); tags.add('typo') }
    if (chance(0.12) && /\s/u.test(t.trim())) { t = t.replace(/(\S)\s+(\S)/u, '$1$2'); tags.add('spacing') }
    return { ...p, t }
  })
}

const base = () => ({ domain: 'work', intent: 'list', status: 'none', overdue: 0, scope: 'none', date_field: 'none', group_by: 'none', dialogue: 'new', has_target: 0, personal: 0 })

// ── 상태 의미 조합: 상태 단어 × 연산자(제외·합집합·둘 다 아님·만) ──
const STATES = ['done', 'progress', 'waiting']
const statusSet = { open: ['progress', 'waiting'], done: ['done'], progress: ['progress'], waiting: ['waiting'], 'done+progress': ['done', 'progress'], 'done+waiting': ['done', 'waiting'] }
function composeStatus(ctx, status, nounPhrase, tags) {
  const include = statusSet[status]
  const excluded = STATES.filter(s => !include.includes(s))
  const options = []
  if (excluded.length === 1) options.push('exclude')        // 남은 둘 = 하나 제외
  if (include.length === 2) options.push('union')           // 둘 합집합
  if (include.length === 1) options.push('only', 'neither') // 하나만 = 나머지 둘 다 아님
  const op = options[Math.floor(rand() * options.length)]
  const word = s => ctx.pick(B.stateWords[s])
  if (op === 'exclude') { tags.add('negation'); tags.add('status-set'); return fill(ctx.pick(B.excludeOps), { S: word(excluded[0]), N: nounPhrase }) }
  if (op === 'union') { tags.add('status-set'); const [a, b] = rand() < 0.5 ? include : [...include].reverse(); return fill(ctx.pick(B.unionOps), { S1: word(a), S2: word(b), N: nounPhrase }) }
  if (op === 'neither') { tags.add('negation'); tags.add('double-negation'); const [a, b] = rand() < 0.5 ? excluded : [...excluded].reverse(); return fill(ctx.pick(B.neitherOps), { S1: word(a), S2: word(b), N: nounPhrase }) }
  return fill(ctx.pick(B.onlyOps), { S: word(include[0]), N: nounPhrase })
}
const stateSubject = { done: ['완료', '끝난 거', '완료 건수', '완료된 업무'], open: ['미완료', '남은 거', '안 끝난 거', '미완료 건수', '남은 일'], waiting: ['대기', '대기 건', '시작 안 한 거'], progress: ['진행 중인 거', '진행 건', '진행 중'] }
// 업체명: 기존 목록 + 절차적 이름(구성 요소 단위로 풀이 나뉜다)
function companyName(ctx) {
  const r = rand()
  if (r < 0.45) return ctx.pick(B.companies)
  if (r < 0.88) return ctx.pick(B.companyHead) + ctx.pick(B.companyTail)
  return ctx.pick(B.latinCompanies)
}

// ── 업무 질문 ──
function workExample(ctx, forced = {}) {
  const tags = new Set()
  const y = base()
  y.intent = forced.intent ?? weighted([['list', 34], ['count', 24], ['priority', 7], ['assignee', 7], ['aggregate', 12], ['compare', 7], ['summary', 6], ['history', 3]])
  const needsTarget = ['assignee', 'history'].includes(y.intent) || (y.intent === 'summary' && chance(0.6))
  // 상태
  y.status = forced.status ?? (y.intent === 'priority' ? weighted([['none', 70], ['open', 30]]) : weighted([['none', 30], ['open', 18], ['done', 15], ['progress', 8], ['waiting', 8], ['all', 8], ['done+progress', 4], ['done+waiting', 3]]))
  y.overdue = forced.overdue ?? (['none', 'open'].includes(y.status) && y.intent !== 'priority' && chance(0.16) ? 1 : 0)
  if (y.overdue) y.status = 'none'
  // 범위·대상
  const subject = forced.subject ?? weighted([['none', 26], ['self', 15], ['my_team', 15], ['company', 14], ['team', 22], ['person', 8]])
  if (['self', 'my_team', 'company'].includes(subject)) y.scope = subject
  const target = needsTarget ? weighted([['company', 55], ['keyword', 25], ['both', 20]]) : weighted([['none', 62], ['company', 22], ['keyword', 11], ['both', 5]])
  y.has_target = target === 'none' ? 0 : 1
  // v3: 업체 제외(상태 유지) — 제외된 업체는 검색 대상이 아니다.
  const excludeEntity = target === 'company' && ['list', 'count', 'priority'].includes(y.intent) && !forced.status && chance(0.5)
  if (excludeEntity) { y.has_target = 0; tags.add('entity-exclusion'); if (y.status === 'none' && !y.overdue && chance(0.65)) y.status = ctx.pick(['progress', 'waiting', 'done', 'open']) }
  // v3: 개인 기록(본인이 직접 적은 업무)과 배정 업무의 대조
  const personal = subject === 'self' && !forced.subject && ['list', 'count'].includes(y.intent) && chance(0.45)
  if (personal) { y.personal = 1; tags.add('personal-record') }
  // 기간·날짜 기준
  const hasPeriod = y.intent !== 'compare' && chance(0.6)
  const periodText = hasPeriod ? ctx.pick(B.periods) : null
  if (periodText && chance(0.3) && y.intent !== 'aggregate') y.date_field = chance(0.75) ? 'due' : 'start'
  if (periodText && /~|부터|\d+\/\d+/u.test(periodText)) tags.add('date-range')

  // 명사구: 업무 명사 → (기간 기준) → (상태|지연)
  const noun = ctx.pick(B.nouns)
  let phrase = [{ t: noun }]
  if (y.date_field !== 'none') phrase = fill(ctx.pick(y.date_field === 'due' ? B.due : B.start), { P: periodText, N: phrase })
  if (y.overdue) {
    // v3: 암시적 기한 초과 표현("끝났어야 하는데 아직 못 끝낸")을 일부 섞는다.
    const implied = chance(0.45) ? (chance(0.6) ? [ctx.pick(B.overdueWhen), ctx.pick(B.overdueShould), ctx.pick(B.overdueLink), ctx.pick(B.overdueStill), ctx.pick(B.overdueLeft)].join(' ') : ctx.pick(B.overdueOther)) : null
    phrase = fill(implied ?? ctx.pick(B.overdue), { N: phrase }); tags.add('overdue'); if (implied) tags.add('implied-overdue')
  } else if (y.status !== 'none') {
    const composed = y.status !== 'all' && !excludeEntity && chance(0.5) ? composeStatus(ctx, y.status, phrase, tags) : null
    if (composed) phrase = composed
    else {
      const tpl = ctx.pick(B.status[y.status])
      phrase = fill(tpl, { N: phrase })
      if (/빼고|말고|제외|아닌/u.test(tpl)) tags.add('negation')
      if (/안 된 거 말고|안 끝난 거 빼고|미완료 제외|완료도 진행도/u.test(tpl)) tags.add('double-negation')
      if (y.status.includes('+') || /이거나|이랑/u.test(tpl)) tags.add('status-set')
    }
  }
  if (personal) {
    const tpl = ctx.pick(B.personalForm)
    if (!tpl.includes('{N}')) { y.status = 'none'; y.overdue = 0 }
    phrase = fill(tpl, { N: phrase })
  }
  const pieces = [{ t: ctx.pick(B.prefixes) }]
  const periodPiece = periodText && y.date_field === 'none' ? { t: periodText } : null
  const periodFirst = chance(0.4)
  if (periodPiece && periodFirst) pieces.push(periodPiece)
  if (subject === 'team') { const team = ctx.pick(B.teams); pieces.push({ t: team, label: 'team' }, { t: ctx.pick(B.teamTail), glue: true }) }
  else if (subject === 'person') { const name = ctx.pick(B.persons); pieces.push({ t: name, label: 'person' }, { t: ctx.pick(B.personTail), glue: true }) }
  else if (subject === 'self' && !personal && chance(0.12)) pieces.push({ t: ctx.pick(B.assignedSelf) })
  else if (subject !== 'none' && !personal) pieces.push({ t: ctx.pick(B.scopes[subject]) })
  if (periodPiece && !periodFirst) pieces.push(periodPiece)
  // 제외 업체를 앞에 두는 형태("{C} 빼고 진행 중인 일")
  const excludeFront = excludeEntity && chance(0.4)
  const excluded = excludeEntity ? fill(ctx.pick(excludeFront ? B.entityExcludeFront : B.entityExclude), { C: companyName(ctx) }) : null
  if (excludeFront) pieces.push(...excluded.map((p, i) => i === 0 ? { ...p, glue: false } : p))
  if (!excludeEntity && (target === 'company' || target === 'both')) {
    const form = ctx.pick(B.companyForm)
    const [pre, post] = form.split('{C}')
    pieces.push({ t: pre }, { t: companyName(ctx), label: 'company' }, { t: post, glue: true })
  }
  if (target === 'keyword' || target === 'both') {
    const form = ctx.pick(B.keywordForm)
    const [, post] = form.split('{K}')
    pieces.push({ t: ctx.pick(chance(0.5) ? B.keywords : B.keywords2), label: 'keyword' }, { t: post, glue: true })
  }
  // 의도 표현
  if (y.intent === 'aggregate') {
    const special = !forced.status && chance(0.18)
    if (special) {
      const [txt, g, st, od] = ctx.pick([['어느 팀이 일을 제일 많이 끝냈어?', 'team', 'done', 0], ['어느 팀에 일이 제일 많이 남았어?', 'team', 'open', 0],
        ['누가 제일 많이 끝냈어?', 'person', 'done', 0], ['누가 일이 제일 많이 밀렸어?', 'person', 'none', 1], ['어느 팀이 완료를 제일 많이 했어', 'team', 'done', 0],
        ['어느 팀이 제일 바빠?', 'team', 'open', 0], ['누구한테 일이 제일 많이 남아 있어', 'person', 'open', 0], ['어느 팀이 지연이 제일 많아', 'team', 'none', 1]])
      Object.assign(y, { group_by: g, status: st, overdue: od, has_target: 0 })
      tags.add('hard-negative')
      const keep = pieces.filter(p => !p.label || p.label === 'team')
      const pre = periodPiece ? [{ t: ctx.pick(B.prefixes) }, periodPiece] : [{ t: ctx.pick(B.prefixes) }]
      // 팀별 집계에 '우리 팀'을 붙이면 모순이므로 회사 전체만 허용한다.
      if (y.scope === 'company' || (y.scope === 'my_team' && g === 'person')) pre.push({ t: ctx.pick(B.scopes[y.scope]) })
      else y.scope = 'none'
      void keep
      return finish(ctx, y, noisy([...pre, { t: txt }], tags), tags)
    }
    y.group_by = weighted([['team', 45], ['person', 25], ['company', 15], ['status', 15]])
    if (y.group_by === 'status') { y.status = 'none'; y.overdue = 0; phrase = [{ t: noun }] }
    if (y.group_by === 'company') { y.has_target = 0; for (const p of pieces) if (p.label === 'company' || p.label === 'keyword') { p.t = ''; p.label = undefined } }
    // 완료율·진척률: 상태 조건이 아니라 집계 지표(최소 대조)
    if (['team', 'person'].includes(y.group_by) && chance(0.22)) {
      y.status = 'none'; y.overdue = 0; tags.add('hard-negative')
      pieces.push({ t: noun }, { t: ctx.pick(B.aggregate2[y.group_by]) })
    } else pieces.push(...phrase, { t: ctx.pick(B.aggregate[y.group_by]) })
  } else if (y.intent === 'compare') {
    const [p1, p2] = ctx.pick(B.periodPairs)
    if (y.status !== 'none' && !y.overdue && ['open', 'done', 'waiting', 'progress'].includes(y.status) && chance(0.4)) {
      // 상태가 주어인 비교: "미완료가 지난주 대비 줄었나"
      const subj = ctx.pick(stateSubject[y.status])
      const tpl = ctx.pick(['{S}(가) {P1}보다 {P2}에 늘었어?', '{S}(가) {P1} 대비 {P2}에 줄었나', '{P2} {S}(이) {P1}보다 많아?', '{S} 건수 {P1}(이랑) {P2} 비교', '{P1}에 비해 {P2} {S}(가) 어때'])
      const kept = pieces.filter(p => !(p === phrase))
      pieces.length = 0
      pieces.push(...kept, ...fill(tpl, { S: subj, P1: p1, P2: p2 }).map((p, i) => i === 0 ? { ...p, glue: false } : p))
    } else {
      const [tpl] = ctx.pick(B.compare)
      pieces.push(...phrase, ...fill(tpl, { P1: p1, P2: p2 }).map((p, i) => i === 0 ? { ...p, glue: false } : p))
    }
    tags.add('compare')
  } else if (y.intent === 'priority') {
    pieces.push(...phrase, ...(excluded && !excludeFront ? excluded.map(p => ({ ...p, glue: true })) : [{ t: chance(0.5) ? '중에' : '' }]), { t: ctx.pick([...B.intents.priority, ...B.intents2.priority]) })
  } else if (y.intent === 'summary' && y.status === 'none' && !y.overdue && chance(0.45)) {
    // '진행 상황'·'현황'은 상태 조건이 아니다(최소 대조)
    tags.add('hard-negative')
    pieces.push({ t: chance(0.5) ? noun : '' }, { t: ctx.pick(B.overviewWords) }, { t: ctx.pick(['알려줘', '어때?', '보여줘', '정리해줘', '공유해줘', '좀']) })
  } else {
    let intentText = ctx.pick([...B.intents[y.intent], ...(B.intents2[y.intent] ?? [])])
    // "몇 개 남았어"처럼 남은 건수를 묻는 표현은 미완료를 뜻한다.
    if (/남았|남은/u.test(intentText) && y.status === 'none' && !y.overdue) y.status = 'open'
    else if (/남았|남은/u.test(intentText)) intentText = ctx.pick(B.intents[y.intent])
    pieces.push(...phrase, ...(excluded && !excludeFront ? excluded.map((p, i) => i === 0 ? { ...p, glue: true } : p) : []), { t: intentText })
  }
  if (y.scope !== 'none' && y.has_target) tags.add('multi-condition')
  return finish(ctx, y, noisy(pieces, tags), tags)
}

function finish(ctx, y, pieces, tags) {
  const { text, spans } = render(pieces)
  return { text, labels: y, spans, tags: [...tags], usedEval: ctx.usedEval }
}

// ── 업무 외 도메인 ──
function templated(ctx, domain, intent, template) {
  const tags = new Set()
  const y = { ...base(), domain, intent }
  const vars = { labels: { C: 'company', K: 'keyword', T: 'team' } }
  if (template.includes('{T}')) {
    const r = domain === 'org' ? rand() * 0.75 : rand()
    if (r < 0.45) vars.T = ctx.pick(B.teams) + ' '
    else if (r < 0.65) { vars.T = ctx.pick(B.scopes.my_team) + ' '; y.scope = 'my_team'; vars.labels.T = null }
    else if (r < 0.75) { vars.T = ctx.pick(B.scopes.company) + ' '; y.scope = 'company'; vars.labels.T = null }
  }
  if (vars.T && vars.labels.T) { vars.T = vars.T.trim(); vars.Tpad = true }
  const mustP = /\{P\}[가-힣]/u.test(template)
  if (template.includes('{P}') && (mustP || chance(0.7))) vars.P = ctx.pick(B.periods) + (mustP ? '' : ' ')
  if (template.includes('{C}')) { vars.C = companyName(ctx); y.has_target = 1 }
  if (template.includes('{K}')) { vars.K = ctx.pick(chance(0.5) ? B.keywords : B.keywords2); y.has_target = 1 }
  let tpl = template
  if (vars.Tpad && !/\{T\}[가-힣]/u.test(tpl)) tpl = tpl.replace('{T}', '{T} ')
  const pieces = [{ t: domain === 'chat' && chance(0.75) ? '' : ctx.pick(B.prefixes) }, ...fill(tpl, vars).map((p, i) => i === 0 ? { ...p, glue: false } : p)]
  return finish(ctx, y, noisy(pieces, tags), tags)
}

const followMeta = {
  '그중 완료만': { status: 'done' }, '그중에 대기인 거': { status: 'waiting' }, '완료된 것만': { status: 'done' }, '다음 주는?': {}, '지난달은?': {},
  '{C}(은)?': { has_target: 1 }, '{T}만': {}, '{T} 것만': {}, '회사 전체로': { scope: 'company' }, '우리 팀으로': { scope: 'my_team' },
  '완료한 건 빼줘': { status: 'open' }, '마감 기준으로': { date_field: 'due' }, '그럼 몇 건이야': { intent: 'count' }, '진행 중인 것만 보여줘': { status: 'progress' },
  '이번 달은?': {}, '{C}(는) 어때': { has_target: 1 }, '그 중에 지연된 거': { overdue: 1 }, '내 것만': { scope: 'self' }, '대기만': { status: 'waiting' },
  '완료 포함해서': { status: 'all' }, '아니 {T}': {}, '아니, 지난달 기준으로': {}, '아니 그게 아니라 {C}': { has_target: 1 }, '아냐 회사 전체': { scope: 'company' },
  '아니 {T} 말한 거야': {}, '아니요 이번 주요': {}, '아니 완료된 거 말고': { status: 'open' }, '그거 말고 {T}': {}, '아니 내 거': { scope: 'self' }, '아뇨 다음 달': {},
}
function followExample(ctx) {
  const act = weighted([['followup', 55], ['correction', 30], ['pagination', 15]])
  const template = ctx.pick(B.followups[act])
  const y = { ...base(), domain: null, intent: null, dialogue: act, ...(followMeta[template] ?? {}) }
  const vars = { labels: { C: 'company', T: 'team' } }
  if (template.includes('{C}')) vars.C = ctx.pick(B.companies)
  if (template.includes('{T}')) vars.T = ctx.pick(B.teams)
  const tags = new Set(['context'])
  return finish(ctx, y, fill(template, vars), tags)
}

function otherExample(ctx) {
  const kind = weighted([['meeting', 7], ['approval', 5], ['report', 5], ['org', 6], ['document', 7], ['briefing', 3], ['chat', 11], ['follow', 11]])
  if (kind === 'follow') return followExample(ctx)
  if (kind === 'briefing') return templated(ctx, 'briefing', 'summary', ctx.pick(B.briefing))
  if (kind === 'document') return templated(ctx, 'document', 'search', ctx.pick(B.documentSearch))
  if (kind === 'chat') {
    const intent = weighted([['greeting', 2], ['thanks', 2], ['identity', 1.5], ['help', 2], ['out_of_scope', 2.5], ['action', 2]])
    const t = templated(ctx, 'chat', intent, ctx.pick(B.chat[intent]))
    return t
  }
  const bank = { meeting: B.meeting, approval: B.approval, report: B.report, org: B.org }[kind]
  const intent = ctx.pick(Object.keys(bank).filter(k => bank[k].length))
  const ex = templated(ctx, kind, intent, ctx.pick(bank[intent]))
  if (kind === 'org' && intent === 'aggregate') ex.labels.group_by = 'team'
  return ex
}

function makeOne(split) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const ctx = new Ctx(split === 'train' ? 'train' : 'eval')
    const ex = chance(0.5) ? workExample(ctx) : otherExample(ctx)
    if (split !== 'train' && !ex.usedEval) continue
    return ex
  }
  return null
}

// 최소 대조 쌍: 같은 표현 틀에서 상태·범위만 바꾼다(같은 group_id).
function sibling(split) {
  const ctxSeed = Math.floor(rand() * 1e9)
  const variants = weighted([['status', 60], ['scope', 25], ['intent', 15]])
  const pick = () => { const ctx = new Ctx(split === 'train' ? 'train' : 'eval'); return ctx }
  if (variants === 'status') {
    const [a, b] = rand() < 0.5 ? ['open', 'done'] : rand() < 0.5 ? ['done', 'all'] : rand() < 0.5 ? ['waiting', 'progress'] : ['open', 'all']
    const intent = rand() < 0.5 ? 'count' : 'list'
    return [workExample(pick(), { intent, status: a, overdue: 0 }), workExample(pick(), { intent, status: b, overdue: 0 })].map(e => ({ ...e, pairSeed: ctxSeed }))
  }
  if (variants === 'scope') {
    const [a, b] = rand() < 0.5 ? ['my_team', 'company'] : ['self', 'my_team']
    return [workExample(pick(), { subject: a }), workExample(pick(), { subject: b })]
  }
  return [workExample(pick(), { intent: 'list' }), workExample(pick(), { intent: 'count' })]
}

const norm = t => t.replace(/[\s?!.,~]/gu, '')
const rows = { train: [], val: [], test: [] }
const seen = new Map()
let gid = 0
for (const split of ['test', 'val', 'train']) {
  while (rows[split].length < SIZES[split]) {
    const group = `${split}-g${++gid}`
    const batch = chance(0.14) ? sibling(split) : [makeOne(split)]
    for (const ex of batch) {
      if (!ex || !ex.text || ex.text.length > 200) continue
      if (split !== 'train' && !ex.usedEval) continue
      const key = norm(ex.text)
      if (seen.has(key)) continue // 분할 간·분할 내 중복 제거
      seen.set(key, split)
      const tags = [...new Set([...(ex.tags ?? []), ...(batch.length > 1 ? ['hard-negative'] : [])])]
      rows[split].push({ id: `${split}-${rows[split].length + 1}`, group_id: group, text: ex.text, ...ex.labels, spans: ex.spans, tags, label_source: 'synthetic-v1', split })
    }
  }
}
for (const split of Object.keys(rows)) writeFileSync(new URL(`${split}.jsonl`, out), rows[split].map(r => JSON.stringify(r)).join('\n') + '\n')

// 라벨 검수용 대표 표본: 학습 분할에서 층화 100건
const strata = new Map()
for (const r of rows.train) { const k = `${r.domain}.${r.intent}.${r.dialogue}`; if (!strata.has(k)) strata.set(k, []); strata.get(k).push(r) }
const sample = []
const keys = [...strata.keys()].sort()
for (let i = 0; sample.length < 100 && i < 400; i++) { const list = strata.get(keys[i % keys.length]); const r = list[Math.floor(rand() * list.length)]; if (!sample.includes(r)) sample.push(r) }
writeFileSync(new URL('review-sample.jsonl', out), sample.map(r => JSON.stringify({ id: r.id, text: r.text, domain: r.domain, intent: r.intent, status: r.status, overdue: r.overdue, scope: r.scope, date_field: r.date_field, group_by: r.group_by, dialogue: r.dialogue, has_target: r.has_target, spans: r.spans.map(s => `${s.label}:${s.text}`), verdict: '' })).join('\n') + '\n')
console.log(JSON.stringify({ seed: SEED, sizes: Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])) }))
