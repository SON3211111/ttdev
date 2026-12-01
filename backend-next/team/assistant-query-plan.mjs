// Phase 2-3: 공통 조회 계획 v1. 외부 의존성 없는 검증 모듈.
// NLU 출력은 신뢰하지 않는다. 이 모듈은 조회/권한 승인/SQL 생성/실행을 하지 않는다.
// null은 미지정이며, all과 다르다. 기본 조회 정책은 실행 전에 별도로 확정한다.
export const QUERY_PLAN_VERSION = 1

const intents = {
  work: ['list', 'count', 'overview', 'aggregate', 'compare', 'priority', 'assignee', 'history'],
  meeting: ['list', 'count', 'summary', 'search'],
  report: ['list', 'count', 'summary', 'search'],
  org: ['list', 'count', 'aggregate', 'compare'],
  approval: ['list', 'count'],
  briefing: ['summary'],
  document: ['search', 'summary'],
  chat: ['greeting', 'thanks', 'identity', 'help', 'out_of_scope'],
}
const scopes = ['authorized', 'company', 'team', 'self']
const statuses = ['waiting', 'progress', 'done', 'overdue', 'open', 'all']
const workStates = ['done', 'progress', 'waiting']
const dateFields = {
  work: ['due', 'start', 'overlap', 'completed'],
  meeting: ['meeting'], report: ['report'], approval: ['meeting'],
  briefing: ['calendar'], document: ['record'],
}
const roles = ['executive', 'ceo', 'lead', 'member']
const groups = { work: ['team', 'person', 'company', 'status'], org: ['team', 'role'], meeting: ['team', 'kind'], report: ['team'], approval: ['team', 'status'] }
const sorts = { work: ['due', 'start', 'completed', 'count', 'name', 'completionRate'], org: ['count', 'name'], meeting: ['meeting', 'count'], report: ['report', 'count'], approval: ['meeting', 'count'] }
const filterKeys = ['team', 'person', 'company', 'companies', 'personal', 'excludeCompanies', 'excludeKeywords', 'keyword', 'status', 'overdue', 'notOverdue', 'period', 'role', 'excludeRoles', 'recordId', 'meetingKind', 'approvalStatus']
const allowed = {
  work: ['team', 'person', 'company', 'companies', 'personal', 'excludeCompanies', 'excludeKeywords', 'keyword', 'status', 'overdue', 'notOverdue', 'period', 'recordId'],
  meeting: ['team', 'keyword', 'period', 'meetingKind', 'approvalStatus', 'recordId'],
  report: ['team', 'keyword', 'period', 'recordId'],
  org: ['team', 'person', 'role', 'excludeRoles'],
  approval: ['team', 'period', 'meetingKind', 'approvalStatus'],
  briefing: ['team', 'person', 'period'],
  document: ['team', 'keyword', 'company', 'excludeCompanies', 'period', 'recordId'],
  chat: [],
}

