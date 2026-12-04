// LLM 전용 기본 조회(v2) 서버 쪽 결정적 처리: 업체 찾기, 기간 토큰 → 날짜, 요청 → Query Plan, 직전 조건 변환. LLM 호출 없음.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EXAMPLES, actionRequest, LlmRequestError, PERIODS, parsePeriodText, planSchemaFor, companiesInQuestion, conditionsFromContext, meetingPlanFromRequest, periodOf, planDoubts, planMessages, workPlanFromRequest } from './assistant-llm-path.mjs'
import { validateQueryPlan } from './assistant-query-plan.mjs'

const today = '2026-12-03' // 목요일
const companies = ['KT', 'SK텔레콤', '포스코', '포스코DX', 'LG CNS', '네이버']
const base = { action: 'work', scope: 'my_team', person: '', status_text: '', status: 'all', overdue: false, period_text: '', period: 'none', days: 0, date_field: 'overlap', output: 'list', include_companies: [], exclude_companies: [], keyword: '', approval: 'any', clarify: '' }
const plan = (request, question, context = null) => validateQueryPlan(workPlanFromRequest({ ...base, ...request }, { question, today, viewerName: '홍길동', companies, context }))

test('질문에 나온 등록 업체만 원문 순서로 찾고, 겹친 짧은 이름은 버린다', () => {
  assert.deepEqual(companiesInQuestion('SK텔레콤이랑 KT 빼고', companies), ['SK텔레콤', 'KT'])
  assert.deepEqual(companiesInQuestion('포스코DX 업무', companies), ['포스코DX'])
  assert.deepEqual(companiesInQuestion('lgcns 건', companies), ['LG CNS'])
  assert.deepEqual(companiesInQuestion('우리 팀 대기 업무', companies), [])
})

test('기간 토큰은 서버가 날짜로 바꾼다', () => {
  assert.deepEqual(periodOf({ period: 'this_week' }, { today }), { start: '2026-11-30', end: '2026-12-06', key: 'thisWeek' })
  assert.deepEqual(periodOf({ period: 'last_month' }, { today }), { start: '2026-11-01', end: '2026-11-30', key: 'lastMonth' })
  assert.deepEqual(periodOf({ period: 'tomorrow' }, { today }), { start: '2026-12-04', end: '2026-12-04', key: 'tomorrow' })
  assert.deepEqual(periodOf({ period: 'next_days', days: 7 }, { today }), { start: '2026-12-03', end: '2026-12-10' })
  assert.equal(periodOf({ period: 'none' }, { today }), null)
  assert.throws(() => periodOf({ period: 'next_days', days: 0 }, { today }), LlmRequestError)
  assert.throws(() => periodOf({ period: 'previous' }, { today, context: null }), LlmRequestError)
  assert.deepEqual(periodOf({ period: 'previous' }, { today, context: { period: '2026-12-03~2026-12-17' } }), { start: '2026-12-03', end: '2026-12-17' })
  assert.deepEqual(periodOf({ period: 'previous' }, { today, context: { period: 'nextWeek' } }), { start: '2026-12-07', end: '2026-12-13', key: 'nextWeek' })
})

