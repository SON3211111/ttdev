// V1 meeting/approval list and count: shared conservative compositional grammar.
// Unconsumed words never disappear into an unrestricted count. Unsupported input stays on the old route.
import { extractConditions, normalizeQuestion, workPeriod } from './assistant-work-query.mjs'
import { expressionSlots } from './assistant-slots.mjs'
import { validateQueryPlan } from './assistant-query-plan.mjs'
import { MeetingToolError } from './assistant-meeting-tools.mjs'

const end = '(?=\\s|$)'
const token = source => new RegExp(`^(?:${source})${end}`, 'u')
const particle = '(?:에서는|에서|에는|의|에|은|는|이|가|을|를|만)?'
const count = token('몇\\s*(?:건|개|번)(?:이야|이에요|인가요|인지|입니까|이니|이냐|이죠|이나|일까|이|은|을|요)?|(?:건수|개수)(?:는|가|를|은|을|요)?')
const listMarker = token(`(?:목록|리스트|내역)${particle}`)
const listTail = /^(?:보여\s*(?:줘|주세요|줄래|줘요|주실래요)|알려\s*(?:줘|주세요|줄래|줘요)|확인해\s*(?:줘|주세요)|조회해\s*(?:줘|주세요))$/u
const tail = /^(?:알려\s*(?:줘|주세요|줄래|줘요|주실래요)|보여\s*(?:줘|주세요)|확인해\s*(?:줘|주세요)|말해\s*(?:줘|주세요)|(?:있어|있어요|있나요|있습니까|있는지|있니|있냐|있나|있죠|있었어|있었나요|있었는지|돼|되나요|됩니까|되는지|했어|했나요|인가요|입니까|일까요|야|요))$/u
const company = token(`(?:회사\\s*(?:의\\s*)?전체|전사(?:\\s*전체)?|전체\\s*(?:팀|부서)|모든\\s*(?:팀|부서))${particle}`)
const ownTeam = token(`(?:우리|저희|내)\\s*(?:팀|부서)${particle}`)
const team = token(`[\\p{L}·]{1,30}(?:\\s?\\d{1,2})?(?:팀|부서|연구소|본부|센터|지사|실)(?:\\s?\\([^)]{1,20}\\))?${particle}`)
const dateToken = token('(?:(?:작년|올해|내년|\\d{4}\\s*년)\\s*)?\\d{1,2}\\s*월(?:\\s*\\d{1,2}\\s*일)?|(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2})|(?:이번|다음|지난)\\s*주\\s*[월화수목금토일]요일|[월화수목금토일]요일|(?:이번|다음|지난)\\s*(?:주|달|월)|오늘|내일\\s*모레|내일|어제|모레|글피|그저께|그제|\\d{1,2}\\s*일\\s*(?:후|뒤|전)')
const domainMeeting = token(`(?:회의록|회의|미팅)${particle}`)
const domainApproval = token(`(?:결재|승인)${particle}`)
const kinds = [['daily', token('일일|데일리')], ['weekly', token('주간|위클리')]]
const states = [
  ['draft', token(`(?:결재\\s*)?(?:초안|작성\\s*중|임시\\s*저장)${particle}`)],
  ['pending', token(`(?:(?:결재|승인)\\s*(?:대기(?:\\s*중(?:인)?)?|요청(?:\\s*중(?:인)?)?)|대기(?:\\s*중(?:인)?)?)${particle}`)],
  ['approved', token(`(?:(?:결재|승인)\\s*(?:완료(?:된|한)?|됐(?:던|는|어)?|된|한)|완료(?:된|한)?)${particle}`)],
]
const filler = token('총|전체|전부|모두|혹시|정확히|현재')

