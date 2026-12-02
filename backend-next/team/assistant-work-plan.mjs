// PHASE 1 업무 Plan 생성기. 기존 슬롯 추출(workQuestion·extractConditions·statusSlot)을 재사용하고,
// 그 앞뒤에 독립된 단계만 둔다: 표기 정규화(인사말·기간 오타·팀 한정어) → 대화 턴 분류(새 질문·후속·정정·참조)
// → 업무 filters → Query Plan V1 검증 → 검증된 Plan에서 다시 만든 filters로 기존 업무 실행기를 호출한다.
// 권한은 여기서 판단하지 않는다. 실행기(prepareWork·workFilter)가 매 요청 서버 권한으로 다시 확인한다.
import { query } from '../db/db.mjs'
import { QueryPlanError, validateQueryPlan } from './assistant-query-plan.mjs'
import { companyWorkScope, extractConditions, stripRejectedWorkPeriod, urgentWords, workItemNoun, workPeriod, workQuestion } from './assistant-work-query.mjs'
import { expressionSlots, statusSlot } from './assistant-slots.mjs'
import { smallTalkKind } from './assistant-smalltalk.mjs'
import { clarificationReply } from './assistant-dialogue.mjs'

const workCue = /업무|일정|할\s*일|작업|마감|기한|지연|완료|진행|대기|담당|일들?(?=\s|$)/u
const domainNoun = /업무|일정|할\s*일|작업|(?:^|\s)일들?(?=\s|[?？!.]|$)|건(?=\s|[?？!.]|$)/u

// ── 1. 표기 정규화 ──
// 앞에 붙은 인사·감사 말("안녕!", "좋은 아침입니다.")은 업무 검색어가 아니다. 뒤에 업무 요청이 있을 때만 떼어 낸다.
function stripGreeting(text) {
  for (const boundary of text.matchAll(/[\s,!.~?？ㅎㅋ^]+/gu)) {
    const head = text.slice(0, boundary.index).trim()
    const rest = text.slice(boundary.index + boundary[0].length).trim()
    if (head && rest && workCue.test(rest) && ['greeting', 'thanks'].includes(smallTalkKind(head))) return rest
  }
  return text
}

// 기간 단어의 자모 한 개 오타("이번쭈", "지난쭈에")를 고친다. 조사 외의 말이 붙은 단어는 건드리지 않는다.
const periodWords = ['이번주', '다음주', '지난주', '이번달', '다음달', '지난달']
const jamo = char => { const code = char.charCodeAt(0) - 0xAC00; return code < 0 || code > 11171 ? null : [Math.floor(code / 588), Math.floor(code % 588 / 28), code % 28] }
function jamoDistance(left, right) {
  if (left.length !== right.length) return Infinity
  let distance = 0
  for (let i = 0; i < left.length; i++) {
    if (left[i] === right[i]) continue
    const a = jamo(left[i]), b = jamo(right[i])
    if (!a || !b) return Infinity
    distance += a.filter((part, j) => part !== b[j]).length
  }
  return distance
}
const particle = /^(?:에|에는|의|은|는|도|까지|부터|중|내|안|에서)?$/u
function fixPeriodTypos(text) {
  return text.replace(/\S+/gu, word => {
    const head = word.slice(0, 3), tail = word.slice(3)
    if (!particle.test(tail.replace(/[?？!.,]+$/u, ''))) return word
    const match = periodWords.filter(period => period !== head && jamoDistance(head, period) === 1)
    return match.length === 1 && !periodWords.includes(head) ? match[0] + tail : word
  })
}

export const normalizeWorkText = question => fixPeriodTypos(stripGreeting(question.trim()))