test('짧게 옮겨 적은 날짜는 질문에 있는 요일, 시제와 범위 표지로 해석한다', () => {
  const friday = '2026-12-04'
  for (const [question, period_text, period, expected] of [
    ['수요일에 마감이었던 일', '수요일', 'tomorrow', { start: '2026-12-02', end: '2026-12-02' }],
    ['토요일에 마감이었던 일', '토요일', 'this_week', { start: '2026-11-28', end: '2026-11-28' }],
    ['금요일에 끝낸 일', '금요일', 'this_week', { start: '2026-11-27', end: '2026-11-27' }],
    ['토요일에 마감인 일', '토요일', 'this_week', { start: '2026-12-05', end: '2026-12-05' }],
    ['월요일에 마감인 일', '월요일', 'this_week', { start: '2026-12-07', end: '2026-12-07' }],
    ['월요일 업무', '월요일', 'none', { start: '2026-11-30', end: '2026-11-30' }],
    ['11월 20일 이후 마감인 일', '11월 20일', 'none', { start: '2026-11-20' }],
    ['13일 이전 마감인 일', '13일', 'none', { end: '2026-12-13' }],
    ['13일까지', '13일까지', 'none', { end: '2026-12-13' }],
    ['13일부터', '13일부터', 'none', { start: '2026-12-13' }],
    ['어제까지 마감인 일', '어제', 'none', { end: '2026-12-03' }],
    ['오늘 일일회의하고 어제 일일회의', '어제', 'none', { start: '2026-12-03', end: '2026-12-03' }],
    ['다음 주부터 마감하는 일', '다음 주', 'none', { start: '2026-12-07' }],
    ['13일부터 15일까지 마감인 일', '13일부터', 'none', { start: '2026-12-13', end: '2026-12-15' }],
    ['12일이 마감인 일', '12일', 'none', { start: '2026-12-12', end: '2026-12-12' }],
    ['13일', '13일', 'none', { start: '2026-12-13', end: '2026-12-13' }],
    ['월요일 이후에 마감해야 할 업무, 13일까지', '월요일 이후', 'next_days', { start: '2026-12-07', end: '2026-12-13' }],
    ['월요일 이후 13일까지', '월요일 이후 13일까지', 'none', { start: '2026-12-07', end: '2026-12-13' }],
    ['다음 주 초 업무 중 월화수만', '다음 주 초', 'next_week', { start: '2026-12-07', end: '2026-12-09' }],
    ['다음 주 월~수에 마감인 일', '다음 주', 'next_week', { start: '2026-12-07', end: '2026-12-09' }],
    ['1월로 넘어가는 대기 업무', '1월', 'this_month', { start: '2027-01-01', end: '2027-01-31' }],
    ['1월에 끝낸 업무', '1월', 'this_month', { start: '2026-01-01', end: '2026-01-31' }],
    ['2026년 1월 업무', '1월', 'this_month', { start: '2026-01-01', end: '2026-01-31' }],
  ]) {
    assert.deepEqual(periodOf({ period_text, period, days: 13 }, { today: friday, question }), expected, question)
  }
  assert.equal(periodOf({ period_text: '3일', period: 'none' }, { today: friday, question: '13일 업무' }), null)
  assert.equal(periodOf({ period_text: '1월', period: 'none' }, { today: friday, question: '11월 업무' }), null)
})

test('정확히 적용한 열린 기간과 요일 범위를 기간 불일치로 경고하지 않는다', () => {
  for (const [question, phrase] of [
    ['11월 20일 이후 마감인 일', '11월 20일'],
    ['다음 주 초에 마감인 업무, 월화수만', '다음 주 초'],
  ]) {
    const work = plan({ period_text: phrase, date_field: 'due' }, question)
    assert.ok(!planDoubts(question, work, { today, companies }).some(doubt => doubt.includes('다른 기간')), question)
  }
})

test('요청 → 업무 Query Plan: 범위·상태·건수·기간·업체', () => {
  const p = plan({ status: 'waiting', output: 'count' }, '우리 팀 대기 업무 몇 건이야?')
  assert.equal(p.scope, 'team'); assert.equal(p.filters.team, '우리팀'); assert.equal(p.filters.status, 'waiting'); assert.equal(p.intent, 'count')
  const self = plan({ scope: 'self', period: 'next_days', days: 7, date_field: 'due' }, '앞으로 7일 이내 마감인 내 업무')
  assert.equal(self.filters.person, '홍길동'); assert.equal(self.filters.period.field, 'due'); assert.equal(self.filters.period.end, '2026-12-10')
  const ex = plan({ status: 'progress', exclude_companies: ['SK텔레콤', 'KT'] }, 'SK텔레콤이랑 KT 빼고 우리 팀 진행 업무')
  assert.deepEqual(ex.filters.excludeCompanies, ['SK텔레콤', 'KT'])
  assert.equal(plan({ scope: 'company' }, '회사 전체 업무').scope, 'company')
})

test('기한 초과면 상태 전체·완료를 미완료로 바꾼다', () => {
  assert.equal(plan({ overdue: true, status: 'all' }, '밀린 업무').filters.status, 'open')
  assert.equal(plan({ overdue: true, status: 'waiting' }, '밀린 대기 업무').filters.status, 'waiting')
})

test('질문·직전 조건에 없는 업체 이름과 질문에 없는 검색어는 실행하지 않고 확인 질문으로 돌린다', () => {
  assert.throws(() => plan({ include_companies: ['카카오'] }, 'KT 업무'), LlmRequestError)
  assert.throws(() => plan({ keyword: 'dashboards' }, '대시보드 관련 업무'), LlmRequestError)
  assert.equal(plan({ keyword: '대시보드' }, '우리 팀 업무 중에 대시보드 관련된 거').filters.keyword, '대시보드')
  // 직전 조건의 업체는 후속 질문에 이름이 없어도 쓸 수 있다
  assert.deepEqual(plan({ include_companies: ['KT'], status: 'waiting' }, '그중 대기는?', { companies: ['KT'] }).filters.companies, ['KT'])
})

test('검색어가 업체 이름이면 업체 조건으로만 처리하고 검색어로 중복하지 않는다', () => {
  const p = plan({ include_companies: ['KT'], keyword: 'KT' }, 'KT 업무')
  assert.equal(p.filters.keyword, null); assert.deepEqual(p.filters.companies, ['KT'])
})

