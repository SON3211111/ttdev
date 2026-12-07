import assert from 'node:assert/strict'
import test from 'node:test'
import { assistant } from './team-assistant.mjs'
import { validateQueryPlan } from './assistant-query-plan.mjs'
import { canonicalizeTeamMention, classifyWorkTurn, buildWorkFilters, filtersFromWorkPlan, normalizeWorkText, workPlanFromFilters } from './assistant-work-plan.mjs'

process.env.ASSISTANT_QUERY_LOG = 'false'
const today = '2026-11-26'
const teams = [[1, '기술영업1팀'], [2, '기술영업2팀'], [3, '기술영업팀(서울지사)'], [4, '솔루션개발1팀'], [5, '솔루션개발2팀'], [6, '경영지원팀'], [7, '기업부설연구소']]
  .map(([id, name]) => ({ id, name }))
const ceo = { id: 1, name: '정하늘', isAdmin: true, teamId: null }
const lead = { id: 3, name: '김지우 (기술영업 1팀)', isAdmin: false, teamId: 1 }

// 팀 목록만 아는 모의 DB. 업무 목록 SELECT의 바인딩과 SQL을 기록하고 빈 결과를 돌려준다.
function mockDb({ counts = [] } = {}) {
  const work = []
  const statements = []
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      statements.push(sql)
      if (/^SELECT name,id FROM teams/u.test(sql) || /^SELECT name FROM teams ORDER BY LEN/u.test(sql)) return { recordset: teams }
      if (/^SELECT name FROM teams WHERE REPLACE/u.test(sql)) return { recordset: teams.filter(team => team.name === params.key) }
      if (/memberCount/u.test(sql)) return { recordset: counts }
      if (sql.startsWith('SELECT v.route,v.title,v.context,v.[date],v.excerpt') && sql.includes('v.workId IS NOT NULL')) work.push({ sql, params: { ...params } })
      return { recordset: [] }
    } }
  } }
  return { db, work, statements }
}
const fixClock = t => t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-26T10:00:00+09:00') })
const ask = async (db, question, user = ceo, state = {}) => {
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question, ...state }) }), user)
  return { response, data: await response.json() }
}

test('인사말은 업무 요청과 분리하고 업무 요청이 없으면 그대로 둔다', () => {
  assert.equal(normalizeWorkText('안녕! 기술영업1팀 오늘 마감 업무 알려줘'), '기술영업1팀 오늘 마감 업무 알려줘')
  assert.equal(normalizeWorkText('좋은 아침입니다. 경영지원팀 이번 주 업무 좀 보여줘'), '경영지원팀 이번 주 업무 좀 보여줘')
  assert.equal(normalizeWorkText('안녕하세요'), '안녕하세요')
})

test('기간 표현의 한 글자 자모 오타를 바로잡고 다른 단어는 바꾸지 않는다', () => {
  assert.equal(normalizeWorkText('이번쭈 마감 업무'), '이번주 마감 업무')
  assert.equal(normalizeWorkText('지난쭈에 끝난 업무 몇 건이야'), '지난주에 끝난 업무 몇 건이야')
  assert.equal(normalizeWorkText('삼성전자 견적 업무'), '삼성전자 견적 업무')
})

test('한정어가 붙은 팀 이름을 여러 단어로 말해도 등록된 팀 이름으로 바꾼다', () => {
  assert.equal(canonicalizeTeamMention('서울지사 영업팀 미완료 업무', teams), '기술영업팀(서울지사) 미완료 업무')
  assert.equal(canonicalizeTeamMention('서울지사 기술영업팀 대기 중인 업무', teams), '기술영업팀(서울지사) 대기 중인 업무')
  assert.equal(canonicalizeTeamMention('영업팀 업무', teams), '영업팀 업무')
})

