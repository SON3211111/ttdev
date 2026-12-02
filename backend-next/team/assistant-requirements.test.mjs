import assert from 'node:assert/strict'
import test from 'node:test'
import { compareRequirements, requiredStates, requiredWindow, requirementSpec } from './assistant-requirements.mjs'

const today = '2026-12-02'
const allowed = q => requiredStates(q)?.allowed ?? null

test('상태 요구: 이미 시작함과 끝나지 않음을 각각 남기고 교집합을 낸다(J05)', () => {
  assert.deepEqual(allowed('이미 시작했지만 아직 끝나지 않은 업무 중 삼성전자랑 KT 건은 빼고 보여줘'), ['progress'])
  // 같은 뜻의 재표현
  assert.deepEqual(allowed('시작은 했는데 안 끝난 일'), ['progress'])
  assert.deepEqual(allowed('착수했지만 미완료인 업무'), ['progress'])
  assert.deepEqual(allowed('벌써 손댄 일 중에 마무리 못 한 거'), ['progress'])
  // 뜻이 달라지는 최소 차이: 시작하지 않음 / 끝나지 않음만 / 시작함만
  assert.deepEqual(allowed('시작도 안 한 미완료 업무'), ['waiting'])
  assert.deepEqual(allowed('아직 끝나지 않은 업무'), ['progress', 'waiting'])
  assert.deepEqual(allowed('이미 시작한 업무'), ['done', 'progress'])
})

test('상태 요구: 날짜 조건으로 쓰인 "시작한"·제외 절 안의 표현은 상태 요구가 아니다', () => {
  assert.equal(requiredStates('이번 주에 시작한 업무'), null)
  assert.equal(requiredStates('우리 팀 업무 보여줘'), null)
  // 제외 절 안의 "시작한 건"은 긍정 요구로 읽지 않는다(극성은 기존 극성 검사가 맡는다).
  assert.equal(requiredStates('시작한 건 빼고 보여줘')?.evidence.some(e => e.kind === 'started') ?? false, false)
})

test('기간 요구: 기준일에서 N일 이내를 절대 날짜로 바꾼다(C02)', () => {
  assert.deepEqual(requiredWindow('오늘부터 7일 이내 마감인 업무 알려줘', today), { start: '2026-12-02', end: '2026-12-09', field: 'due', evidence: '오늘부터 7일 이내' })
  assert.deepEqual(requiredWindow('앞으로 일주일 안에 마감되는 업무', today)?.end, '2026-12-09')
  assert.deepEqual(requiredWindow('향후 2주 동안 마감 업무', today)?.end, '2026-12-16')
  assert.deepEqual(requiredWindow('3일 이내 마감', today)?.end, '2026-12-05')
  assert.equal(requiredWindow('앞으로 사흘 안에 끝내야 할 일', today)?.end, '2026-12-05')
  // 날짜 표현과 구분: "12월 7일", "7일까지"(기준점 없음)는 기간 요구가 아니다.
  assert.equal(requiredWindow('12월 7일 마감 업무', today), null)
  assert.equal(requiredWindow('7일까지 마감 업무', today), null)
  assert.equal(requiredWindow('우리 팀 업무', today), null)
})

test('실행 전 대조: 원문 요구와 다른 상태·기간이면 근거와 함께 고친 조건을 낸다', () => {
  const j05 = compareRequirements(requirementSpec('이미 시작했지만 아직 끝나지 않은 업무', today), { status: 'open', period: null })
  assert.deepEqual(j05.mismatches.map(m => m.code), ['REQUIREMENT_STATUS'])
  assert.equal(j05.repaired.status, 'progress')
  assert.match(j05.mismatches[0].detail, /대기/u)

  const c02 = compareRequirements(requirementSpec('오늘부터 7일 이내 마감인 업무', today), { status: 'all', period: { start: today, end: today, field: 'due', key: 'today' } })
  assert.deepEqual(c02.mismatches.map(m => m.code), ['REQUIREMENT_PERIOD'])
  assert.deepEqual(c02.repaired.period, { start: '2026-12-02', end: '2026-12-09', field: 'due' })

  // 빈 결과여도 적용 조건이 맞으면 불일치가 없다. 요구보다 좁은 상태(후속 "그중")도 허용한다.
  assert.equal(compareRequirements(requirementSpec('이미 시작했지만 끝나지 않은 업무', today), { status: 'progress' }).repaired, null)
  assert.equal(compareRequirements(requirementSpec('아직 안 끝난 업무', today), { status: 'waiting' }).repaired, null)
  assert.equal(compareRequirements(requirementSpec('오늘부터 7일 이내 마감', today), { status: 'all', period: { start: today, end: '2026-12-09', field: 'due' } }).repaired, null)
  // 기간 축이 다르면(업무 기간 겹침) 불일치다.
  assert.equal(compareRequirements(requirementSpec('오늘부터 7일 이내 마감', today), { status: 'all', period: { start: today, end: '2026-12-09', field: 'overlap' } }).mismatches[0].code, 'REQUIREMENT_PERIOD')
})