test('회의록 건수: 결재 대기·초안은 결재 영역, 기간은 회의일', () => {
  const p = validateQueryPlan(meetingPlanFromRequest({ ...base, action: 'meeting_count', approval: 'PENDING' }, { today }))
  assert.equal(p.domain, 'approval'); assert.equal(p.filters.approvalStatus, 'pending')
  const m = validateQueryPlan(meetingPlanFromRequest({ ...base, action: 'meeting_count', period: 'last_week' }, { today }))
  assert.equal(m.domain, 'meeting'); assert.deepEqual([m.filters.period.start, m.filters.period.end], ['2026-11-23', '2026-11-29'])
})

test('직전 조건(context) → LLM에 보여 줄 조건', () => {
  assert.deepEqual(conditionsFromContext({ team: '우리팀', status: 'open', companies: ['KT'], period: null, overdue: false }, '홍길동'),
    { ...base, scope: 'my_team', status: 'open', include_companies: ['KT'] })
  assert.equal(conditionsFromContext({ team: '회사 전체', status: 'done' }, '홍길동').scope, 'company')
  assert.equal(conditionsFromContext({ name: '홍길동', status: 'done' }, '홍길동').scope, 'self')
  assert.equal(conditionsFromContext({ team: '우리팀', status: 'open', period: '2026-12-03~2026-12-10' }, '홍길동').period, 'previous')
  assert.equal(conditionsFromContext(null, '홍길동'), null)
})

test('예시는 스키마 값만 쓰고, 프롬프트는 질문에 나온 업체만 알려 준다', () => {
  for (const item of EXAMPLES) for (const request of item.answer.requests) assert.ok(PERIODS.includes(request.period))
  const last = planMessages('KT 빼고 진행 업무', { companies, context: null }).at(-1).content
  assert.match(last, /질문에 나온 업체: KT\n/u)
  assert.doesNotMatch(last, /네이버/u)
})

test('완료 업무의 기간은 완료일 기준으로 센다(독립 검산과 같은 규칙)', () => {
  assert.equal(plan({ status: 'done', period: 'last_week' }, '지난주 완료 업무').filters.period.field, 'completed')
  assert.equal(plan({ status: 'open', period: 'last_week' }, '지난주 미완료 업무').filters.period.field, 'due')
  assert.equal(plan({ status: 'done', period: 'last_week', date_field: 'due' }, '지난주 마감 완료 업무').filters.period.field, 'due')
})

test('미완료 업무의 기간은 상태 말이 아니라 기간에 붙은 말로 정한다(마감·까지 → 마감일, 잡힌·일정 → 걸친 일정, 없으면 마감일)', () => {
  const field = (q, r = {}) => plan({ status: 'open', period: 'this_week', ...r }, q).filters.period.field
  assert.equal(field('이번 주 안 끝난 업무'), 'due')
  assert.equal(field('이번 주 남은 업무'), 'due')
  assert.equal(field('이번 주까지 아직 안 한 일'), 'due')
  assert.equal(field('이번 주 마감인 미완료 업무'), 'due')
  assert.equal(field('이번 주에 잡힌 안 끝난 업무'), 'overlap')
  assert.equal(field('이번 주 일정 중 남은 업무'), 'overlap')
  assert.equal(field('오늘 걸려 있는 내 일 중 미완료'), 'overlap')
  assert.equal(field('이번 주에 있는 미완료 업무', { date_field: 'due' }), 'overlap')
  assert.equal(field('이번 주 남은 업무 중 일정 조율 건', { keyword: '일정 조율' }), 'due')
})

test('이전 조건이 없으면 기간 선택지에 previous가 없다', () => {
  const periodEnum = schema => schema.properties.requests.items.properties.period.enum
  assert.ok(!periodEnum(planSchemaFor({ hasContext: false })).includes('previous'))
  assert.ok(periodEnum(planSchemaFor({ hasContext: true })).includes('previous'))
})

test('옮겨 적은 기간 표현은 기존 기간 해석기로 날짜가 된다', () => {
  assert.deepEqual(parsePeriodText('2주 안에', today), { start: '2026-12-03', end: '2026-12-17' })
  assert.deepEqual(parsePeriodText('7일 이내', today), { start: '2026-12-03', end: '2026-12-10' })
  assert.deepEqual(parsePeriodText('이번 주', today), { start: '2026-11-30', end: '2026-12-06', key: 'thisWeek' })
  assert.deepEqual(parsePeriodText('다음 주까지', today), { end: '2026-12-13' })
  assert.deepEqual(parsePeriodText('12월 10일', today), { start: '2026-12-10', end: '2026-12-10' })
  assert.equal(parsePeriodText('요즘', today), null)
  assert.equal(parsePeriodText('', today), null)
})