// "서울지사 영업팀"처럼 한정어가 괄호에 들어 있는 팀(기술영업팀(서울지사))을 여러 단어로 말한 경우 등록 이름으로 바꾼다.
// 연속된 단어가 팀 이름의 각 부분을 빠짐없이 덮고(같거나 3글자 이상 접미), 그런 팀이 하나일 때만 바꾼다.
const tokenParticle = /(?:에서는|에서|에는|의|에|은|는|이|가)$/u
export function canonicalizeTeamMention(question, teams) {
  const tokens = [...question.matchAll(/\S+/gu)]
  const compound = teams.map(team => ({ team, key: team.name.replace(/\s/gu, '') }))
    .map(item => ({ ...item, parts: item.key.split(/[()]/u).filter(Boolean) })).filter(item => item.parts.length > 1)
  for (let start = 0; start < tokens.length; start++) {
    for (const width of [3, 2]) {
      const window = tokens.slice(start, start + width)
      if (window.length !== width) continue
      const words = window.map(token => token[0].replace(tokenParticle, ''))
      const covers = (part, word) => part === word || (word.length >= 3 && part.endsWith(word))
      const matches = compound.filter(({ parts }) => parts.length === width
        && parts.every(part => words.some(word => covers(part, word))) && words.every(word => parts.some(part => covers(part, word))))
      if (matches.length !== 1) continue
      const first = window[0], last = window.at(-1)
      const tail = last[0].match(tokenParticle)?.[0] ?? ''
      return question.slice(0, first.index) + matches[0].key + tail + question.slice(last.index + last[0].length)
    }
  }
  return question
}

// ── 2. 대화 턴 분류 ──
const correctionWord = /^(?:아니|아냐|아니요|아뇨)(?:[\s,.!]|$)/u
export const isWorkCorrection = question => correctionWord.test(question.trim())
const teamReference = /(?:^|\s)(?:그|해당|그쪽)\s*(?:팀|부서)(?:의|에서|은|는|이|가)?(?=\s|$)/u
const followupPrefix = /^(?:그\s*중|이\s*중|거기서|여기서|그\s*(?:업무|거|것)들?)/u

export function classifyWorkTurn(question, previous) {
  if (!previous) return 'new'
  const text = question.trim()
  if (isWorkCorrection(text)) return 'correction'
  if (teamReference.test(text)) return 'reference'
  if (followupPrefix.test(text)) return 'followup'
  const tokens = text.replace(/[?？!.]+$/u, '').split(/\s+/u)
  if (tokens.length <= 2 && /(?:은|는|만|도)$/u.test(tokens.at(-1))) return 'followup'
  const c = extractConditions(text)
  if ((domainNoun.test(text) || workItemNoun.test(text)) && (c.team || c.person || c.self || c.words.length || c.period)) return 'new'
  return 'followup'
}

// 확인 질문에 대한 답이 아니라 조건을 갖춘 별도 업무 질문인지 본다(이전 확인 질문과 문자열을 잇지 않는다).
export function independentWorkQuestion(question, today) {
  const text = normalizeWorkText(question)
  if (!domainNoun.test(text) && !workItemNoun.test(text)) return false
  const c = extractConditions(text, { today })
  return [c.team || c.person || c.words.length > 0, c.period, statusSlot(text)].filter(Boolean).length >= 2
}

// ── 3. 업무 filters ──
export function buildWorkFilters(question, { previous = null, viewerName = null, today } = {}) {
  const text = normalizeWorkText(question)
  const turn = classifyWorkTurn(text, previous)
  let filters = null
  if (turn === 'correction') {
    const rest = stripRejectedWorkPeriod(text.replace(/^(?:아니|아냐|아니요|아뇨)[\s,.!]*/u, ''))
    const c = extractConditions(rest, { today })
    const number = rest.match(/(?:^|\s)(\d{1,2})\s*팀/u)?.[1]
    const team = c.team ?? (number && /\d{1,2}\s*팀$/u.test(previous.team ?? '') ? previous.team.replace(/\d{1,2}\s*팀$/u, `${number}팀`) : null)
    const status = statusSlot(rest)
    if (team || c.period || status) filters = { ...previous, ...(team && { team }), ...(c.period && { period: c.period }), ...(status && { status }) }
  } else if (turn === 'reference') {
    filters = previous.team ? workQuestion(text.replace(teamReference, ` ${previous.team} `).trim(), null, viewerName, today, 'all') : null
  } else {
    filters = workQuestion(text, turn === 'new' ? null : previous, viewerName, today, 'all')
  }
  const pending = filters && /예정|계획|잡혀/u.test(text) && !statusSlot(text) ? ['scheduled-status'] : []
  return { filters, turn, pending, question: text }
}