test('상태 요구가 서로 모순이면 고치지 않는다', () => {
  const spec = requirementSpec('시작 안 한 것 중에 이미 시작한 업무', today)
  assert.equal(spec.states.conflict, true)
  assert.equal(compareRequirements(spec, { status: 'open' }).repaired, null)
})

test('실행 전 검사(verifyCandidate): 원문 요구와 다른 업무 계획은 REPAIR로 고친 계획을 낸다', async () => {
  const { analyzeRequest, verifyCandidate } = await import('./assistant-agent.mjs')
  const plan = (filters) => ({ domain: 'work', intent: 'list', scope: 'team', filters: { team: '솔루션개발 2팀', ...filters } })
  const j05 = verifyCandidate(analyzeRequest('이미 시작했지만 아직 끝나지 않은 우리 팀 업무', { today }), { tool: 'work', plan: plan({ status: 'open' }) })
  assert.equal(j05.status, 'REPAIR')
  assert.equal(j05.repair.plan.filters.status, 'progress')
  assert.ok(j05.issues.some(i => i.code === 'REQUIREMENT_STATUS'))
  const c02 = verifyCandidate(analyzeRequest('오늘부터 7일 이내 마감인 우리 팀 업무', { today }), { tool: 'work', plan: plan({ status: 'all', period: { start: today, end: today, field: 'due', key: 'today' } }) })
  assert.equal(c02.status, 'REPAIR')
  assert.deepEqual(c02.repair.plan.filters.period, { start: today, end: '2026-12-09', field: 'due' })
  // 원문 요구와 맞는 계획은 그대로 실행한다.
  const ok = verifyCandidate(analyzeRequest('이미 시작했지만 아직 끝나지 않은 우리 팀 업무', { today }), { tool: 'work', plan: plan({ status: 'progress' }) })
  assert.equal(ok.status, 'EXECUTE')
})

test('검증기 기본 범위: 명시적 상태·기한 초과·상대 기간을 원문에서 읽는다', async () => {
  const { requirementSpec, compareRequirements, requirementCoverage } = await import('./assistant-requirements.mjs')
  const T = '2026-12-02'
  assert.deepEqual(requirementSpec('우리 팀 대기 업무 알려줘', T).states.allowed, ['waiting'])
  assert.deepEqual(requirementSpec('완료랑 진행 중인 업무', T).states.allowed, ['done', 'progress'])
  assert.equal(requirementSpec('완료 포함 전체 업무', T).states, null)
  assert.equal(requirementSpec('결재 대기 회의록', T).states, null)
  assert.deepEqual(requirementSpec('완료되지 않은 업무', T).states.allowed, ['progress', 'waiting'])
  assert.equal(requirementSpec('대기 업무 빼고 보여줘', T).states, null)
  assert.ok(requirementSpec('기한 지난 대기 업무', T).overdue)
  assert.equal(requirementSpec('마감이 지나지 않은 업무', T).overdue, null)
  assert.deepEqual(requirementSpec('우리 팀 이번 주 마감 업무', T).window, { key: 'thisWeek', start: '2026-11-30', end: '2026-12-06', field: 'due', evidence: '이번 주' })
  assert.deepEqual([requirementSpec('지난달 완료 업무', T).window.start, requirementSpec('지난달 완료 업무', T).window.end], ['2026-11-01', '2026-11-30'])
  assert.equal(requirementSpec('지난주 대비 이번 주 완료 건수', T).window, null)
  assert.equal(requirementSpec('다음 주 월요일 마감', T).window, null)
  assert.equal(requirementSpec('오늘 기준 기한 초과', T).window, null)
  // 명시 상태는 정확히 그 집합: 넓어도 빠져도 고친다.
  const wide = compareRequirements(requirementSpec('우리 팀 대기 업무', T), { status: 'all' })
  assert.equal(wide.repaired.status, 'waiting')
  const narrow = compareRequirements(requirementSpec('완료랑 진행 중인 업무', T), { status: 'progress' })
  assert.deepEqual(narrow.repaired.status, { include: ['done', 'progress'] })
  const overdue = compareRequirements(requirementSpec('기한 초과 업무', T), { status: 'all', overdue: false })
  assert.equal(overdue.repaired.overdue, true)
  assert.equal(overdue.repaired.status, 'open')
  const week = compareRequirements(requirementSpec('이번 주 마감 업무', T), { status: 'all', period: null })
  assert.deepEqual(week.repaired.period, { start: '2026-11-30', end: '2026-12-06', field: 'due', key: 'thisWeek' })
  // 확인 범위: 원문에서 읽지 못한 조건이 계획에 있으면 대조하지 못한 조건으로 남긴다.
  assert.deepEqual(requirementCoverage(requirementSpec('내일 마감 업무', T), { status: 'all', period: { start: '2026-12-03', end: '2026-12-03', field: 'due' } }).unchecked, ['period'])
  assert.deepEqual(requirementCoverage(requirementSpec('우리 팀 대기 업무', T), { status: 'waiting' }), { checked: ['status'], unchecked: [] })
})

