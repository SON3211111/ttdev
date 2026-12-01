import test from 'node:test'
import assert from 'node:assert/strict'
import { applyPlanEdits, planFields, planView, validatePlanEdits } from './assistant-plan-edit.mjs'
import { workPlanFromFilters, filtersFromWorkPlan } from './assistant-work-plan.mjs'
import { QueryPlanError } from './assistant-query-plan.mjs'

const today = '2026-11-30'
const base = workPlanFromFilters({ name: null, team: '우리팀', keyword: null, exclude: null, period: 'thisWeek', status: 'open', dateField: 'due', overdue: false }, { question: '우리 팀 이번 주 마감 미완료', today })
const edit = (...items) => applyPlanEdits(base, validatePlanEdits(items), today)

test('업체 조건과 같은 방향의 중복 검색어만 제거한다', () => {
  const plan = edit({ field: 'company', op: 'add', value: 'KT' }, { field: 'company', op: 'add', value: 'SKT' },
    { field: 'keyword', op: 'set', value: 'K T' }, { field: 'excludeCompany', op: 'add', value: '삼성전자' },
    { field: 'exclude', op: 'set', value: '삼성 전자' })
  assert.deepEqual(plan.filters.companies, ['KT', 'SKT'])
  assert.deepEqual(plan.filters.excludeCompanies, ['삼성전자'])
  assert.equal(plan.filters.keyword, null)
  assert.deepEqual(plan.filters.excludeKeywords, [])
  assert.equal(applyPlanEdits(plan, [{ field: 'keyword', op: 'set', value: '현장 점검' }], today).filters.keyword, '현장 점검')
})

test('복합 상태와 업체 제외를 직접 지정하고 다시 제거할 수 있다', () => {
  const plan = edit({ field: 'status', op: 'set', value: 'done+progress' }, { field: 'excludeCompany', op: 'add', value: 'KT' })
  assert.deepEqual(plan.filters.status, { include: ['done', 'progress'] })
  assert.deepEqual(filtersFromWorkPlan(plan).excludeCompanies, ['KT'])
  assert.ok(planView(plan).items.some(item => item.field === 'excludeCompany' && item.value === 'KT'))
  const removed = applyPlanEdits(plan, validatePlanEdits([{ field: 'excludeCompany', op: 'remove', value: 'KT' }]), today)
  assert.deepEqual(removed.filters.excludeCompanies, [])
  assert.throws(() => applyPlanEdits(plan, validatePlanEdits([{ field: 'company', op: 'add', value: 'KT' }]), today), QueryPlanError)
})

test('조건 칩 편집은 Query Plan의 해당 조건만 바꾸고 나머지는 유지한다', () => {
  const plan = edit({ field: 'status', op: 'set', value: 'all' })
  assert.equal(plan.filters.status, 'all')
  assert.deepEqual(plan.filters.period, base.filters.period)
  assert.equal(plan.filters.team, '우리팀')
})

test('제외·업체·기한 초과 추가와 삭제', () => {
  const added = edit({ field: 'exclude', op: 'add', value: 'KT' }, { field: 'company', op: 'add', value: '삼성전자' }, { field: 'overdue', op: 'add', value: 'true' })
  assert.deepEqual(added.filters.excludeKeywords, ['KT'])
  assert.deepEqual(added.filters.companies, ['삼성전자'])
  assert.equal(added.filters.overdue, true)
  const removed = applyPlanEdits(added, validatePlanEdits([{ field: 'exclude', op: 'remove' }, { field: 'company', op: 'remove', value: '삼성전자' }, { field: 'overdue', op: 'remove' }]), today)
  assert.deepEqual(removed.filters.excludeKeywords, [])
  assert.equal(removed.filters.companies, undefined)
  assert.equal(removed.filters.overdue, false)
})