export class QueryPlanError extends Error {
  constructor(path, reason) {
    super(`${path}: ${reason}`)
    this.name = 'QueryPlanError'
    this.path = path
  }
}
const fail = (path, reason) => { throw new QueryPlanError(path, reason) }
function object(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, 'expected plain object')
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${path}.${key}`, 'unknown field')
  return value
}
function choice(value, values, path, optional = false) {
  if (optional && value == null) return null
  if (!values.includes(value)) fail(path, 'invalid value')
  return value
}
function text(value, path, max = 150) {
  if (value == null) return null
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) fail(path, 'invalid text')
  return value.trim()
}
function list(value, path, parse) {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 10) fail(path, 'expected array of at most 10 items')
  const items = Array.from(value, (item, i) => {
    if (item == null) fail(`${path}[${i}]`, 'null item')
    return parse(item, `${path}[${i}]`)
  })
  return [...new Set(items)]
}
export function validateWorkStatus(value) {
  const path = 'filters.status'
  if (value == null || typeof value !== 'object') return choice(value, statuses, path, true)
  object(value, path, ['include', 'exclude'])
  const read = key => {
    const items = list(value[key], `${path}.${key}`, (item, at) => choice(item, workStates, at))
    if (!items.length) fail(`${path}.${key}`, 'expected non-empty state list')
    return items
  }
  if (!Object.keys(value).length) fail(path, 'expected include or exclude')
  const included = Object.hasOwn(value, 'include') ? read('include') : workStates
  const excluded = Object.hasOwn(value, 'exclude') ? read('exclude') : []
  const include = workStates.filter(state => included.includes(state) && !excluded.includes(state))
  if (!include.length) fail(path, 'empty effective state set')
  return { include }
}

export function workStatusMembers(status) {
  const normalized = validateWorkStatus(status)
  if (normalized == null) return []
  if (typeof normalized === 'object') return normalized.include
  if (normalized === 'all') return workStates
  if (normalized === 'open' || normalized === 'overdue') return workStates.slice(1)
  return [normalized]
}
function date(value, path) {
  if (value == null) return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) fail(path, 'expected YYYY-MM-DD')
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value.startsWith('0000-')) fail(path, 'invalid calendar date')
  return value
}
const periodKey = /^(?:today|tomorrow|yesterday|thisWeek|nextWeek|lastWeek|thisMonth|nextMonth|lastMonth|\d{4}-\d{2}(?:-\d{2})?)$/u
function period(value, domain) {
  if (value == null) return null
  object(value, 'filters.period', ['start', 'end', 'field', 'key'])
  const start = date(value.start, 'filters.period.start')
  const end = date(value.end, 'filters.period.end')
  if (!start && !end) fail('filters.period', 'at least one bound required')
  if (start && end && start > end) fail('filters.period', 'start after end')
  const field = choice(value.field, dateFields[domain] ?? [], 'filters.period.field')
  // 업무 Plan은 기존 업무 실행기가 쓰는 기간 이름(thisWeek, YYYY-MM 등)을 함께 보관한다(선택).
  if (value.key == null) return { start, end, field }
  if (domain !== 'work' || typeof value.key !== 'string' || !periodKey.test(value.key)) fail('filters.period.key', 'invalid value')
  return { start, end, field, key: value.key }
}

// 입력을 복제·정규화한다. 알 수 없는 필드나 상충 조건은 무시하지 않고 거부한다.
export function validateQueryPlan(input) {
  object(input, 'plan', ['version', 'domain', 'intent', 'scope', 'filters', 'groupBy', 'sort'])
  if (input.version !== QUERY_PLAN_VERSION) fail('version', 'unsupported version')
  const domain = choice(input.domain, Object.keys(intents), 'domain')
  const intent = choice(input.intent, intents[domain], 'intent')
  const scope = choice(input.scope, scopes, 'scope')
  const raw = object(input.filters === undefined ? {} : input.filters, 'filters', filterKeys)
  const filters = {
    team: text(raw.team, 'filters.team'), person: text(raw.person, 'filters.person'),
    company: text(raw.company, 'filters.company'),
    ...(raw.companies != null && { companies: list(raw.companies, 'filters.companies', (v, p) => text(v, p, 80)) }),
    ...(raw.personal != null && { personal: raw.personal === 'only' ? 'only' : fail('filters.personal', 'expected only') }),
    excludeCompanies: list(raw.excludeCompanies, 'filters.excludeCompanies', text),
    ...(domain === 'work' && { excludeKeywords: list(raw.excludeKeywords, 'filters.excludeKeywords', (v, p) => text(v, p, 40)) }),
    ...(domain !== 'work' && raw.excludeKeywords != null && fail('filters.excludeKeywords', `not supported for ${domain}`)),
    keyword: text(raw.keyword, 'filters.keyword', 300),
    ...(domain === 'work' && { overdue: raw.overdue == null ? false : typeof raw.overdue === 'boolean' ? raw.overdue : fail('filters.overdue', 'expected boolean') }),
    ...(domain !== 'work' && raw.overdue != null && fail('filters.overdue', `not supported for ${domain}`)),
    // 기한 미도래(마감일 ≥ 오늘, 미완료). 기한 초과와 동시에 참일 수 없다.
    ...(domain === 'work' && raw.notOverdue != null && (typeof raw.notOverdue !== 'boolean' ? fail('filters.notOverdue', 'expected boolean') : raw.notOverdue && raw.overdue === true ? fail('filters.notOverdue', 'conflicts with overdue') : raw.notOverdue && { notOverdue: true })),
    ...(domain !== 'work' && raw.notOverdue != null && fail('filters.notOverdue', `not supported for ${domain}`)),
    status: domain === 'work' ? validateWorkStatus(raw.status) : choice(raw.status, statuses, 'filters.status', true),
    period: period(raw.period, domain),
    role: choice(raw.role, roles, 'filters.role', true),
    excludeRoles: list(raw.excludeRoles, 'filters.excludeRoles', (v, p) => choice(v, roles, p)),
    recordId: text(raw.recordId, 'filters.recordId', 100),
    meetingKind: choice(raw.meetingKind, ['daily', 'weekly'], 'filters.meetingKind', true),
    approvalStatus: choice(raw.approvalStatus, ['draft', 'pending', 'approved'], 'filters.approvalStatus', true),
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value != null && (!Array.isArray(value) || value.length) && !allowed[domain].includes(key)) fail(`filters.${key}`, `not supported for ${domain}`)
  }
  if (scope === 'team' && !filters.team) fail('filters.team', 'required for team scope')
  if (scope !== 'team' && filters.team) fail('filters.team', 'team filter requires team scope')
  if (scope === 'self' && filters.person) fail('filters.person', 'self scope cannot name another person')
  if (domain === 'chat' && scope !== 'authorized') fail('scope', 'chat uses authorized scope')
  const key = value => value.normalize('NFKC').replace(/\s/gu, '').toLowerCase()
  if (domain === 'work') {
    const included = [filters.company, ...(filters.companies ?? [])].filter(Boolean)
    if (filters.keyword && included.some(value => key(value) === key(filters.keyword))) filters.keyword = null
    filters.excludeKeywords = filters.excludeKeywords.filter(word => !filters.excludeCompanies.some(value => key(value) === key(word)))
  }
  if (filters.company && filters.excludeCompanies.some(v => key(v) === key(filters.company))) fail('filters.excludeCompanies', 'contradicts company')
  if (filters.companies?.some(company => filters.excludeCompanies.some(value => key(company) === key(value)))) fail('filters.excludeCompanies', 'contradicts companies')
  // 같은 대상을 검색어(포함)와 제외로 동시에 지정할 수 없다.
  if (filters.keyword && (filters.excludeKeywords ?? []).some(v => key(v) === key(filters.keyword))) fail('filters.excludeKeywords', 'contradicts keyword')
  if (filters.companies?.length && (filters.excludeKeywords ?? []).some(v => filters.companies.some(c => key(c) === key(v)))) fail('filters.excludeKeywords', 'contradicts companies')
  if (filters.role && filters.excludeRoles.includes(filters.role)) fail('filters.excludeRoles', 'contradicts role')
  const groupBy = choice(input.groupBy, groups[domain] ?? [], 'groupBy', true)
  let sort = null
  if (input.sort != null) {
    object(input.sort, 'sort', ['field', 'direction'])
    sort = { field: choice(input.sort.field, sorts[domain] ?? [], 'sort.field'), direction: choice(input.sort.direction, ['asc', 'desc'], 'sort.direction') }
  }
  return { version: QUERY_PLAN_VERSION, domain, intent, scope, filters, groupBy, sort }
}

// 복합 요청은 여러 독립 계획으로 보관한다. 조건 전파 및 실제 합산은 다음 단계에서 구현.
export function validateQueryPlanBatch(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 6) fail('plans', 'expected 1 to 6 plans')
  return input.map(validateQueryPlan)
}