test('검증기 절대 날짜: 날짜·날짜 범위·달을 원문에서 읽고, 빠진 기간을 보정한다', async () => {
  const { requirementSpec, compareRequirements } = await import('./assistant-requirements.mjs')
  const T = '2026-12-02'
  const w = q => requirementSpec(q, T).window
  assert.deepEqual([w('12월 7일 마감 업무').start, w('12월 7일 마감 업무').end, w('12월 7일 마감 업무').field], ['2026-12-07', '2026-12-07', 'due'])
  assert.deepEqual([w('10월 8일부터 9일까지 미완료 업무').start, w('10월 8일부터 9일까지 미완료 업무').end], ['2026-10-08', '2026-10-09'])
  assert.deepEqual([w('2026-11-01~11-30 마감').start, w('2026-11-01~11-30 마감').end], ['2026-11-01', '2026-11-30'])
  assert.deepEqual([w('11월 마감 업무').start, w('11월 마감 업무').end], ['2026-11-01', '2026-11-30'])
  assert.deepEqual([w('12월 7일까지 마감인 업무').start, w('12월 7일까지 마감인 업무').end], [null, '2026-12-07'])
  assert.equal(w('10월과 11월 완료 건수'), null)
  assert.equal(w('12월 7일 회의 전에 이번 주 업무'), null)
  assert.equal(w('2월 30일 마감'), null)
  // 원문에 날짜가 있는데 계획에서 기간이 빠지면 고친다. 연도 없는 날짜는 월·일만 대조한다.
  const dropped = compareRequirements(requirementSpec('12월 7일 마감 업무', T), { status: 'all', period: null })
  assert.deepEqual(dropped.repaired.period, { start: '2026-12-07', end: '2026-12-07', field: 'due' })
  assert.equal(compareRequirements(requirementSpec('12월 7일 마감 업무', T), { status: 'all', period: { start: '2027-12-07', end: '2027-12-07', field: 'due' } }).repaired, null)
})

test('‘…까지’ 요구는 그날 하루로 줄인 계획을 고친다', async () => {
  const { requirementSpec, compareRequirements } = await import('./assistant-requirements.mjs')
  const spec = requirementSpec('우리 팀 12월 7일까지 마감인 업무 보여줘', '2026-12-02')
  const fixed = compareRequirements(spec, { status: 'all', period: { start: '2026-12-07', end: '2026-12-07', field: 'due' } })
  assert.deepEqual(fixed.repaired.period, { end: '2026-12-07', field: 'due' })
  assert.equal(compareRequirements(spec, { status: 'all', period: { end: '2026-12-07', field: 'due' } }).repaired, null)
})

test('판독 실패 표시: 시간·상태 표현을 요구로 읽지 못하면 unread로 남긴다', async () => {
  const { requirementSpec } = await import('./assistant-requirements.mjs')
  const T = '2026-12-02'
  assert.deepEqual(requirementSpec('우리 팀 내일 마감 업무 알려줘', T).unread.map(c => c.kind), ['period', 'status'])
  assert.deepEqual(requirementSpec('우리 팀 밀린 일 보여줘', T).unread.map(c => c.kind), ['status'])
  for (const q of ['우리 팀 대기 업무 알려줘', '우리 팀 업무 몇 건이야?', '그중 대기는?', '우리 팀 12월 7일 마감 미완료 업무']) assert.deepEqual(requirementSpec(q, T).unread, [], q)
})

test('판독 실패 표시: 단서를 하나씩 근거 구절과 대조한다(혼합 문장)', async () => {
  const { requirementSpec } = await import('./assistant-requirements.mjs')
  const T = '2026-12-02'
  const unread = q => requirementSpec(q, T).unread.map(c => `${c.kind}:${c.phrase}`)
  // 기간 하나(12월 7일)를 읽어도 다른 시간 단서(내일)와 상태 단서(시작)는 따로 검사한다.
  assert.deepEqual(unread('12월 7일 마감이나 내일 시작하는 업무'), ['period:내일', 'status:시작'])
  // 상태 하나(대기)를 읽어도 ‘밀린’은 근거 밖이다.
  assert.deepEqual(unread('우리 팀 대기 업무 중 밀린 거'), ['status:밀린'])
  // ‘마감’: 기간을 읽었으면 날짜 기준으로 소비, 못 읽었으면 상태 단서, ‘마감 지난’은 기한 초과 근거로 덮인다.
  assert.deepEqual(unread('우리 팀 이번 주 마감 업무 알려줘'), [])
  assert.deepEqual(unread('우리 팀 내일 마감 업무 알려줘'), ['period:내일', 'status:마감'])
  assert.deepEqual(unread('우리 팀 마감 지난 업무'), [])
  assert.deepEqual(unread('이미 시작했지만 아직 끝나지 않은 우리 팀 업무'), [])
})