test('기간: 질문에 있는 period_text가 토큰보다 우선하고, 해석 못 하거나 질문에 없는 말이면 토큰을 쓴다', () => {
  // 모델이 ‘2주 안에’를 다음 주로 잘못 골라도 옮겨 적은 말로 바로잡힌다
  assert.deepEqual(periodOf({ period_text: '2주 안에', period: 'next_week' }, { today, question: '2주 안에 마감 돌아오는 팀 업무' }), { start: '2026-12-03', end: '2026-12-17' })
  assert.equal(periodOf({ period_text: '열흘 안에', period: 'next_days', days: 10 }, { today, question: '열흘 안에 끝내야 하는 업무' }).end, '2026-12-13')
  assert.equal(periodOf({ period_text: '2주 안에', period: 'none' }, { today, question: '우리 팀 업무' }), null)
  // 이전 기간 유지(previous)는 옮겨 적은 말보다 우선한다
  assert.deepEqual(periodOf({ period_text: '이번 주', period: 'previous' }, { today, question: '이번 주 그중 대기', context: { period: 'lastWeek' } }), { start: '2026-11-23', end: '2026-11-29', key: 'lastWeek' })
})

test('상태는 서버가 정한다: 옮겨 적은 상태 말을 서버 정의로 해석한다(상용 방식)', async () => {
  const { statusFromText, statusNotes } = await import('./assistant-llm-path.mjs')
  // LLM이 상태를 빠뜨려도 상태 말이 있으면 서버가 정한다
  assert.equal(plan({ status_text: '진행', status: 'all', exclude_companies: ['KT'] }, 'KT 말고 나머지 고객사 진행 건 보여줘').filters.status, 'progress')
  // 정의: 해야 하는 = 미완료, 마감인 = 상태 말 아님(LLM 값 유지)
  assert.equal(plan({ status_text: '해야 하는', status: 'all', period_text: '오늘까지', period: 'today', date_field: 'due' }, '오늘까지 해야 하는 일').filters.status, 'open')
  assert.equal(statusFromText({ status_text: '마감인' }, '이번 주 마감인 우리 팀 업무'), null)
  assert.equal(plan({ status_text: '마감인', status: 'all', period_text: '이번 주', period: 'this_week', date_field: 'due' }, '이번 주 마감인 우리 팀 업무').filters.status, 'all')
  // 제외: 완료된 거 말고 → 미완료
  assert.equal(statusFromText({ status_text: '완료된 거 말고' }, '완료된 거 말고 우리 팀 업무 몇 건'), 'open')
  // 기한 초과는 미완료
  assert.equal(plan({ status_text: '밀린', status: 'all', overdue: true }, '밀린 업무').filters.status, 'open')
  // 질문에 없는 말(지어낸 근거)은 쓰지 않는다
  assert.equal(plan({ status_text: '진행', status: 'all' }, '우리 팀 업무 보여줘').filters.status, 'all')
  // ‘하고 있는’은 진행(7B 측정에서 샌 표현). 서버가 모르는 말인데 LLM도 상태를 정하지 않았으면 경고
  assert.equal(plan({ scope: 'self', status_text: '하고 있는', status: 'all' }, '내가 지금 하고 있는 일 보여줘').filters.status, 'progress')
  assert.equal(statusNotes({ status_text: '처박아 둔', status: 'all' }, '처박아 둔 업무 보여줘').length, 1)
  assert.equal(statusNotes({ status_text: '처박아 둔', status: 'waiting' }, '처박아 둔 업무 보여줘').length, 0)
  // 질문에 상태 말이 없으면 LLM이 미완료를 붙여도 상태 전체(브라우저 시험에서 3B가 틀린 유형)
  assert.equal(plan({ status: 'open', period_text: '이번 주', period: 'this_week', date_field: 'due' }, '이번 주 마감인 우리팀 업무 뭐야?').filters.status, 'all')
})

