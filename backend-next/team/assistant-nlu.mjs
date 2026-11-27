// STEP 2-4A: NLU orchestration contract. Shadow/test use only.
// No database access, authorization, model HTTP call or execution in this module.
import { validateQueryPlanBatch, QueryPlanError } from './assistant-query-plan.mjs'

const clarificationFields = ['intent', 'team', 'period', 'status', 'subject']
const fields = ['domain', 'intent', 'scope', 'groupBy', 'sort']
const filterFields = ['team', 'person', 'company', 'excludeCompanies', 'keyword', 'status', 'period', 'role', 'excludeRoles', 'recordId', 'meetingKind', 'approvalStatus']
const allowedPaths = new Set([...fields, ...filterFields.map(k => `filters.${k}`), ...['start', 'end', 'field'].map(k => `filters.period.${k}`)])
const get = (obj, path) => path.split('.').reduce((v, k) => v?.[k], obj)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const isObject = v => v && typeof v === 'object' && !Array.isArray(v)
const unresolved = (reason, diagnostics = []) => ({ outcome: 'unresolved', plans: [], source: null, reason, diagnostics })

function checked(result, origin) {
  if (!isObject(result)) throw new Error(`${origin}: expected analysis object`)
  if (result.outcome === 'unknown') return { outcome: 'unknown' }
  if (result.outcome === 'clarify') {
    if (!clarificationFields.includes(result.field)) throw new Error(`${origin}: invalid clarification field`)
    return { outcome: 'clarify', field: result.field }
  }
  if (result.outcome !== 'planned') throw new Error(`${origin}: invalid outcome`)
  const plans = validateQueryPlanBatch(result.plans)
  // Rule certainty is a server-side adapter decision, not a number supplied by the LLM.
  if (origin === 'rules') {
    if (typeof result.complete !== 'boolean') throw new Error('rules: complete must be boolean')
    const locks = result.locks ?? []
    if (!Array.isArray(locks) || locks.length > 100) throw new Error('rules: invalid locks')
    for (const lock of locks) {
      if (!isObject(lock) || !Number.isInteger(lock.index) || lock.index < 0 || lock.index >= plans.length || !allowedPaths.has(lock.path)) throw new Error('rules: invalid lock')
      const value = get(plans[lock.index], lock.path)
      if (value == null || (Array.isArray(value) && !value.length)) throw new Error('rules: cannot lock unspecified field')
    }
    return { outcome: 'planned', plans, complete: result.complete, locks: locks.map(({ index, path }) => ({ index, path })) }
  }
  return { outcome: 'planned', plans }
}

function conflicts(rules, model) {
  if (rules?.outcome !== 'planned' || !rules.locks.length) return []
  // Do not guess correspondence between two differently decomposed requests.
  if (rules.plans.length !== model.plans.length) return ['plan count']
  return rules.locks.filter(({ index, path }) => !same(get(rules.plans[index], path), get(model.plans[index], path)))
    .map(({ index, path }) => `plans[${index}].${path}`)
}

// Race protects the caller even if a future adapter ignores AbortSignal.
// Actual adapters must also pass signal to fetch; this wrapper cannot stop arbitrary work.
async function boundedModel(adapter, input, timeoutMs, signal) {
  const controller = new AbortController()
  let timer, abortListener
  try {
    const stop = new Promise((_, reject) => {
      abortListener = () => { controller.abort(); reject(new Error('aborted')) }
      if (signal?.aborted) abortListener()
      else signal?.addEventListener('abort', abortListener, { once: true })
      timer = setTimeout(() => { controller.abort(); reject(new Error('model timeout')) }, timeoutMs)
    })
    if (controller.signal.aborted) return await stop
    return await Promise.race([stop, Promise.resolve().then(() => adapter({ ...input, signal: controller.signal }))])
  } finally {
    clearTimeout(timer)
    if (abortListener) signal?.removeEventListener('abort', abortListener)
  }
}

// Adapter contract:
// rules({question,today}) -> {outcome:'planned', plans, complete, locks:[{index,path}]}
// model({question,today,hints,signal}) -> {outcome:'planned',plans} | {outcome:'clarify',field} | {outcome:'unknown'}
// No authorization decisions or query text are accepted as plan fields.
export async function analyzeQuestion({ question, today, rules, model, timeoutMs = 8000, signal } = {}) {
  if (typeof question !== 'string' || !question.trim() || question.length > 500) return unresolved('invalid question')
  if (typeof today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(today)) return unresolved('invalid reference date')
  const day = new Date(`${today}T00:00:00Z`)
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== today || today.startsWith('0000-')) return unresolved('invalid reference date')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) return unresolved('invalid timeout')
  if (signal?.aborted) return unresolved('aborted')
  const input = { question: question.trim(), today }
  const diagnostics = []
  let rule
  if (typeof rules === 'function') {
    try { rule = checked(await rules(input), 'rules') }
    catch (error) { diagnostics.push({ stage: 'rules', reason: error instanceof QueryPlanError ? error.path : 'invalid or failed rule analysis' }) }
  }
  if (signal?.aborted) return unresolved('aborted', diagnostics)
  if (rule?.outcome === 'planned' && rule.complete) return { outcome: 'planned', plans: rule.plans, source: 'rules', diagnostics }
  if (rule?.outcome === 'clarify') return { outcome: 'clarify', field: rule.field, plans: [], source: 'rules', diagnostics }
  if (typeof model !== 'function') return unresolved('model adapter unavailable', diagnostics)
  let candidate
  try {
    const raw = await boundedModel(model, { ...input, hints: rule?.plans ? structuredClone(rule.plans) : [] }, timeoutMs, signal)
    candidate = checked(raw, 'model')
  } catch (error) {
    diagnostics.push({ stage: 'model', reason: error instanceof QueryPlanError ? error.path : error?.message === 'model timeout' ? 'model timeout' : error?.message === 'aborted' ? 'aborted' : 'invalid or failed model analysis' })
    return unresolved('model analysis failed', diagnostics)
  }
  if (signal?.aborted) return unresolved('aborted', diagnostics)
  if (candidate.outcome === 'unknown') return unresolved('model could not interpret', diagnostics)
  if (candidate.outcome === 'clarify') return { outcome: 'clarify', field: candidate.field, plans: [], source: 'model', diagnostics }
  const changed = conflicts(rule, candidate)
  if (changed.length) return unresolved('explicit condition conflict', [...diagnostics, ...changed.map(path => ({ stage: 'conflict', path }))])
  return { outcome: 'planned', plans: candidate.plans, source: 'model', diagnostics }
}
