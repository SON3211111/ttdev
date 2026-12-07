import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyIntent, expressionSlots, relativeDate, splitCompound, statusSlot, stripExpressions } from './assistant-slots.mjs'
import { extractConditions, workQuestion, workPeriod } from './assistant-work-query.mjs'
import { assistant } from './team-assistant.mjs'
import { seoulToday } from '../lib/validation.mjs'
import { lookupAware } from '../testing/db-double.mjs'

process.env.ASSISTANT_QUERY_LOG = 'false'

test('구어체 팀·진행 상태와 상대 연도를 조건으로 읽는다', () => {
  assert.equal(extractConditions('울팀 업무', { today: '2026-12-01' }).team, '우리팀')
  assert.equal(statusSlot('처리 중인 업무'), 'progress')
  assert.equal(extractConditions('내년 1월 마감 업무', { today: '2026-12-01' }).period, '2027-01')
  assert.equal(extractConditions('작년 12월 3일 마감 업무', { today: '2026-01-01' }).period, '2025-12-03')
})

test('완료와 미완료를 함께 요청할 때 모든 상태를 조회한다', () => {
  assert.equal(statusSlot('우리 팀 지금 업무 상황이 어때? 끝낸 일하고 아직 남은 일도 알려줘.'), 'all')
  assert.equal(statusSlot('끝낸 일뿐만 아니라 아직 안 끝난 일까지 같이 알려달라고.'), 'all')
  assert.equal(statusSlot('미완료 업무와 마친 작업을 함께 알려줘.'), 'all')
  assert.equal(statusSlot('완료 업무 말고 남은 일 보여줘.'), 'open')
  assert.equal(statusSlot('완료 업무는 지난달, 미완료 업무는 이번 달 보여줘.'), 'open')
})

test('복합 연결어와 비교·순위 표현을 조회 검색어와 분리한다', () => {
  assert.deepEqual(splitCompound('오늘 마감이랑 밀린 업무 같이'), ['오늘 마감', '밀린 업무 같이'])
  assert.deepEqual(splitCompound('LG화학이랑 SK하이닉스 업무 각각'), ['LG화학', 'SK하이닉스 업무 각각'])
  assert.equal(splitCompound('검토 결과 확인'), null)
  assert.equal(splitCompound('우리 팀에서 KT와 관련된 업무 중 아직 완료되지 않은 것들을 보여줘.'), null)
  assert.deepEqual(expressionSlots('지난달 대비 이번달 완료 건수 비교'), {
    count: true, sort: false, compare: true, each: false, together: false,
  })
  assert.equal(stripExpressions('LG화학 업무 각각 몇 건').trim(), 'LG화학 업무')
  assert.equal(classifyIntent('완료 업무 많은 순으로 팀 순위', { work: true })[0].name, 'aggregate')
  assert.equal(classifyIntent('주간회의에서 가장 많은 안건', { aggregate: true, meeting: true })[0].name, 'meeting')
})

test('상태 부정과 업체 제외를 분리하고 상대 날짜를 마감 조건으로 해석한다', () => {
  const ask = question => workQuestion(question, null, null, '2026-11-26')
  const open = ask('완료된 거 말고 이번 주 업무')
  assert.equal(open.status, 'open')
  assert.equal(open.keyword, null)
  assert.equal(open.exclude, null)
  assert.equal(ask('삼성전자 빼고 이번 주 업무').exclude, '삼성전자')
  assert.deepEqual(relativeDate('모레', '2026-12-30'), ['2027-01-01', '모레'])
  const upcoming = ask('모레 마감 업무')
  assert.equal(upcoming.period, '2026-11-28')
  assert.equal(upcoming.dateField, 'due')
  assert.equal(upcoming.keyword, null)
})

test('착수 전은 대기 상태로 적용하고 업무 검색어에서 제외한다', () => {
  const filters = workQuestion('이번 달 착수 전 업무 보여줘', null, null, '2026-11-27')
  assert.equal(filters?.status, 'waiting')
  assert.equal(filters?.keyword, null)
  assert.equal(filters?.dateField, 'overlap')
})

test('서술형 업무 상태 부정은 상태 조건으로만 적용한다', () => {
  for (const [phrase, status] of [
    ['아직 끝나지 않은', 'open'],
    ['완료하지 못한', 'open'],
    ['마치지 못한', 'open'],
    ['아직 시작하지 않은', 'waiting'],
    ['아직 착수하지 않은', 'waiting'],
  ]) {
    const filters = workQuestion(`이번 달 ${phrase} 업무 알려줘`, null, null, '2026-11-27')
    assert.equal(filters?.status, status, phrase)
    assert.equal(filters?.keyword, null, phrase)
    assert.equal(filters?.dateField, 'overlap', phrase)
  }
})