test('답 대조: 결과에 없는 숫자·업무 이름, 센 대상을 밝히지 않은 답은 템플릿으로 바꾼다', async () => {
  const { answerProblems } = await import('./assistant-llm-path.mjs')
  const facts = { total: 3, counts: { done: 0, progress: 2, waiting: 1 }, items: [{ title: '견적서 검토', company: 'KT', due: '2026-12-05' }], period: null, status: 'open', overdue: false, scope: 'team', companies: [], excludeCompanies: [] }
  assert.deepEqual(answerProblems('우리 팀 미완료 업무는 3건이에요(진행 중 2, 대기 1). 가장 급한 건 ‘견적서 검토’(마감 12월 5일)예요.', facts), [])
  assert.ok(answerProblems('우리 팀 미완료 업무는 4건이에요.', facts).length > 0) // 틀린 숫자
  assert.ok(answerProblems('우리 팀 미완료 업무는 3건이에요. ‘계약 갱신’이 급해요.', facts).length > 0) // 없는 업무
  assert.ok(answerProblems('우리 팀 업무는 3건이에요.', facts).length > 0) // 상태를 밝히지 않음
  const all = { ...facts, status: 'all', scope: 'self', counts: { done: 16, progress: 14, waiting: 0 }, total: 30, items: [] }
  assert.ok(answerProblems('지금 하고 있는 일은 30건이에요.', all).length > 0) // 완료 포함인데 그렇게 말하지 않음(착각 유발)
  assert.deepEqual(answerProblems('완료된 것까지 포함한 내 업무는 30건이에요(진행 중 14, 완료 16).', all), [])
  assert.ok(answerProblems('진행 중인 내 업무 전체는 30건이에요.', all).length > 0) // 조회하지 않은 상태를 건수로 말함
})

test('후속 질문에서 이전 조건이 말없이 빠지면 경고한다', async () => {
  const { planDoubts, conditionsFromContext } = await import('./assistant-llm-path.mjs')
  const inherited = conditionsFromContext({ status: 'open', companies: ['KT'] }, '홍길동')
  const q = '그중 진행 중인 건?'
  assert.ok(planDoubts(q, plan({ status_text: '진행 중인', status: 'progress' }, q), { today, companies, inherited }).some(d => d.includes('KT')))
})

test('이전 조건이 있으면 요청은 하나만 낼 수 있다', () => {
  assert.equal(planSchemaFor({ hasContext: true }).properties.requests.maxItems, 1)
  assert.equal(planSchemaFor({ hasContext: false }).properties.requests.maxItems, 2)
})

test('노출 전 검증: 원문 근거와 어긋나거나 질문의 업체가 빠지면 의심한다', async () => {
  const { planDoubts } = await import('./assistant-llm-path.mjs')
  const check = (request, question) => planDoubts(question, plan(request, question), { today, companies })
  // 상태 말(진행)이 있는데 상태가 전체 → 의심
  assert.ok(check({ exclude_companies: ['KT'] }, 'KT 말고 나머지 고객사 진행 건 보여줘').length > 0)
  // 남은 = 미완료인데 전체 → 의심
  assert.ok(check({}, '우리 팀 남은 일 총 몇 건').length > 0)
  // 질문의 업체가 조건에 없음 → 의심
  assert.ok(check({ status: 'progress' }, 'SK텔레콤 진행 중 업무').some(text => text.includes('SK텔레콤')))
  // 기간 근거와 다른 기간 → 의심
  assert.ok(check({ period: 'next_week', date_field: 'due' }, '7일 이내 마감인 업무').length > 0)
  // 맞는 해석은 의심하지 않는다
  assert.deepEqual(check({ status: 'waiting', output: 'count' }, '우리 팀 대기 업무 몇 건이야?'), [])
  assert.deepEqual(check({ status: 'progress', exclude_companies: ['SK텔레콤', 'KT'] }, 'SK텔레콤이랑 KT 빼고 우리 팀 진행 중 업무'), [])
})

test('두 해석 비교는 실제로 실행될 조건만 본다', async () => {
  const { samePlan } = await import('./assistant-llm-path.mjs')
  const a = plan({ status: 'progress', exclude_companies: ['KT', 'SK텔레콤'] }, 'SK텔레콤이랑 KT 빼고 진행')
  const b = plan({ status: 'progress', exclude_companies: ['SK텔레콤', 'KT'], status_text: '진행' }, 'SK텔레콤이랑 KT 빼고 진행')
  assert.ok(samePlan(a, b))
  assert.ok(!samePlan(a, plan({ status: 'all', exclude_companies: ['KT', 'SK텔레콤'] }, 'SK텔레콤이랑 KT 빼고 진행')))
})

test('노출 전 검증 조정: 같은 종류 조건이 있으면 읽지 못한 말을 문제 삼지 않되, 제외 절 안의 상태 말은 계속 의심한다', async () => {
  const { planDoubts } = await import('./assistant-llm-path.mjs')
  const check = (request, question, siblings = []) => planDoubts(question, plan(request, question), { today, companies, siblings })
  assert.deepEqual(check({ overdue: true, output: 'count' }, '지금 밀려 있는 우리 팀 업무 몇 건?'), [])
  assert.deepEqual(check({ scope: 'self', overdue: true }, '내 업무 중 늦어진 거 있나'), [])
  assert.deepEqual(check({ scope: 'self', status: 'open', period: 'next_days', days: 10, period_text: '10일 이내', date_field: 'due' }, '10일 이내 끝내야 하는 내 업무'), [])
  // 제외 절 안의 ‘완료’를 완료로 뒤집어 읽은 경우는 여전히 막는다
  assert.ok(check({ status: 'done', output: 'count' }, '완료된 거 말고 우리 팀 업무 몇 건').length > 0)
  // 상태 조건이 없는데 상태 말이 있으면 여전히 막는다
  assert.ok(check({}, '우리 팀 남은 일 총 몇 건').length > 0)
})