function periodFor(raw, today) {
  const year = Number(today.slice(0, 4))
  const normalized = raw.replace(/^(작년|올해|내년)/u, word => `${year + ({ 작년: -1, 올해: 0, 내년: 1 })[word]}년`).replaceAll('/', '-')
  const parsed = extractConditions(normalized, { today }).period
  if (!parsed) return null
  const range = workPeriod(parsed, today)
  // The legacy parser may match a partial date (13월 → 3월). Verify every explicit component.
  const numeric = normalized.match(/^(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?$/u)
    ?? normalized.match(/^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/u)
  if (numeric) {
    const [, y, m, d] = numeric
    const expectedMonth = `${y ?? today.slice(0, 4)}-${m.padStart(2, '0')}`
    if (!range.every(value => value.startsWith(expectedMonth + '-'))) return null
    if (d && (!range.every(value => value === `${expectedMonth}-${d.padStart(2, '0')}`))) return null
  }
  return { start: range[0], end: range[1], field: 'meeting' }
}

function parseMeeting(question, today, intent) {
  const listing = intent === 'list'
  if (typeof question !== 'string' || !/회의|미팅|결재|승인/u.test(question)) return null
  const expr = expressionSlots(question)
  if ((listing ? expr.count : !expr.count) || expr.sort || expr.compare || expr.each || expr.together) return null
  // Only normalize known compact domain/kind boundaries; never remove arbitrary whitespace or punctuation.
  let rest = normalizeQuestion(question).trim().replace(/[?？!！。.]$/u, '')
    .replace(/(일일|주간|데일리|위클리)(?=회의|미팅)/gu, '$1 ')
    .replace(/(회의록|회의|미팅|결재|승인)(?=몇\s*(?:건|개|번)|건수|개수)/gu, '$1 ')
    .replace(/(몇\s*(?:건|개|번))(?=있어|있나요|있니|있나|했어|했나요)/gu, '$1 ')
  if (listing) rest = rest.replace(/(회의록|회의|미팅|결재|승인)(?=목록|리스트|내역)/gu, '$1 ')
  let scope = null, selectedTeam = null, period = null, meetingKind = null, approvalStatus = null
  let meeting = false, approval = false, counted = false, hasDate = false, invalidDate = false
  let listRequested = false, minutes = false
  const eat = pattern => { const match = rest.match(pattern); if (match) rest = rest.slice(match[0].length).trimStart(); return match?.[0] }
  try {
    while (rest) {
      if (listing && listTail.test(rest) && (listRequested || minutes || (approval && approvalStatus))) {
        listRequested = true; rest = ''; break
      }
      if (listing && eat(listMarker)) { if (listRequested || (!meeting && !approval)) return null; listRequested = true; continue }
      if (listing && listRequested) return null
      if (counted) { if (!tail.test(rest)) return null; rest = ''; break }
      if (!listing && eat(count)) { counted = true; continue }
      if (eat(company)) { if (scope) return null; scope = 'company'; continue }
      if (eat(ownTeam)) { if (scope) return null; scope = 'team'; selectedTeam = '우리팀'; continue }
      const date = eat(dateToken)
      if (date) {
        if (hasDate) return null
        hasDate = true
        try { period = periodFor(date, today) } catch { period = null }
        invalidDate = !period; continue
      }
      const state = states.find(([, pattern]) => pattern.test(rest))
      if (state) {
        if (approvalStatus) return null
        const word = eat(state[1]); approvalStatus = state[0]
        if (/결재|승인/u.test(word)) approval = true
        continue
      }
      const kind = kinds.find(([, pattern]) => pattern.test(rest))
      if (kind) { if (meetingKind) return null; eat(kind[1]); meetingKind = kind[0]; continue }
      const meetingWord = eat(domainMeeting)
      if (meetingWord) { if (meeting) return null; meeting = true; minutes = meetingWord.startsWith('회의록'); continue }
      if (eat(domainApproval)) { if (approval) return null; approval = true; continue }
      const named = eat(team)
      if (named) {
        if (scope) return null
        selectedTeam = extractConditions(named, { today }).team
        if (!selectedTeam) return null
        scope = 'team'; continue
      }
      if (eat(filler)) continue
      return null
    }
    if (!(listing ? listRequested : counted) || (!meeting && !approval)) return null
    // A bare completion state on a meeting is not necessarily approval. Do not reinterpret it.
    if (approvalStatus && !approval) {
      if (listing && minutes && approvalStatus === 'draft') approval = true
      else return null
    }
    if (invalidDate) return { clarification: '조회 날짜가 올바르지 않습니다. 정확한 회의일 또는 조회 기간을 알려주세요.', domain: approval ? 'approval' : 'meeting' }
    if (approval && !approvalStatus) return { clarification: `결재 상태를 지정해 주세요. 초안, 결재 대기, 승인 완료 중 어떤 ${listing ? '목록을' : '건수를'} 확인할까요?` }
    const domain = approval ? 'approval' : 'meeting'
    const plan = validateQueryPlan({ version: 1, domain, intent, scope: scope ?? 'authorized', filters: { team: selectedTeam, period, meetingKind, approvalStatus } })
    return { plan, tool: `${listing ? 'get' : 'count'}_${approval ? 'approvals' : 'meetings'}` }
  } catch { return null }
}

export const parseMeetingCount = (question, today) => parseMeeting(question, today, 'count')
export const parseMeetingList = (question, today) => parseMeeting(question, today, 'list')

const meetingRecord = /회의(?:록)?|미팅/u
const approvalTerm = /승인|결재/u
const approved = /(?:최종\s*)?(?:승인|결재)\s*(?:(?:이|가|을|를|까지|도)\s*)?(?:완료(?:된|한|된\s*상태)?|끝(?:난|낸|냈|났)|마친|받(?:은|았)|된|됐|난)|승인(?=\s+(?:(?:일일|주간)\s*)?회의록)/gu
const approvalDate = /(?:승인|결재)\s*(?:일(?:자)?|날짜)\s*(?:을|를)?\s*기준(?:으로)?/gu
const meetingDate = /회의\s*(?:일(?:자)?|날짜)\s*(?:을|를)?\s*기준(?:으로)?/gu
const allCompany = /전사(?:\s*전체)?|회사\s*(?:의\s*)?전체|(?:전체|모든)\s*(?:팀|부서)/gu
const digestOutputs = {
  decisions: /결정(?:\s*(?:사항|내용)|된|한|했\S*)?|합의(?:\s*(?:사항|내용)|한|된)?|결론(?:이|은|을)?(?:\s*났\S*)?/gu,
  followups: /후속\s*(?:조치|업무|사항)/gu,
  agenda: /안건/gu,
}

// Only this plan may reach the approved digest. A recognised condition cannot be passed to a different executor as a keyword.
export function parseMeetingDigestRequest(question, today) {
  const normalized = normalizeQuestion(question).replace(/(?<=\d)\.(?=\d)/gu, '-')
  if (!meetingRecord.test(normalized) || !approvalTerm.test(normalized) || !expressionSlots(normalized).count) return null
  if (/(?:^|\s)(?:그\s*중|거기서|앞에서)(?:\s|[,.!?]|$)/u.test(normalized)) return null
  const outputs = Object.entries(digestOutputs).filter(([, pattern]) => normalized.search(pattern) >= 0).map(([field]) => field)
  const unresolved = issue => outputs.length ? { issue } : null
  const approvedBasis = normalized.search(approvalDate) >= 0
  const company = normalized.search(allCompany) >= 0
  let remaining = normalized.replace(approvalDate, ' ').replace(meetingDate, ' ').replace(allCompany, ' ')
  if (remaining.search(approved) < 0 || /대기|초안|반려|미승인|미결재|안\s*(?:됐|된)|받지\s*못|빼고|제외|말고|아닌|아니라/u.test(remaining)) {
    return unresolved('status')
  }
  if ((approvedBasis && normalized.search(meetingDate) >= 0) || /비교|대비|각\s*기간/u.test(remaining)) return unresolved('period')
  remaining = remaining.replace(approved, ' ')
  for (const pattern of Object.values(digestOutputs)) remaining = remaining.replace(pattern, ' ')
  const daily = /일일\s*(?:회의|미팅)|데일리/u.test(remaining)
  const weekly = /주간\s*(?:회의|미팅)|위클리/u.test(remaining)
  if (daily && weekly) return unresolved('subject')
  const conditions = extractConditions(remaining, { today, extraFiller: /(?:일일|주간)\s*(?=회의|미팅)|데일리|위클리|회의록?\S*|미팅\S*|주요|간단하게|간단히|내용\S*|개요\S*|뭘|무슨|각각|총계|(?<!\S)(?:및|랑|하고|와|과)(?!\S)/gu })
  const range = workPeriod(conditions.period, today)
  if (!range || conditions.words.some(word => /\d|(?:이번|지난|다음|저번)\s*(?:주|달)|오늘|어제/u.test(word))) return unresolved('period')
  if (company && conditions.team) return unresolved('team')
  if (conditions.words.length || conditions.exclude || remaining.search(approvalTerm) >= 0) return unresolved('subject')
  return {
    status: 'APPROVED', outputs, range, basis: approvedBasis ? 'approved' : 'meeting',
    kind: daily ? 'daily' : weekly ? 'weekly' : null,
    target: company ? { kind: 'company' } : { kind: 'team', teamName: conditions.team ?? '우리팀' },
  }
}

const stateLabel = { draft: '초안', pending: '결재 대기', approved: '승인 완료' }
const kindLabel = { daily: '일일회의록', weekly: '주간회의록' }
export async function answerMeetingCount({ db, user, question, today, execute }) {
  const parsed = parseMeetingCount(question, today)
  if (!parsed) return null
  const base = { kind: parsed.plan?.domain ?? parsed.domain ?? 'approval', sources: [], unavailable: false }
  if (parsed.clarification) return { result: { ...base, answer: parsed.clarification }, outcome: 'clarify', tool: `${base.kind}_count_clarify` }
  const { plan, tool } = parsed
  const f = plan.filters
  const scope = plan.scope === 'company' ? '전사' : plan.scope === 'team' ? f.team : '현재 계정의 열람 가능 범위'
  const range = f.period ? (f.period.start === f.period.end ? f.period.start : `${f.period.start} ~ ${f.period.end}`) : '전체 기록 기간'
  const subject = `${f.approvalStatus ? stateLabel[f.approvalStatus] + ' 상태의 ' : ''}${kindLabel[f.meetingKind] ?? '회의록'}`
  const criteria = [scope, `회의일: ${range}`, subject]
  try {
    const data = await execute(db, user, tool, plan)
    return { result: { ...base, criteria, answer: `${scope} · ${range} 기준 ${subject}은 총 ${data.total}건입니다.` }, outcome: 'answered', tool }
  } catch (error) {
    // Selected route failures must not trigger a broader query, nor become a false zero.
    const denied = error instanceof MeetingToolError && ['FORBIDDEN_SCOPE', 'TEAM_UNRESOLVED', 'INVALID_VIEWER'].includes(error.code)
    const message = denied ? '요청하신 조회 범위를 열람할 권한이 없거나 확인할 수 없습니다.' : '회의록 집계를 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    return { result: { ...base, unavailable: !denied, answer: message }, outcome: denied ? 'permission' : 'unavailable', tool }
  }
}

// Metadata-only list. The actual record is opened via the same trusted route as legacy sources.
export async function answerMeetingList({ db, user, question, today, execute }) {
  const parsed = parseMeetingList(question, today)
  if (!parsed) return null
  const base = { kind: parsed.plan?.domain ?? parsed.domain ?? 'approval', sources: [], unavailable: false }
  if (parsed.clarification) return { result: { ...base, answer: parsed.clarification }, outcome: 'clarify', tool: `${base.kind}_list_clarify` }
  const { plan, tool } = parsed
  const f = plan.filters
  const scope = plan.scope === 'company' ? '전사' : plan.scope === 'team' ? f.team : '현재 계정의 열람 가능 범위'
  const range = f.period ? (f.period.start === f.period.end ? f.period.start : `${f.period.start} ~ ${f.period.end}`) : '전체 기록 기간'
  const subject = `${f.approvalStatus ? stateLabel[f.approvalStatus] + ' 상태의 ' : ''}${kindLabel[f.meetingKind] ?? '회의록'}`
  const criteria = [scope, `회의일: ${range}`, subject, '회의일 최신순']
  const label = { DRAFT: '초안', PENDING: '결재 대기', APPROVED: '승인 완료' }
  try {
    const data = await execute(db, user, tool, plan)
    const sources = data.items.map(row => ({ route: row.route, title: row.title, context: row.teamName, date: row.meetingDate, excerpt: '', approvalStatus: row.approvalStatus }))
    const head = `${scope} · ${range} 기준 ${subject}`
    const summary = data.truncated ? `${head}이 100건을 초과하여 최신 100건만 표시합니다. 전체 건수는 별도로 조회할 수 있습니다.` : `${head}은 ${data.returned}건입니다.`
    const lines = data.items.map(row => `· ${row.title} (${row.teamName}, ${label[row.approvalStatus]})`)
    return { result: { ...base, criteria, sources, answer: [summary, ...lines].join('\n') }, outcome: 'answered', tool }
  } catch (error) {
    const denied = error instanceof MeetingToolError && ['FORBIDDEN_SCOPE', 'TEAM_UNRESOLVED', 'INVALID_VIEWER'].includes(error.code)
    const message = denied ? '요청하신 조회 범위를 열람할 권한이 없거나 확인할 수 없습니다.' : '회의록 목록을 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    return { result: { ...base, unavailable: !denied, answer: message }, outcome: denied ? 'permission' : 'unavailable', tool }
  }
}