test('기간은 서버 기준일로 다시 계산하고 날짜 기준은 유지한다', () => {
  const plan = edit({ field: 'period', op: 'set', value: 'nextWeek' })
  assert.deepEqual(plan.filters.period, { start: '2026-12-07', end: '2026-12-13', field: 'due', key: 'nextWeek' })
  assert.equal(filtersFromWorkPlan(plan).dateField, 'due')
  assert.equal(edit({ field: 'period', op: 'remove' }).filters.period, null)
})

test('범위 변경: 회사 전체·특정 팀·열람 가능한 전체', () => {
  assert.deepEqual([edit({ field: 'scope', op: 'set', value: 'company' })].map(p => [p.scope, p.filters.team])[0], ['company', null])
  assert.deepEqual([edit({ field: 'scope', op: 'set', value: '기술영업 1팀' })].map(p => [p.scope, p.filters.team])[0], ['team', '기술영업 1팀'])
  assert.deepEqual([edit({ field: 'scope', op: 'remove' })].map(p => [p.scope, p.filters.team])[0], ['authorized', null])
})

test('허용되지 않는 값과 형식은 실행 전에 거부한다', () => {
  assert.throws(() => edit({ field: 'status', op: 'set', value: 'deleted' }), QueryPlanError)
  assert.throws(() => edit({ field: 'period', op: 'set', value: '2026년 아무때나' }), QueryPlanError)
  assert.throws(() => edit({ field: 'dateField', op: 'set', value: 'due' }, { field: 'period', op: 'remove' }, { field: 'dateField', op: 'set', value: 'start' }), QueryPlanError)
  assert.throws(() => validatePlanEdits([{ field: 'sql', op: 'set', value: 'x' }]), QueryPlanError)
  assert.throws(() => validatePlanEdits([{ field: 'keyword', op: 'set', value: 'a\u0000b' }]), QueryPlanError)
  assert.throws(() => validatePlanEdits([]), QueryPlanError)
  assert.throws(() => applyPlanEdits({ ...base, domain: 'meeting', intent: 'list', filters: {} }, validatePlanEdits([{ field: 'status', op: 'set', value: 'all' }]), today), QueryPlanError)
})

test('조건 칩은 실행 Plan의 조건을 모두 보여주고, 확정 후보는 조건 이름으로 구분한다', () => {
  const plan = edit({ field: 'exclude', op: 'add', value: 'KT' }, { field: 'personal', op: 'add', value: 'only' })
  const { items, addable } = planView(plan)
  assert.deepEqual(items.map(i => i.field), ['intent', 'scope', 'exclude', 'status', 'period', 'dateField', 'personal'])
  assert.ok(items.find(i => i.field === 'exclude').removable)
  assert.ok(!addable.some(a => a.field === 'exclude' || a.field === 'personal'))
  assert.deepEqual(planFields(plan), ['intent', 'scope', 'exclude', 'status', 'period', 'personal'])
})

test('같은 대상을 검색어와 제외로 동시에 지정한 Plan은 실행 전에 거부한다', () => {
  const withKeyword = edit({ field: 'keyword', op: 'set', value: '삼성전자' })
  assert.throws(() => applyPlanEdits(withKeyword, validatePlanEdits([{ field: 'exclude', op: 'add', value: '삼성 전자' }]), today), QueryPlanError)
  const withCompany = edit({ field: 'company', op: 'add', value: 'KT' })
  assert.throws(() => applyPlanEdits(withCompany, validatePlanEdits([{ field: 'exclude', op: 'add', value: 'kt' }]), today), QueryPlanError)
})

test('조건 칩에 출처(사용자 확정·AI 해석·기본값·이전 대화)를 붙인다', () => {
  const { items } = planView(base, { status: 'default', period: 'inherited', scope: 'user' })
  const source = field => items.find(i => i.field === field).source
  assert.equal(source('status'), 'default')
  assert.equal(source('period'), 'inherited')
  assert.equal(source('dateField'), 'inherited')
  assert.equal(source('scope'), 'user')
  assert.equal(source('intent'), 'ai')
})