test('업무 정의: 해야 하는 일 = 미완료, 기간은 마감일 기준', async () => {
  const { planDoubts } = await import('./assistant-llm-path.mjs')
  const q = '오늘까지 해야 하는 내 일 뭐 있어?'
  const check = request => planDoubts(q, plan({ scope: 'self', period_text: '오늘까지', period: 'today', ...request }, q), { today, companies })
  // 상용 방식: 정의는 서버가 원문으로 적용한다. LLM이 전체·기간 중으로 읽어도 미완료·마감일 기준이 된다.
  const fixed = plan({ scope: 'self', status: 'all', period_text: '오늘', period: 'today', date_field: 'overlap' }, q).filters
  assert.equal(fixed.status, 'open')
  assert.deepEqual(fixed.period, { start: null, end: '2026-12-03', field: 'due' })
  assert.deepEqual(check({ status: 'all', date_field: 'due' }), [])
  assert.deepEqual(check({ status: 'open', date_field: 'due' }), [])
  assert.deepEqual(plan({ scope: 'self', status: 'open', period_text: '오늘까지', period: 'today', date_field: 'due' }, q).filters.period, { start: null, end: '2026-12-03', field: 'due' })
})

test('근거 없는 조건과 읽지 못한 시간 표현(새는 답 2건 뒤 보강)', async () => {
  const { planDoubts, parsePeriodText, conditionsFromContext } = await import('./assistant-llm-path.mjs')
  const check = (request, question, extra = {}) => planDoubts(question, plan(request, question), { today, companies, ...extra })
  // 상태 말이 없는데 미완료를 붙인 경우(이전에 새던 답)
  const q1 = '앞으로 7일 이내 마감인 내 업무'
  const p1 = { scope: 'self', period_text: '앞으로 7일 이내', period: 'next_days', days: 7, date_field: 'due' }
  assert.equal(plan({ ...p1, status: 'open' }, q1).filters.status, 'all') // 상태 말이 없으면 서버가 전체로 정한다
  assert.deepEqual(check(p1, q1), [])
  // ‘내일’의 ‘내’를 내 업무로 읽고, 기간을 오늘~내일로 넓힌 경우(이전에 새던 답)
  const q2 = '내일 해야 할 일 있어?'
  assert.deepEqual(parsePeriodText('내일', today), { start: '2026-12-04', end: '2026-12-04' })
  assert.ok(check({ scope: 'self', status: 'open', period_text: '', period: 'next_days', days: 1, date_field: 'due' }, q2).length > 0)
  assert.deepEqual(check({ status: 'open', period_text: '내일', period: 'tomorrow', date_field: 'due' }, q2), [])
  // 기한 초과 말은 미완료 + 기한 초과만 뒷받침한다(밀린 → 대기로 좁힌 답이 샜다)
  assert.ok(check({ status: 'waiting', overdue: true, output: 'count' }, '지금 밀려 있는 우리 팀 업무 몇 건?').length > 0)
  assert.deepEqual(check({ status: 'open', overdue: true, output: 'count' }, '지금 밀려 있는 우리 팀 업무 몇 건?'), [])
  // 회사 전체 근거
  assert.ok(check({ scope: 'company', status: 'waiting', status_text: '대기' }, '대기 업무 몇 건').length > 0)
  // 후속 질문: 이어받은 상태·범위는 근거 없는 조건이 아니다
  const inherited = conditionsFromContext({ status: 'open', name: '평가팀원1' }, '평가팀원1')
  assert.deepEqual(check({ scope: 'self', status: 'open', exclude_companies: ['KT'] }, 'KT는 빼줘', { inherited }), [])
})

test('복합 질문: 기간 근거가 다른 요청(회의록)의 기간이면 업무 쪽 기간 누락으로 보지 않는다', async () => {
  const { planDoubts, meetingPlanFromRequest } = await import('./assistant-llm-path.mjs')
  const q = '우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘'
  const meeting = validateQueryPlan(meetingPlanFromRequest({ ...base, action: 'meeting_count', period_text: '지난주', period: 'last_week' }, { today, question: q }))
  assert.deepEqual(planDoubts(q, plan({ status: 'open', output: 'count' }, q), { today, companies, siblings: [meeting] }), [])
  assert.ok(planDoubts(q, plan({ status: 'open', output: 'count' }, q), { today, companies }).length > 0)
})