test('새 질문·후속·정정·팀 참조를 구분한다', () => {
  const previous = { name: null, team: '기술영업1팀', keyword: null, exclude: null, period: 'thisWeek', status: 'all', dateField: 'overlap' }
  assert.equal(classifyWorkTurn('삼성전자 업무 보여줘', previous), 'new')
  assert.equal(classifyWorkTurn('솔개2팀 이번주 기한초과업무는 몇건이야?', previous), 'new')
  for (const question of ['그중에 완료된 건?', '경영지원팀은?', '다음주는?', '기술영업1팀 것만']) assert.equal(classifyWorkTurn(question, previous), 'followup', question)
  assert.equal(classifyWorkTurn('아니 2팀 말한 거야', previous), 'correction')
  assert.equal(classifyWorkTurn('그 팀 이번주 업무는?', previous), 'reference')
  assert.equal(classifyWorkTurn('삼성전자 업무 보여줘', null), 'new')
})

test('새 질문은 이전 조건을 버리고, 정정·참조는 바꾼 조건만 덮어쓴다', () => {
  const previous = { name: null, team: '솔루션개발2팀', keyword: null, exclude: null, period: 'thisWeek', status: 'all', dateField: 'overlap' }
  const fresh = buildWorkFilters('삼성전자 업무 보여줘', { previous, today }).filters
  assert.equal(fresh.team, null)
  assert.equal(fresh.period, null)
  assert.equal(fresh.keyword, '삼성전자')
  const corrected = buildWorkFilters('아니 1팀 말한 거야', { previous, today }).filters
  assert.deepEqual(corrected, { ...previous, team: '솔루션개발1팀' })
  const referenced = buildWorkFilters('그 팀 다음 주 업무는?', { previous: { ...previous, period: null }, today }).filters
  assert.equal(referenced.team, '솔루션개발2팀')
  assert.equal(referenced.period, 'nextWeek')
  assert.equal(referenced.status, 'all')
})

test('부정된 완료 상태는 미완료 조건으로 해석한다', () => {
  assert.equal(buildWorkFilters('완료된 거 말고 경영지원팀 오늘 업무', { today }).filters.status, 'open')
})

test('업무 목록은 상태를 지정하지 않으면 완료까지 조회한다', () => {
  for (const question of ['이번 주 업무 알려줘', '이번 주 전체 업무 알려줘', '지난주 업무 전부 보여줘', '경영지원팀 업무 알려줘', '전체 업무 알려줘']) {
    assert.equal(buildWorkFilters(question, { today }).filters?.status, 'all', question)
  }
})

test('해야 할 일과 남은 업무는 미완료로 조회하고 명시적인 상태를 유지한다', () => {
  for (const [question, status] of [
    ['이번 주 해야 할 일 알려줘', 'open'],
    ['이번 주에 해야 될 업무를 보여줘', 'open'],
    ['지난주에 남은 업무 목록 보여줘', 'open'],
    ['이번 주 대기 중인 해야 할 일', 'waiting'],
    ['지난주 진행 중 업무 전부 보여줘', 'progress'],
    ['이번 주 완료 업무 알려줘', 'done'],
  ]) {
    assert.equal(buildWorkFilters(question, { today }).filters?.status, status, question)
  }
})

test('업무 filters와 Query Plan V1을 오가도 조건이 같고 검증기를 통과한다', () => {
  const filters = { name: null, team: '기술영업1팀', keyword: '삼성전자', exclude: '현대자동차', period: 'thisWeek', status: 'overdue', dateField: 'due' }
  const plan = workPlanFromFilters(filters, { question: '기술영업1팀 이번 주 마감 지연 몇 건', today })
  assert.deepEqual(validateQueryPlan(plan), plan)
  assert.equal(plan.domain, 'work')
  assert.equal(plan.intent, 'count')
  assert.equal(plan.scope, 'team')
  assert.deepEqual(plan.filters.period, { start: '2026-11-23', end: '2026-11-29', field: 'due', key: 'thisWeek' })
  assert.deepEqual(filtersFromWorkPlan(plan), { ...filters, periodBounds: ['2026-11-23', '2026-11-29'] })
  const company = workPlanFromFilters({ ...filters, team: '회사 전체', keyword: null, exclude: null, period: null }, { question: '회사 전체 지연 업무', today })
  assert.equal(company.scope, 'company')
  assert.equal(filtersFromWorkPlan(company).team, '회사 전체')
})

