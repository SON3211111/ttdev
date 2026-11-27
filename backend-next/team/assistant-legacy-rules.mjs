// STEP 2-4B: adapt the existing work parser to Query Plan v1.
// Shadow use only: a valid candidate is not evidence of correct interpretation.
// All candidates remain incomplete until the real parser/LLM benchmark is reviewed.
import { workQuestion, workPeriod, normalizeQuestion, extractConditions, companyWorkScope, urgentWords } from './assistant-work-query.mjs'
import { dueWords, statusSlot, expressionSlots, splitCompound } from './assistant-slots.mjs'
import { validateQueryPlan } from './assistant-query-plan.mjs'

const unknown = reason => ({ outcome: 'unknown', reason })
// Unsupported cases are deferred, not silently reduced to a simpler work query.
const nonWork = /회의|미팅|보고서|보고\s*서|업무보고|결재|승인|인원|직원|구성원|명단|변경\s*(?:이력|경위)|브리핑/u
const workCue = /업무|일정|할\s*일|작업|일거리/u
const contextCue = /^(?:그\s*(?:중|팀|거|것)|아니|그러면|그럼)/u
const unsupportedDate = /작년|재작년|내년|올해|금년|전년|까지|부터|사이|\d\s*[/.~-]\s*\d/u
const unsupportedExpression = /(?:팀|부서|담당자|업체|사람)\s*별|완료율|몇\s*퍼센트|%|누구|누가|담당자\s*(?:알려|보여)|말고|빼고|제외/u

export function createLegacyWorkRules({ viewerName = null, viewerTeamName = null } = {}) {
  return function legacyWorkRules({ question, today } = {}) {
    if (typeof question !== 'string' || typeof today !== 'string') return unknown('invalid input')
    const normalized = normalizeQuestion(question.trim())
    if (!workCue.test(normalized) || nonWork.test(normalized) || contextCue.test(normalized)) return unknown('not an independent basic work question')
    const expr = expressionSlots(normalized)
    if (unsupportedDate.test(normalized) || unsupportedExpression.test(normalized) || urgentWords.test(normalized) ||
      expr.compare || expr.sort || expr.each || expr.together || splitCompound(normalized)) return unknown('complex or unsupported condition')
    let parsed, extracted
    try {
      // Marker identifies grammatical self-reference; never becomes a person or permission in the plan.
      const selfMarker = viewerName || '__nlu_self_reference__'
      extracted = extractConditions(normalized, { viewerName: selfMarker, today })
      parsed = workQuestion(normalized, null, selfMarker, today)
    } catch { return unknown('legacy parser failed') }
    if (!parsed || parsed.exclude) return unknown('legacy parser could not represent the request')
    const self = Boolean(extracted.self)
    if (self && (parsed.team || extracted.person)) return unknown('combined self and team/person')
    let scope = 'authorized', team = null
    if (self) scope = 'self'
    else if (parsed.team === companyWorkScope) scope = 'company'
    else if (parsed.team) {
      scope = 'team'
      team = parsed.team === '우리팀' ? viewerTeamName : parsed.team
      if (!team) return unknown('viewer team unavailable')
    }
    // The old parser defaults to open/all. Keep absence distinct from explicit all.
    const status = statusSlot(normalized) ?? null
    let period = null
    if (parsed.period) {
      try {
        const range = workPeriod(parsed.period, today)
        if (!range || range.length !== 2) return unknown('invalid legacy period')
        period = { start: range[0], end: range[1], field: parsed.dateField }
      } catch { return unknown('invalid legacy period') }
    }
    let plan
    try {
      plan = validateQueryPlan({ version: 1, domain: 'work', intent: expr.count ? 'count' : 'list', scope,
        filters: { team, person: self ? null : parsed.name, keyword: parsed.keyword, status, period } })
    } catch { return unknown('invalid mapped plan') }
    // Keep only explicit constraints. A raw keyword is not a resolved customer/person ID.
    // Inferred domain/intent and implicit overlap are not locked at this stage.
    const locks = []
    const lock = path => locks.push({ index: 0, path })
    if (scope !== 'authorized') lock('scope')
    if (team) lock('filters.team')
    if (plan.filters.person) lock('filters.person')
    if (status) lock('filters.status')
    if (period) {
      lock('filters.period.start'); lock('filters.period.end')
      if (period.field === 'start' || (period.field === 'due' && dueWords.test(normalized))) lock('filters.period.field')
    }
    return { outcome: 'planned', plans: [plan], complete: false, locks }
  }
}