test('직원 칸: 질문에 나온 등록 직원의 업무를 조회하고, 업체 칸에 잘못 넣어도 직원으로 옮긴다', async () => {
  const { workPlanFromRequest, planDoubts } = await import('./assistant-llm-path.mjs')
  const people = ['박서연', '홍길동']
  const q = '우리 팀에서 박서연 씨가 아직 끝내지 못한 업무는 몇 건이야?'
  const make = request => validateQueryPlan(workPlanFromRequest({ ...base, ...request }, { question: q, today, viewerName: '홍길동', companies, people }))
  const p = make({ person: '박서연', status_text: '끝내지 못한', status: 'open', output: 'count' })
  assert.equal(p.filters.person, '박서연')
  assert.equal(p.filters.team, '우리팀')
  // 3B가 직원 이름을 업체 칸에 넣은 경우(브라우저 시험에서 되묻던 질문)
  assert.equal(make({ include_companies: ['박서연'], status: 'open', output: 'count' }).filters.person, '박서연')
  // 질문에 없는 직원은 받지 않는다
  assert.throws(() => make({ person: '김철수' }), /직원이 아닙니다/u)
  // 근거 검사: 다른 직원은 ‘내’ 근거를 따지지 않고, 질문의 직원이 빠지면 경고
  assert.deepEqual(planDoubts(q, p, { today, companies, people }), [])
  assert.ok(planDoubts(q, make({ status: 'open', output: 'count' }), { today, companies, people }).some(d => d.includes('박서연')))
})

test('후속 질문 판단: 이전 조건은 후속 질문일 때만 잇는다', async () => {
  const { followsUp } = await import('./assistant-llm-path.mjs')
  for (const q of ['그중 진행 중인 건?', 'KT는 빼줘', '그중 이번 주 마감만', '대한항공은?', '카카오는?', '그럼 그중 대기만 보여줘', '완료된 것만']) assert.equal(followsUp(q), true, q)
  for (const q of ['우리 팀에서 박서연 씨가 아직 끝내지 못한 업무는 몇 건이야?', '이번 주 마감인 우리팀 업무 뭐야?', '내가 맡은 일 중 아직 마무리하지 못한 건 몇 개야?']) assert.equal(followsUp(q), false, q)
})

test('‘마감인 업무’는 상태 말이 아니다: LLM이 미완료를 붙이거나 ‘마감인’을 상태 말로 옮겨도 상태 전체(브라우저 시험)', () => {
  const q = '이번 주 마감인 우리팀 업무 뭐야?'
  for (const status_text of ['', '마감인']) assert.equal(plan({ status_text, status: 'open', period_text: '이번 주', period: 'this_week', date_field: 'due' }, q).filters.status, 'all')
})

// run-1(2026-12-03) 뒤 수정
import { answerProblems as problemsOf, forecastRequest, josa, legacyOnlyRequest, samePerson } from './assistant-llm-path.mjs'
test('직원 이름에 조사가 붙어도 같은 사람으로 본다', () => {
  assert.ok(samePerson('서유나가', '서유나'))
  assert.ok(samePerson('배수아 님', '배수아'))
  assert.ok(!samePerson('서유나팀장실', '서유나'))
  const people = ['서유나', '한지민']
  const p = validateQueryPlan(workPlanFromRequest({ ...base, include_companies: ['서유나가'], status_text: '끝난', status: 'done' }, { question: '서유나가 맡은 일 중 끝난 거', today, viewerName: '한지민', companies, people }))
  assert.equal(p.filters.person, '서유나')
  assert.equal(p.filters.status, 'done')
})
test('상태 단어를 검색어로 옮기면 검색어를 버리고 상태로 쓴다', () => {
  const p = plan({ keyword: '대기업무', output: 'count' }, '우리팀 대기업무 몇개?')
  assert.equal(p.filters.keyword, null)
  assert.equal(p.filters.status, 'waiting')
})
test('아직 안 한 · 못 끝낸은 미완료', () => {
  assert.equal(plan({ period_text: '오늘', period: 'today', date_field: 'due' }, '오늘 마감인데 아직 안 한 거').filters.status, 'open')
  assert.equal(plan({}, '아직 못 끝낸 업무').filters.status, 'open')
})
test('0건 답과 결과를 모두 제목으로 말한 답은 건수 누락이 아니다', () => {
  const facts = { total: 0, status: 'all', items: [] }
  assert.ok(!problemsOf('대기 업무는 0건이에요. 전체(완료 포함) 기준이에요.', facts).includes('전체 건수를 말하지 않음'))
  const one = { total: 1, status: 'all', items: [{ title: '[평가] 대한항공 후속 일정 정리' }] }
  assert.ok(!problemsOf('전체 업무는 ‘대한항공 후속 일정 정리’가 있어요.', one).includes('전체 건수를 말하지 않음'))
})
test('기존 경로로 넘기는 요청과 넘기지 않는 요청', () => {
  for (const q of ['부서별 인원 알려줘', '우리 팀 주간 업무보고 보여줘', '내가 결재할 문서 뭐 있어?', '팀원별 업무 개수 알려줘']) assert.ok(legacyOnlyRequest(q), q)
  for (const q of ['내일까지 보고서 작성 업무 하나 추가해줘', '우리 팀 업무 중 보고서 관련된 거', '대기업무 몇개', '이번 주 회의록 건수랑 우리 팀 대기 업무 건수', '이해관계자 협의 진행 중인 거']) assert.ok(!legacyOnlyRequest(q), q)
  // 회의록·결재가 대상이고 업무 말이 없으면 기존 회의·결재 경로(2026-12-04 persona-1)
  for (const q of ['결재 대기 중인 회의록 있어?', '결재대기 문서 머있지', '내가 결재해야 되는 문서 쌓인 거 있나', '셀트리온 쪽 회의한 거 기록 있나요',
    '2026년 11월 23일 우리 팀 주간회의 회의록 보여줘.', '우리 팀의 지난주 회의록 중 작성 중 상태인 회의록은 몇 건이야?', '회의록 초안 상태인 거']) assert.ok(legacyOnlyRequest(q), q)
})
test('예측 질문과 조사', () => {
  assert.ok(forecastRequest.test('KT 프로젝트 언제 끝날 것 같아?'))
  assert.ok(!forecastRequest.test('KT 업무 언제 마감이야?'))
  assert.equal(josa('주간', '을/를'), '을')
  assert.equal(josa('대기', '을/를'), '를')
  assert.equal(josa('KT', '을/를'), '을')
})