test('예정처럼 정책이 정해지지 않은 상태 표현은 기존 조회를 유지하되 미확정으로 표시한다', () => {
  const result = buildWorkFilters('솔루션개발 2팀 이번주 예정 업무', { today })
  assert.equal(result.filters.status, 'all')
  assert.deepEqual(result.pending, ['scheduled-status'])
})

test('실제 핸들러가 업무 Plan 생성기를 거쳐 기존 업무 실행기로 조회한다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  for (const [question, team, from, dateField] of [
    ['서울지사 영업팀 미완료 업무', 3, undefined, null],
    ['안녕! 기술영업1팀 오늘 마감 업무 알려줘', 1, today, 'due'],
    ['이번쭈 마감 업무', undefined, '2026-11-23', 'due'],
  ]) {
    work.length = 0
    const { response } = await ask(db, question)
    assert.match(response.headers.get('x-assistant-intent') ?? '', /work_plan/u, question)
    assert.equal(work.length, 1, question)
    assert.equal(work[0].params.resolvedTeam, team, question)
    assert.equal(work[0].params.from, from, question)
    assert.equal(work[0].params.kw0, undefined, question)
    if (dateField === 'due') assert.match(work[0].sql, /v\.\[date\] BETWEEN @from AND @to/u, question)
  }
})

test('업무 Plan 경로도 다른 팀 열람 권한을 확인하고 거부 시 조회하지 않는다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  const { data } = await ask(db, '솔루션개발2팀 이번주 업무 보여줘', lead)
  assert.match(data.answer, /열람 권한이 없는 팀/u)
  assert.equal(work.length, 0)
})

test('검증을 통과하지 못한 Plan은 기존 경로로 실행하지 않고 다시 묻는다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  const long = '가'.repeat(160)
  const { response, data } = await ask(db, `${long} ${long} 업무`)
  assert.match(response.headers.get('x-assistant-intent') ?? '', /work_plan/u)
  assert.match(data.answer, /조회 조건을 확인하지 못했습니다/u)
  assert.equal(data.kind, 'clarification')
  assert.equal(work.length, 0)
})

test('이전 확인 질문이 남아 있어도 독립된 업무 질문은 문자열을 이어 붙이지 않는다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  await ask(db, '경영지원팀 지난주 완료 업무', ceo, { clarification: { field: 'team', question: '이번 주 업무' } })
  assert.equal(work.length, 1)
  assert.equal(work[0].params.resolvedTeam, 6)
  assert.equal(work[0].params.from, '2026-11-16')
})

test('팀 인원 답변 뒤 "그 팀" 업무 질문은 그 팀으로 조회한다', async t => {
  fixClock(t)
  const { db, work } = mockDb({ counts: [{ id: 7, name: '기업부설연구소', memberCount: 4 }] })
  const first = await ask(db, '기업부설연구소 인원 몇 명?')
  assert.match(first.data.answer, /4명/u)
  assert.equal(first.data.context.team, '기업부설연구소')
  await ask(db, '그 팀 다음 주 업무는?', ceo, { context: first.data.context })
  assert.equal(work.at(-1).params.resolvedTeam, 7)
  assert.equal(work.at(-1).params.from, '2026-11-30')
})