test('업무 상태와 일반 업무 명사의 조사는 검색 대상어에 섞이지 않는다', () => {
  assert.equal(splitCompound('이번 달 진행 상태와 관계없이 업무 보여줘'), null)
  for (const [question, status, keyword] of [
    ['이번 달 상태에 상관없이 삼성전자 업무 알려줘', 'all', '삼성전자'],
    ['이번 달 진행 상태와 관계없이 업무 보여줘', 'all', null],
    ['이번 달 상관없이 업무 보여줘', 'all', null],
    ['이번 달 대기 일만 보여줘', 'waiting', null],
    ['이번 달 대시보드 일만 보여줘', 'all', '대시보드'],
    ['마무리 못 한 일이 몇 건이야', 'open', null],
    ['이번 달 손도 못 댄 업무 알려줘', 'waiting', null],
  ]) {
    const filters = workQuestion(question, null, null, '2026-11-27', 'all')
    assert.equal(filters?.status, status, question)
    assert.equal(filters?.keyword, keyword, question)
  }
})

function ask(sqlQuery, question) {
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, query: lookupAware(async sql => ({ recordset: sqlQuery(sql, params) })) }
  } }
  return assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question }),
  }), { id: 3, teamId: 2, isAdmin: true }).then(response => response.json())
}

test('오늘 마감과 기한 초과를 별도 조회로 실행한다', async () => {
  const today = seoulToday()
  const queried = []
  const result = await ask((sql, params) => {
    queried.push({ sql, params })
    return []
  }, '오늘 마감이랑 밀린 업무 같이')
  assert.equal(result.kind, 'assignment')
  assert.equal(queried.length, 2)
  assert.equal(queried[0].params.from, today)
  assert.match(queried[0].sql, /v\.\[date\] BETWEEN @from AND @to/u)
  assert.equal(queried[1].params.from, undefined)
  assert.match(queried[1].sql, /v\.\[date\]<@today/u)
  assert.deepEqual(result.sources, [])
})

test.todo('명사 어미 과와 접속 조사 과를 구분해 복합 대상을 나눈다')
test.todo('슬래시 날짜의 구분자를 복합 질문의 접속어로 나누지 않는다')

test('두 기간의 완료 업무를 각각 SQL로 조회해 원문 건수 차이를 답한다', async () => {
  const today = seoulToday()
  const expectedRanges = [workPeriod('lastMonth', today), workPeriod('thisMonth', today)]
  const queried = []
  const result = await ask((sql, params) => {
    assert.match(sql, /v\.workStatus='DONE'/u)
    const dates = [params.from, params.to]
    queried.push(dates)
    const count = dates[0] === expectedRanges[0][0] ? 1 : 2
    return Array.from({ length: count }, (_, idx) => ({
      route: `work/${queried.length * 10 + idx}?team=2`, title: `확인 업무 ${idx}`, context: '개발팀', date: dates[0],
      excerpt: `담당자 검증 · 기간 ${dates[0]} ~ ${dates[0]} · 완료`,
    }))
  }, '지난달 대비 이번달 완료 건수 비교')
  assert.deepEqual(queried, expectedRanges)
  assert.match(result.answer, /지난 달 완료: 1건/u)
  assert.match(result.answer, /이번 달 완료: 2건/u)
  assert.match(result.answer, /차이: \+1건/u)
  assert.equal(result.sources.length, 3)
  assert.equal(result.workSummary.total, 3)
  assert.deepEqual(result.workSummary.byStatus, { done: 3, progress: 0, waiting: 0 })
})

test('팀별 업무 순위는 SQL 집계 값과 정렬을 사용한다', async () => {
  const result = await ask(sql => {
    assert.match(sql, /GROUP BY v\.context ORDER BY count DESC/u)
    return [{ label: '개발팀', count: 3 }, { label: '지원팀', count: 1 }]
  }, '팀별 미완료 업무 많은 순으로 보여줘')
  assert.equal(result.kind, 'stats')
  assert.match(result.answer, /총 4건/u)
  assert.match(result.answer, /가장 많은 팀은 개발팀\(3건\)/u)
  assert.ok(result.answer.indexOf('· 개발팀') < result.answer.indexOf('· 지원팀'))
})