test('‘내·제가’는 본인 업무로 고정하고, 팀 전체·다른 직원을 말하면 고정하지 않는다(2026-12-04 persona-1)', async () => {
  const { selfAsked } = await import('./assistant-llm-path.mjs')
  for (const q of ['내 진행중 몇개', '오늘 제가 뭐부터 하면 좋을지 알려주실 수 있을까요?', '제가 지금 맡고 있는 업무가 어떤 게 있는지', '나의 대기 업무']) assert.ok(selfAsked(q), q)
  for (const q of ['우리 팀 진행 중 몇 개', '내일 마감 업무', '이번 주 내용 정리', '7일 이내 마감', '내가 보기엔 팀 전체 업무가 많은데 몇 건이야', '전사 업무 중 내 거 말고']) assert.ok(!selfAsked(q), q)
  const p = plan({ scope: 'my_team', status_text: '진행중', status: 'progress', output: 'count' }, '내 진행중 몇개')
  assert.equal(p.filters.person, '홍길동')
  assert.equal(p.filters.team, null)
  // 다른 직원을 물으면 그 직원
  const people = ['박서연', '홍길동']
  const other = validateQueryPlan(workPlanFromRequest({ ...base, person: '박서연' }, { question: '내가 궁금한 건 박서연 업무', today, viewerName: '홍길동', companies, people }))
  assert.equal(other.filters.person, '박서연')
})
test('요청이 여러 개면 다른 요청이 맡은 직원을 누락으로 경고하지 않는다(persona-1 P3-08)', async () => {
  const { planDoubts } = await import('./assistant-llm-path.mjs')
  const people = ['문태오', '배수아']
  const q = '문태오 배수아 각각 대기 상태인 거 알려줘'
  const make = person => validateQueryPlan(workPlanFromRequest({ ...base, person, status_text: '대기', status: 'waiting' }, { question: q, today, viewerName: '홍길동', companies, people }))
  const [a, b] = [make('문태오'), make('배수아')]
  assert.deepEqual(planDoubts(q, a, { today, companies, people, siblings: [b] }).filter(d => d.includes('담당자')), [])
  assert.ok(planDoubts(q, a, { today, companies, people }).some(d => d.includes('배수아')))
})

test('등록·수정·삭제·승인 요청은 서버가 지원 안 함으로 막고, 조회 조건 변경은 막지 않는다', () => {
  for (const q of ['네이버 제안서 작성 업무 하나 등록해줘', '이민준한테 삼성전자 견적 확인 업무 하나 추가해줘', '이 회의록 승인해 주세요', '그 업무 삭제해']) assert.ok(actionRequest.test(q), q)
  for (const q of ['KT 말고 다른 업체로 바꿔줘', '변경 이력 보여줘', '등록된 업무 몇 개야', '이번 주 추가된 업무 보여줘']) assert.ok(!actionRequest.test(q), q)
})
