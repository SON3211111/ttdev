import test from 'node:test'
import assert from 'node:assert/strict'
import { validateQueryPlan, validateQueryPlanBatch, QueryPlanError } from './assistant-query-plan.mjs'

const base = (overrides = {}) => ({ version: 1, domain: 'work', intent: 'list', scope: 'authorized', ...overrides })
const reject = (input, path) => assert.throws(() => validateQueryPlan(input), error => error instanceof QueryPlanError && error.path === path)

test('미지정 상태와 명시적인 모든 상태를 구별', () => {
  assert.equal(validateQueryPlan(base()).filters.status, null)
  assert.equal(validateQueryPlan(base({ filters: { status: 'all' } })).filters.status, 'all')
})
test('팀, 지연, 기간, 업체 제외를 독립적으로 보존', () => {
  const filters = { team: '솔루션개발 2팀', status: 'overdue', period: { start: '2026-11-23', end: '2026-11-29', field: 'due' }, excludeCompanies: ['삼성전자'] }
  const plan = validateQueryPlan(base({ scope: 'team', filters }))
  for (const [k,v] of Object.entries(filters)) assert.deepEqual(plan.filters[k], v)
  assert.notEqual(plan.filters.period, filters.period)
})
test('누적 지연은 기간 미지정으로 보존', () => {
  const plan = validateQueryPlan(base({ filters: { status: 'overdue' } }))
  assert.equal(plan.filters.period, null)
})
test('어제까지는 상한만 있는 기간으로 표현 가능', () => {
  assert.deepEqual(validateQueryPlan(base({ filters: { period: { end: '2026-11-25', field: 'due' } } })).filters.period, { start: null, end: '2026-11-25', field: 'due' })
})
test('작년 3월의 확정된 기간을 변경하지 않음', () => {
  const period = { start: '2025-03-01', end: '2025-03-31', field: 'meeting' }
  assert.deepEqual(validateQueryPlan(base({ domain: 'meeting', filters: { period } })).filters.period, period)
})
test('전사 브리핑과 일반 인사를 구분', () => {
  assert.equal(validateQueryPlan(base({ domain: 'briefing', intent: 'summary', scope: 'company' })).domain, 'briefing')
  assert.equal(validateQueryPlan(base({ domain: 'chat', intent: 'identity' })).intent, 'identity')
})
test('대표 제외 인원 조회', () => {
  assert.deepEqual(validateQueryPlan(base({ domain: 'org', intent: 'count', scope: 'company', filters: { excludeRoles: ['ceo'] } })).filters.excludeRoles, ['ceo'])
})
test('미완료 업무 우선순위와 정렬 방향 보존', () => {
  const plan = validateQueryPlan(base({ intent: 'priority', filters: { status: 'open' }, sort: { field: 'due', direction: 'asc' } }))
  assert.equal(plan.filters.status, 'open')
  assert.equal(plan.sort.direction, 'asc')
})
test('복합 요청은 독립 계획 배열', () => {
  const plans = validateQueryPlanBatch([base({ domain: 'org', intent: 'count' }), base({ intent: 'list' })])
  assert.equal(plans.length, 2)
  assert.equal(plans[0].domain, 'org')
  assert.equal(plans[1].domain, 'work')
})
test('잘못된 버전, 의도, 범위 거부', () => {
  reject(base({ version: 2 }), 'version')
  reject(base({ intent: 'delete' }), 'intent')
  reject(base({ scope: 'admin' }), 'scope')
})
test('LLM이 권한 및 SQL을 추가할 수 없음', () => {
  reject(base({ canViewAll: true }), 'plan.canViewAll')
  reject(base({ filters: { sql: 'SELECT * FROM team_work' } }), 'filters.sql')
})
test('팀 필수 조건 및 범위 충돌 거부', () => {
  reject(base({ scope: 'team' }), 'filters.team')
  reject(base({ scope: 'company', filters: { team: '개발팀' } }), 'filters.team')
  reject(base({ scope: 'self', filters: { person: '다른 사용자' } }), 'filters.person')
})
test('잘못된 상태와 날짜 필드 거부', () => {
  reject(base({ filters: { status: 'DONE' } }), 'filters.status')
  reject(base({ filters: { period: { start: '2026-11-26', field: 'meeting' } } }), 'filters.period.field')
})
test('존재하지 않는 날짜, 역전 기간 거부', () => {
  reject(base({ filters: { period: { start: '2026-02-30', field: 'due' } } }), 'filters.period.start')
  reject(base({ filters: { period: { start: '2026-11-30', end: '2026-11-01', field: 'due' } } }), 'filters.period')
})
test('동일 업체 포함 및 제외 충돌 거부', () => {
  reject(base({ filters: { company: '삼성전자', excludeCompanies: ['삼성 전자'] } }), 'filters.excludeCompanies')
})
test('도메인에 맞지 않는 필터 및 정렬 거부', () => {
  reject(base({ domain: 'org', intent: 'count', filters: { status: 'done' } }), 'filters.status')
  reject(base({ sort: { field: 'arbitrary_sql', direction: 'asc' } }), 'sort.field')
})
test('정규화 결과를 다시 검증해도 동일', () => {
  const plan = validateQueryPlan(base({ filters: { company: ' 삼성전자 ', excludeCompanies: ['기아', '기아'] } }))
  assert.deepEqual(validateQueryPlan(plan), plan)
  assert.deepEqual(plan.filters.excludeCompanies, ['기아'])
})
test('복합 요청의 잘못된 계획은 전체 검증 실패', () => {
  assert.throws(() => validateQueryPlanBatch([base(), base({ intent: 'delete' })]), QueryPlanError)
  assert.throws(() => validateQueryPlanBatch([]), QueryPlanError)
})