test('기능 플래그를 끄면 기존 업무 경로로 돌아간다', { skip: process.env.NLU_ENGINE === 'trained' && '학습 엔진은 플래그와 무관하게 Query Plan으로 실행한다(legacy 전용 계약)' }, async t => {
  fixClock(t)
  process.env.ASSISTANT_WORK_PLAN_V1 = 'false'
  t.after(() => { delete process.env.ASSISTANT_WORK_PLAN_V1 })
  const { db, work } = mockDb()
  const { response } = await ask(db, '서울지사 영업팀 미완료 업무')
  assert.doesNotMatch(response.headers.get('x-assistant-intent') ?? '', /work_plan/u)
  assert.equal(work[0].params.resolvedTeam, 3)
})

test('Plan을 끈 업무 목록에서도 완료 제외 요청은 미완료로 조회한다', async t => {
  fixClock(t)
  process.env.ASSISTANT_WORK_PLAN_V1 = 'false'
  t.after(() => { delete process.env.ASSISTANT_WORK_PLAN_V1 })
  const { db, work } = mockDb()
  const { data } = await ask(db, '완료된 거 말고 이번 주 업무 알려줘')
  assert.equal(data.context?.status, 'open')
  assert.match(work[0].sql, /v\.workStatus<>'DONE'/u)
})

test('복수 상태는 집합으로 검증하고 기존 권한 조건을 유지해 SQL에 바인딩한다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  const { data } = await ask(db, '이번 달 대기 업무를 제외하고 알려줘', lead)
  assert.deepEqual(data.context.status, { include: ['done', 'progress'] })
  assert.equal(work[0].params.workStates, '["DONE","IN_PROGRESS"]')
  assert.equal(work[0].params.team, lead.teamId)
  assert.equal(work[0].params.allTeams, 0)
  assert.match(work[0].sql, /OPENJSON\(@workStates\)/u)
})

test('상태 집합의 잘못된 상태, 빈 집합, 알 수 없는 필드를 거부한다', () => {
  const base = { version: 1, domain: 'work', intent: 'list', scope: 'authorized' }
  for (const status of [{ include: ['overdue'] }, { include: [] }, { include: ['done'], exclude: ['done'] }, { exclude: ['waiting'], extra: true }]) {
    assert.throws(() => validateQueryPlan({ ...base, filters: { status } }), /filters\.status/u)
  }
  assert.deepEqual(validateQueryPlan({ ...base, filters: { status: { include: ['progress','done','progress'], exclude: ['progress'] } } }).filters.status,
    { include: ['done'] })
})

test('서울 월요일 자정의 지정 주간과 누적 기한 초과를 따로 바인딩한다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-29T15:00:00Z') })
  const { db, work } = mockDb()
  await ask(db, '이번 주 지연 업무 알려줘', lead)
  await ask(db, '누적 기한 초과 업무 알려줘', lead)
  assert.equal(work.length, 2)
  for (const item of work) {
    assert.equal(item.params.today, '2026-11-30')
    assert.equal(item.params.team, lead.teamId)
    assert.match(item.sql, /v\.workStatus<>'DONE' AND v\.\[date\]<@today/u)
  }
  assert.equal(work[0].params.from, '2026-11-30')
  assert.equal(work[0].params.to, '2026-12-06')
  assert.match(work[0].sql, /v\.\[date\] BETWEEN @from AND @to/u)
  assert.equal(work[1].params.from, undefined)
  assert.equal(work[1].params.kw0, undefined)
})

test('절대 기간은 상대 키와 무관하며 API가 정확한 SQL 경계를 바인딩한다', async t => {
  fixClock(t)
  const period = { start: '2026-11-24', end: '2026-11-26', field: 'due' }
  for (const bounds of [period, { ...period, key: 'thisWeek' }, { ...period, start: null }]) {
    const plan = validateQueryPlan({ version: 1, domain: 'work', intent: 'list', scope: 'authorized', filters: { period: bounds } })
    assert.deepEqual(filtersFromWorkPlan(plan).periodBounds, [bounds.start, bounds.end])
  }
  const { db, work } = mockDb()
  await ask(db, '11/24~11/26 마감 업무 알려줘', lead)
  assert.equal(work.length, 1)
  assert.equal(work[0].params.from, period.start)
  assert.equal(work[0].params.to, period.end)
  assert.equal(work[0].params.team, lead.teamId)
  assert.match(work[0].sql, /v\.\[date\] BETWEEN @from AND @to/u)
})