// ── 4. filters ↔ Query Plan V1 ──
export function workPlanFromFilters(filters, { question = '', today } = {}) {
  const scope = filters.team === companyWorkScope ? 'company' : filters.team ? 'team' : 'authorized'
  const intent = urgentWords.test(question) ? 'priority' : expressionSlots(question).count ? 'count' : 'list'
  const range = filters.period ? workPeriod(filters.period, today) : null
  if (filters.period && !range) throw new QueryPlanError('filters.period', 'invalid work date range')
  const field = !filters.dateField || filters.dateField === 'overlap'
    ? filters.status === 'done' ? 'completed' : 'overlap' : filters.dateField
  return validateQueryPlan({
    version: 1, domain: 'work', intent, scope,
    filters: {
      team: scope === 'team' ? filters.team : null, person: filters.name ?? null, keyword: filters.keyword ?? null,
      ...(filters.companies?.length && { companies: filters.companies }),
      ...(filters.excludeCompanies?.length && { excludeCompanies: filters.excludeCompanies }),
      ...(filters.personal && { personal: filters.personal }),
      excludeKeywords: [...new Set([...(filters.exclude ? [filters.exclude] : []), ...(filters.excludeWords ?? [])])], status: filters.status ?? null, overdue: filters.overdue === true,
      ...(filters.notOverdue === true && filters.overdue !== true && { notOverdue: true }),
      period: range ? { start: range[0], end: range[1], field, ...(!filters.period.includes('~') && { key: filters.period }) } : null,
    },
    groupBy: null, sort: intent === 'priority' ? { field: 'due', direction: 'asc' } : null,
  })
}

export function filtersFromWorkPlan(plan, { dateField = 'overlap' } = {}) {
  const f = plan.filters
  const period = f.period
  const companies = [...new Set([f.company, ...(f.companies ?? [])].filter(Boolean))]
  return { name: f.person, team: plan.scope === 'company' ? companyWorkScope : f.team, keyword: f.keyword,
    ...(companies.length && { companies }),
    ...(f.excludeCompanies?.length && { excludeCompanies: f.excludeCompanies }),
    ...(f.personal && { personal: f.personal }),
    exclude: f.excludeKeywords[0] ?? null, period: period ? period.key ?? `${period.start ?? ''}~${period.end ?? ''}` : null,
    ...(period && { periodBounds: [period.start, period.end] }), status: f.status ?? 'open', ...(f.overdue === true && { overdue: true }), ...(f.notOverdue === true && { notOverdue: true }), dateField: period?.field ?? dateField }
}

export const pendingNotes = { 'scheduled-status': '‘예정’의 상태 기준은 정책 미확정이라 모든 상태로 표시했습니다' }

// 실제 핸들러가 호출하는 진입점. null이면 업무 목록 질문이 아니다(기존 다음 분기로 간다).
// Plan 검증에 실패하면 기존 경로로 우회하지 않고 다시 묻는다.
export async function planWorkQuestion(db, user, question, previous, today) {
  const normalized = normalizeWorkText(question)
  let built = buildWorkFilters(normalized, { previous, viewerName: user.name, today })
  if (!built.filters) return null
  // 업무 질문일 때만 등록 팀 목록으로 여러 단어 팀 표기를 바로잡고 다시 해석한다.
  const teams = await query(db, 'SELECT name,id FROM teams ORDER BY id')
  const text = canonicalizeTeamMention(normalized, teams.filter(team => typeof team?.name === 'string'))
  if (text !== normalized) built = buildWorkFilters(text, { previous, viewerName: user.name, today })
  if (!built.filters) return null
  try {
    const plan = workPlanFromFilters(built.filters, { question: built.question, today })
    return { plan, filters: filtersFromWorkPlan(plan, { dateField: built.filters.dateField }), turn: built.turn, pending: built.pending, question: built.question }
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return { reply: clarificationReply(question, 'subject', '조회 조건을 확인하지 못했습니다. 팀·기간·업체 중 확인할 조건을 다시 알려주세요.') }
  }
}