test('전체 집계와 정렬된 원문 페이지를 분리하고 건수 질문은 원문을 생략한다', async t => {
  fixClock(t)
  const rows = Array.from({ length: 12 }, (_, i) => ({
    route: `work/${i + 1}?team=1`, title: `업무 ${i + 1}`, context: '기술영업1팀', date: '2026-11-26',
    excerpt: `담당자 담당 · 기간 2026-11-26 ~ 2026-11-26 · ${i < 5 ? '완료' : '대기'}`,
  }))
  const db = { request: () => ({
    input() {},
    async query(sql) { return { recordset: sql.startsWith('SELECT v.route,v.title') ? rows : [] } },
  }) }
  const question = '이번 주 전체 업무 알려줘'
  const first = (await ask(db, question)).data
  assert.equal(first.workSummary.total, 12)
  assert.deepEqual(first.workSummary.byStatus, { done: 5, progress: 0, waiting: 7 })
  assert.equal(first.sources.length, 10)
  const second = (await ask(db, question, ceo, { workCursor: first.workSummary.nextCursor })).data
  assert.deepEqual([...first.sources, ...second.sources], rows)
  assert.equal(second.workSummary.nextCursor, null)
  assert.deepEqual(second.context, first.context)
  const count = (await ask(db, '이번 주 전체 업무 몇 건이야?')).data
  assert.equal(count.workSummary.total, 12)
  assert.deepEqual(count.sources, rows.slice(0, 10))
  assert.equal(count.workSummary.nextCursor, null)
  rows[0] = { ...rows[0], date: '2026-11-25', excerpt: rows[0].excerpt.replace('~ 2026-11-26', '~ 2026-11-25') }
  assert.equal((await ask(db, question, ceo, { workCursor: first.workSummary.nextCursor })).response.status, 409)
})

test('업무 명사와 기간·상태 문법을 분리하고 거부한 기간은 상속하지 않는다', () => {
  const previous = { name: null, team: '솔루션개발2팀', keyword: null, exclude: null, period: 'thisMonth', status: 'open', dateField: 'overlap' }
  const fresh = buildWorkFilters('이번 달에 아직 마무리 못 한 일이 몇 건이야?', { previous, today })
  assert.equal(fresh.filters.team, null)
  assert.equal(fresh.filters.status, 'open')
  assert.equal(buildWorkFilters('아니, 이번 달 말고 지난달 기준으로', { previous, today }).filters.period, 'lastMonth')
  assert.equal(buildWorkFilters('이번 달 대기 업무 빼고 나머지 보여줘', { today }).filters.keyword, null)
  assert.equal(buildWorkFilters('11월 20일부터 25일까지 업무 알려줘', { today }).filters.period, '2026-11-20~2026-11-25')
  assert.equal(buildWorkFilters('삼성전자 쪽 아직 안 끝난 일 있어?', { today }).filters.keyword, '삼성전자')
  assert.equal(buildWorkFilters('솔루션개발2팀 이번 달 미완료 업무 조회', { today }).filters.keyword, null)
})

test('쉼표가 있는 기간 정정은 복합 조회 대신 직전 팀과 상태를 유지한다', async t => {
  fixClock(t)
  const { db, work } = mockDb()
  const context = { name: null, team: '솔루션개발2팀', keyword: null, exclude: null, period: 'thisMonth', status: 'open', dateField: 'overlap' }
  const { data } = await ask(db, '아니, 이번 달 말고 지난달 기준으로', ceo, { context })
  assert.equal(data.context?.period, 'lastMonth')
  assert.equal(data.context?.status, 'open')
  assert.equal(work[0].params.from, '2026-10-01')
  assert.equal(work[0].params.resolvedTeam, 5)
})
