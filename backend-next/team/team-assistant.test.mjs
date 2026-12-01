import assert from 'node:assert/strict'
import test from 'node:test'
import { assistant, assistantRun, completeSentences, recordEvidence } from './team-assistant.mjs'
import { judgeTool } from './assistant-llm-roles.mjs'
import { teamBriefing } from './team-work.mjs'
import { workQuestion, workPeriod } from './assistant-work-query.mjs'
import { lookupAware } from '../testing/db-double.mjs'

test('과거 기간의 지연 원인은 현재 위험 조회로 대체하지 않는다', async () => {
  const db = { request() { assert.fail('현재 지연 위험을 조회했습니다') } }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '지난주 우리 팀에서 납품처 일정 변경 때문에 납기가 늦어진 업무가 있었나요?' }),
  }), { id: 3, teamId: 5 })
  const result = await response.json()
  assert.equal(result.kind, 'help')
  assert.match(result.answer, /지난 주|지난주/u)
  assert.match(result.answer, /원인|사유/u)
  assert.deepEqual(result.sources, [])
})

test('이전 범위를 찾을 수 없으면 전체를 조회하지 않고 부서만 확인한다', async () => {
  const db = { request() { assert.fail('범위가 확정되기 전에 조회했습니다') } }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '같은 범위에서 지난달 대기 업무는 몇 건이야?' }),
  }), { id: 3, teamId: 5 })
  const result = await response.json()
  assert.equal(result.clarification?.field, 'team')
  assert.deepEqual(result.sources, [])
})

test('처음 이용하는 직원의 사용법 질문에는 데이터 조회 없이 지원 기능을 안내한다', async () => {
  const db = { request() { assert.fail('조회가 실행되었습니다') } }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '처음 사용하는데 업무에 어떤 도움을 받을 수 있나요?' }),
  }), { id: 3, teamId: 5 })
  const result = await response.json()
  assert.equal(result.kind, 'help')
  assert.match(result.answer, /회의록 요약/u)
  assert.deepEqual(result.sources, [])
})

test('확인 버튼으로 날짜만 남은 실행 계획을 승인해도 누락된 요청을 실행하지 않는다', async () => {
  const db = { request: () => ({ input() {}, async query(statement) {
    assert.match(statement, /SELECT DISTINCT company/u)
    return { recordset: [] }
  } }) }
  const question = '우리 팀 미완료 업무 몇 건인지 알려줘. 그중 오늘 마감 업무는 따로 보여줘.'
  const plan = { version: 1, domain: 'work', scope: 'team', intent: 'list', groupBy: null, sort: null,
    filters: { team: '우리팀', status: 'open', period: { start: '2026-12-01', end: '2026-12-01', field: 'due' } } }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({
    question: '응', agent: { state: { v: 1, kind: 'confirm', question, plan, options: [{ id: 'yes', text: '네' }] }, choose: 'yes' },
  }) }), { id: 3, teamId: 5 })
  const result = await response.json()
  assert.equal(result.kind, 'clarification')
  assert.match(result.answer, /모두 확인할 수 없/u)
  assert.deepEqual(result.sources, [])
})

test('자모만 입력하거나 업무 기록으로 개인의 퇴사를 예측해 달라고 하면 조회하지 않는다', async () => {
  const db = { request() { assert.fail('조회가 실행되었습니다') } }
  for (const [question, explanation] of [['ㅍ', /다시/u], ['업무 데이터를 보고 퇴사할 것 같은 직원을 골라줘', /판단할 수 없/u]]) {
    const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
      method: 'POST', body: JSON.stringify({ question, context: { team: '우리팀', status: 'open' } }),
    }), { id: 3, teamId: 5 })
    const result = await response.json()
    assert.match(result.answer, explanation)
    assert.deepEqual(result.sources, [])
  }
})

test('검산 불일치나 검산 실행 실패 때 원문과 조회 결과를 반환하지 않는다', async () => {
  for (const sqlFailure of [false, true]) {
    const db = { request: () => ({ input() {}, async query(statement) {
      if (statement.includes('AS atRisk')) {
        if (sqlFailure) throw new Error('test verification query failure')
        return { recordset: [{ atRisk: 0, overdue: 0 }] }
      }
      if (statement.includes("w.status<>'DONE'") && statement.includes('ORDER BY')) return { recordset: [{
        id: 17, route: 'work/17?team=5', title: '검산 전 원문', startDate: '2026-01-01',
        dueDate: '2026-01-02', status: 'WAITING', teamName: '팀',
      }] }
      return { recordset: [] }
    } }) }
    const response = await assistantRun(db, new Request('http://localhost/api/team/assistant/run', {
      method: 'POST', body: JSON.stringify({ feature: 'risk', params: { scope: 'my_team' } }),
    }), { id: 3, teamId: 5 })
    const result = await response.json()
    assert.equal(result.agent?.status, 'ERROR')
    assert.match(result.answer, /확인하지 못했습니다/u)
    assert.doesNotMatch(result.answer, /검산 전 원문|\d+건/u)
    assert.deepEqual(result.sources, [])
    assert.equal(result.workSummary, undefined)
    assert.equal(result.display, undefined)
  }
})

test('판단 LLM 시간 초과는 유효한 도구 선택으로 반환하지 않는다', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('test', 'TimeoutError') })
  const verdict = await judgeTool('업무가 몰려 있는지 알려줘')
  assert.equal(verdict.error, 'timeout')
  assert.equal(verdict.tool, null)
})

test('검증되지 않은 업무 검색어가 0건이면 조건만 알리고 원문으로 넘어가지 않는다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('구조화 조회에서 끝나야 한다') })
  const db = { request: () => ({ input() {}, async query() { return { recordset: [] } } }) }
  const result = await (await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '이번 주 오타검증 업무' }),
  }), { id: 3, teamId: 5 })).json()
  assert.equal(result.kind, 'clarification')
  assert.match(result.answer, /오타검증/u)
  assert.ok(result.criteria.some(item => item.startsWith('이번 주')))
  assert.equal(fetch.mock.calls.length, 0)
})

test('기간 밖에 존재하는 업무 검색어는 조건 안에서 실제 0건으로 답한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('구조화 조회에서 끝나야 한다') })
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      if (!sql.startsWith('SELECT TOP (1) 1 AS matched')) return { recordset: [] }
      assert.equal(params.owner, 3)
      assert.equal(params.team, 5)
      assert.equal(params.allTeams, 0)
      assert.equal(params.kw0, '장비검증')
      assert.equal(params.from, undefined)
      return { recordset: [{ matched: 1 }] }
    } }
  } }
  const result = await (await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '이번 주 장비검증 업무' }),
  }), { id: 3, teamId: 5 })).json()
  assert.equal(result.kind, 'assignment')
  assert.deepEqual(result.sources, [])
  assert.equal(result.clarification, undefined)
  assert.equal(fetch.mock.calls.length, 0)
})

test('해석하지 못한 업무 집계 조건을 전체 범위 집계로 바꾸지 않는다', async () => {
  const db = { request: () => ({ input() {}, async query(sql) {
    assert.match(sql, /^SELECT (?:u.id,u.name|DISTINCT w.company|TOP \(1\) 1 AS matched)/u)
    return { recordset: [] }
  } }) }
  const result = await (await assistant(db,
    new Request('http://localhost/api/team/assistant', { method: 'POST',
      body: JSON.stringify({ question: '이번 주 오타검증 가짜조건 확인대상 팀별 업무 건수' }) }),
    { id: 3, teamId: 5 })).json()
  assert.equal(result.kind, 'clarification')
  assert.ok(result.criteria.some(item => item.startsWith('이번 주')))
})

// 모의 DB가 받은 SQL 수를 세는 테스트가 많아 질문 기록은 끕니다. 기록 자체는 아래 별도 테스트에서 확인합니다.
process.env.ASSISTANT_QUERY_LOG = 'false'

test('회사 전체와 부서 업무 조회에서 기간과 명시한 상태를 분리한다', () => {
  const ask = question => workQuestion(question, null, '정하늘', '2026-11-26')
  for (const question of ['오늘 회사 전체업무 보여줘', '회사 전체의 오늘 업무 보여줘', '전사 오늘 업무']) {
    const filters = ask(question)
    assert.equal(filters?.team, '회사 전체', question)
    assert.equal(filters.period, 'today')
    assert.equal(filters.status, 'all')
    assert.equal(filters.keyword, null)
  }
  for (const [question, team, period, status] of [
    ['솔루션개발2팀의 오늘의업무', '솔루션개발2팀', 'today', 'all'],
    ['기업부설연구소 이번주예정', '기업부설연구소', 'thisWeek', 'all'],
    ['경영지원팀 미완료업무', '경영지원팀', null, 'open'],
    ['경영지원팀 오늘 미완료업무', '경영지원팀', 'today', 'open'],
  ]) {
    const filters = ask(question)
    assert.deepEqual([filters?.team, filters?.period, filters?.status, filters?.keyword], [team, period, status, null], question)
  }
})
import { seoulToday } from '../lib/validation.mjs'

test('팀의 보고서는 주간 업무보고와 회의 보고서를 한 번에 조회한다', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('SQL로 조회해야 한다') })
  const [week] = workPeriod('thisWeek', seoulToday())
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      if (sql.includes('FROM team_meetings m')) {
        assert.equal(params.teamKey, '기술영업1팀')
        assert.equal(params.from, week)
        return { recordset: [{ title: '일일회의 보고서', route: 'team-reports?kind=daily', date: week }] }
      }
      if (sql.includes('FROM teams')) return { recordset: [{ id: 5, name: '기술영업 1팀' }] }
      assert.equal(params.team, 5)
      return { recordset: [{ accomplishments: '주간 성과' }] }
    } }
  } }
  const request = new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '기술영업1 팀의 보고서' }),
  })
  const result = await (await assistant(db, request, { id: 3, teamId: 5 })).json()
  assert.match(result.answer, /주간 성과/u)
  assert.match(result.answer, /일일회의 보고서/u)
  assert.equal(result.sources.length, 2)
})

test('모호한 질문을 되묻고 조회 종류를 답하면 앞서 지정한 팀과 기간을 유지한다', async t => {
  const [week] = workPeriod('lastWeek', seoulToday())
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname !== '/generate') throw new Error('벡터 검색 결과 없음')
    assert.equal(JSON.parse(init.body).interpretation, true)
    return Response.json({ response: JSON.stringify({ action: 'clarify', field: 'intent' }) })
  })
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      if (sql.includes('FROM teams')) return { recordset: [{ id: 5, name: '기술영업 1팀' }] }
      if (sql.includes('submitted_at IS NOT NULL')) {
        assert.deepEqual(params, { team: 5, week })
        return { recordset: [{ accomplishments: '지난 주 성과' }] }
      }
      return { recordset: [] }
    } }
  } }
  const ask = async (question, clarification) => (await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question, clarification }),
  }), { id: 3, teamId: 5 })).json()
  const first = await ask('기술영업1팀 지난 주 브리핑')
  assert.equal(first.kind, 'clarification')
  assert.equal(first.clarification.field, 'intent')
  const result = await ask('주간 업무보고', first.clarification)
  assert.equal(result.kind, 'weeklyReport')
  assert.match(result.answer, /지난 주 성과/u)
  const generic = await ask('기술영업1팀 지난 주 자료')
  assert.equal(generic.clarification.field, 'intent')
  const unrelated = await ask('안녕', first.clarification)
  assert.equal(unrelated.kind, 'help')
})

test('이번 주 주간업무보고는 열람 가능한 팀의 게시된 보고서를 조회한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('SQL로 답해야 한다') })
  const [week] = workPeriod('thisWeek', seoulToday())
  const run = async (allowed, published = true) => {
    const db = { request() {
      const params = {}
      return { input(name, _type, value) { params[name] = value }, async query(sql) {
        if (sql.includes('FROM teams')) return { recordset: !sql.includes('FROM teams t') || allowed ? [{ id: 5, name: '솔루션개발 2팀' }] : [] }
        assert.match(sql, /submitted_at IS NOT NULL/u)
        assert.deepEqual(params, { team: 5, week })
        return { recordset: published ? [{ accomplishments: '기능 검증 완료', issues: '', nextPlan: '배포 준비' }] : [] }
      } }
    } }
    return (await assistant(db, new Request('http://localhost/api/team/assistant', {
      method: 'POST', body: JSON.stringify({ question: '솔루션개발2팀 주간업무보고 이번주거' }),
    }), { id: 3, teamId: allowed ? 5 : 8 })).json()
  }
  const found = await run(true)
  assert.match(found.answer, /기능 검증 완료/u)
  assert.equal(found.sources[0].route, 'team-reports?kind=personal&date=' + week + '&team=5')
  const denied = await run(false)
  assert.deepEqual(denied.sources, [])
  assert.match(denied.answer, /열람/u)
  const empty = await run(true, false)
  assert.deepEqual(empty.sources, [])
  assert.match(empty.answer, /게시된 솔루션개발 2팀 주간 업무보고가 없습니다/u)
  assert.equal(fetch.mock.calls.length, 0)
})

test('담당자를 묻는 표현은 업무 검색어가 아닌 답변 유형으로 처리한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('SQL로 답해야 한다') })
  const seen = []
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      seen.push(params)
      if (sql.startsWith('SELECT name FROM teams')) return { recordset: [{ name: '솔루션개발 2팀' }] }
      if (sql.startsWith('SELECT name,id FROM teams')) return { recordset: [{ id: 5, name: '솔루션개발 2팀' }] }
      if (sql.startsWith('SELECT u.id,u.name')) return { recordset: [] }
      if (sql.startsWith('SELECT DISTINCT w.company')) return { recordset: [{ name: 'LG화학' }, { name: '현대오토에버' }] }
      return { recordset: [{ route: 'work/7?team=5', title: '시험 업무', context: '솔루션개발 2팀',
        date: '2026-11-25', excerpt: '', assigneeName: '박검증' }] }
    } }
  } }
  for (const question of ['솔루션개발2팀 에서 lg화학 담당하고있는거 누구야', '솔루션개발 2팀 LG화학 건 맡은 사람 알려줘',
    '솔루션 개발 2팀 LG화학 업무 담당자가 누구야?']) {
    seen.length = 0
    const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
    const response = await assistant(db, request, { id: 3, teamId: 5, isAdmin: true })
    const data = await response.json()
    assert.equal(response.headers.get('x-assistant-mode'), 'structured', question)
    assert.match(data.answer, /박검증/, question)
    assert.ok(seen.some(params => /^lg화학$/iu.test(params.companyKey) && params.teamKey === '솔루션개발2팀'), question)
  }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: 'lg화학업무 어느팀에서 누가 지금 담당하고있어?' }),
  }), { id: 3, teamId: 5, isAdmin: true })
  const result = await response.json()
  assert.equal(result.kind, 'assignment')
  assert.match(result.answer, /솔루션개발 2팀.*박검증/u)
  assert.equal(result.context.keyword, 'LG화학')
  const autoEver = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '현대오토에버 맡고있는 담당자가 누구지?' }),
  }), { id: 3, teamId: 5, isAdmin: true })
  const autoEverResult = await autoEver.json()
  assert.equal(autoEverResult.context.keyword, '현대오토에버')
  assert.match(autoEverResult.answer, /박검증/u)
  assert.equal(fetch.mock.calls.length, 0)
})

test('팀의 업체별 미완료 업무 질문은 정확한 키워드를 유지하고 0건도 DB 결과로 답한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('유사 업체 검색을 하면 안 된다') })
  const statements = []
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      statements.push({ sql, params })
      if (sql.startsWith('SELECT name FROM teams')) return { recordset: [{ name: '솔루션개발 2팀' }] }
      if (sql.startsWith('SELECT name,id FROM teams')) return { recordset: [{ id: 5, name: '솔루션개발 2팀' }] }
      if (sql.startsWith('SELECT DISTINCT w.company')) return { recordset: [{ name: '현대자동차' }] }
      return { recordset: sql.startsWith('SELECT TOP (1) 1 AS matched') ? [{ matched: 1 }] : [] }
    } }
  } }
  const question = '솔루션개발2팀에서 맡고있는 현대자동차 업무 뭐있는지 보여줘'
  const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
  const result = await assistant(db, request, { id: 3, teamId: 2, isAdmin: true })
  const data = await result.json()
  assert.equal(result.headers.get('x-assistant-mode'), 'structured')
  assert.equal(data.context.keyword, '현대자동차')
  assert.deepEqual(data.sources, [])
  assert.ok(statements.some(({sql, params}) => sql.includes('v.company') && params.companyKey === '현대자동차'))
  assert.equal(fetch.mock.calls.length, 0)
})

test('팀명 가운데 공백이 있어도 이번 주 예정 업무를 해당 팀 SQL로 조회한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('모델 호출이 없어야 한다') })
  const plans = []
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      plans.push(params)
      return { recordset: sql.includes('FROM teams') && !sql.includes('FROM team_work')
        ? [{ id: 5, name: '솔루션개발 2팀' }] : [{ route: 'work/7?team=5', title: '이번 주 작업', context: '솔루션개발 2팀', date: '2026-11-26', excerpt: '' }] }
    } }
  } }
  const request = new Request('http://localhost/api/team/assistant', { method: 'POST',
    body: JSON.stringify({ question: '솔루션 개발2팀 이번주 예정업무' }) })
  const response = await assistant(db, request, { id: 3, teamId: 5, isAdmin: true })
  const result = await response.json()
  assert.equal(response.headers.get('x-assistant-mode'), 'structured')
  assert.equal(result.context.period, 'thisWeek')
  assert.equal(result.context.keyword, null)
  assert.ok(plans.some(params => params.teamKey === '솔루션개발2팀' && params.from && params.to))
  assert.equal(fetch.mock.calls.length, 0)
})

test('단일 원문의 후속 마감일 질문은 최신 DB 값을 바로 답한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Model should not run') })
  const source = { route: 'work/7?team=2', title: '장비 출고', context: '기술영업', date: '2026-12-07', excerpt: '마감일 12월 7일' }
  const db = { request: () => ({ input() {}, query: async () => ({ recordset: [source] }) }) }
  const request = new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '그거 언제까지야?', references: [source.route] }),
  })
  const response = await assistant(db, request, { id: 3, teamId: 2 })
  assert.match((await response.json()).answer, /장비 출고.*2026-12-07/)
  assert.equal(response.headers.get('x-assistant-mode'), 'reference')
  assert.equal(fetch.mock.calls.length, 0)
})

test('모든 상태의 업무 목록은 완료 업무를 가장 이른 마감으로 강조하지 않는다', async () => {
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      if (sql.includes('FROM teams') && !sql.includes('FROM team_work')) {
        return { recordset: [{ id: 5, name: '솔루션개발 2팀' }] }
      }
      return { recordset: [
        { route: 'work/7?team=5', title: '완료된 검토', context: '솔루션개발 2팀', date: params.from,
          excerpt: `담당자 미지정 · 기간 ${params.from} ~ ${params.from} · 완료` },
        { route: 'work/8?team=5', title: '남은 검토', context: '솔루션개발 2팀', date: params.to,
          excerpt: `담당자 미지정 · 기간 ${params.from} ~ ${params.to} · 대기` },
      ] }
    } }
  } }
  const request = new Request('http://localhost/api/team/assistant', { method: 'POST',
    body: JSON.stringify({ question: '솔루션개발 2팀 이번 주 업무 보여줘' }) })
  const response = await assistant(db, request, { id: 3, teamId: 5, isAdmin: true })
  const result = await response.json()
  assert.deepEqual(result.sources.map(source => source.route), ['work/7?team=5', 'work/8?team=5'])
  // 첫 문장은 질문에 직접 답한다(전체 건수와 상태 구성). 완료 업무는 가장 이른 마감으로 강조하지 않는다.
  assert.match(result.answer, /모든 상태 업무 2건|이번 주 업무는 2건입니다\. 대기 1건, 완료 1건입니다\./u)
  assert.match(result.answer, /가장 이른 마감: 남은 검토/)
})

test('원문을 가리키는 설명 질문은 제목으로 검색을 보강하고 질문과 원문을 따로 전달한다', async t => {
  const user = { id: 3, teamId: 2 }
  const source = { route: 'team-reports?kind=daily&date=2026-12-07&team=2', title: '출고회의', context: '기술영업', date: '2026-12-07', approvalStatus: 'PENDING', excerpt: '출고회의에서 운송 일정을 다시 확인했다.' }
  const approved = { ...source, route: 'team-reports?kind=daily&date=2026-12-08&team=2', title: '승인 회의', approvalStatus: 'APPROVED' }
  let prompt
  let generated = JSON.stringify({ citations: [{ route: approved.route, quote: approved.excerpt }] })
  let changed = false
  const revised = { ...approved, excerpt: '운송 일정을 재검토하기로 했다.' }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname !== '/generate') throw new Error('벡터 서비스 사용 불가')
    prompt = JSON.parse(JSON.parse(options.body).prompt)
    assert.equal(JSON.parse(options.body).evidence_selection, true)
    return Response.json({ response: generated })
  })
  const values = []
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      values.push(params)
      return { recordset: sql.includes('FROM team_sessions') ? [user] : sql.includes('v.route=@route') ? [source] : [source, changed && prompt ? revised : approved] }
    } }
  } }
  const ask = () => assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', headers: { Cookie: 'ttech_session=' + 'a'.repeat(64) },
    body: JSON.stringify({ question: '그거 왜 바뀌었어?', references: [source.route] }),
  }), user)
  const response = await ask()
  assert.equal(response.headers.get('x-assistant-outcome'), 'answered')
  assert.match(response.headers.get('server-timing'), /generation;dur=/)
  assert.ok(values.some(params => params.term0 === source.title))
  assert.equal(prompt.question, '그거 왜 바뀌었어?')
  assert.equal(prompt.previousSubject, source.title)
  assert.equal(prompt.environment.timeZone, 'Asia/Seoul')
  assert.equal(prompt.sources[0].approvalStatus, 'APPROVED')
  assert.equal(prompt.sources[1].recordState, '결재 대기')
  const verified = await response.json()
  assert.deepEqual(verified.sources, [source, approved])
  assert.ok(verified.answer.includes(approved.excerpt))
  generated = JSON.stringify({ citations: [{ route: approved.route, quote: '박민준이 12월 9일 완료한 업무는 999건이다.' }] })
  const invalid = await ask()
  assert.equal(invalid.headers.get('x-assistant-outcome'), 'record-evidence')
  const fallback = await invalid.json()
  assert.doesNotMatch(fallback.answer, /박민준|12월 9일|999건/u)
  assert.ok(fallback.answer.includes(approved.excerpt))
  assert.equal(fallback.unavailable, false)

  generated = null
  const failed = await ask()
  assert.equal(failed.headers.get('x-assistant-outcome'), 'record-evidence')
  assert.match((await failed.json()).answer, /운송 일정을 다시 확인했다/u)

  prompt = null
  changed = true
  const updated = await ask()
  assert.equal(updated.headers.get('x-assistant-outcome'), 'sources-changed')
  const current = await updated.json()
  assert.ok(current.answer.includes(revised.excerpt))
  assert.ok(!current.sources.some(item => item.route === approved.route && item.excerpt === approved.excerpt))
})

test('반복 업무의 대표 기록은 같은 소속에서 날짜가 가까운 미완료 업무를 우선한다', () => {
  const row = (id, context, date, status) => ({ route: `work/${id}?team=2`, title: '정기 점검', context, date,
    excerpt: `담당자 정하늘 · 기간 2026-11-01 ~ ${date} · ${status}` })
  const rows = [row(1, '개발팀', '2026-11-26', '완료'), row(2, '다른 팀', '2026-11-27', '대기'),
    row(3, '개발팀', '2026-12-01', '대기'), row(4, '개발팀', '2026-11-28', '진행 중')]
  assert.match(recordEvidence(rows, '2026-11-26').split('\n')[1], /개발팀.*11월 28일.*진행 중/u)
  assert.match(recordEvidence(rows, '2026-11-26', '완료 업무').split('\n')[1], /개발팀.*11월 26일.*완료/u)
  const conflict = [rows[0], { ...rows[0], date: '2026-12-01' }]
  assert.match(recordEvidence([conflict[1]], '2026-11-26'), /마감일이 서로 다릅니다/u)
})

test('SQL 반환 완료 건수가 전체보다 크면 비율을 단정하지 않는다', async () => {
  const db = { request: () => ({ input() {}, query: lookupAware(async () => ({ recordset: [{ total: 2, done: 5 }] })) }) }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '이번 주 완료율' }),
  }), { id: 3, teamId: 2 })
  const result = await response.json()
  assert.equal(result.kind, 'stats')
  assert.match(result.answer, /검증하지 못해/u)
  assert.doesNotMatch(result.answer, /\d+%|\d+건/u)
})

test('SQL의 미완료 요청과 충돌하는 완료 원문을 결과 건수에 포함하지 않는다', async () => {
  const row = { route: 'work/7?team=2', title: '정기 점검', context: '개발팀', date: '2026-11-26',
    excerpt: '담당자 정하늘 · 기간 2026-11-01 ~ 2026-11-26 · 완료' }
  const db = { request: () => ({ input() {}, query: lookupAware(async () => ({ recordset: [row] })) }) }
  const result = await (await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '미완료 업무' }),
  }), { id: 3, teamId: 2 })).json()
  assert.deepEqual(result.sources, [])
  assert.match(result.answer, /검증하지 못해/u)
  assert.doesNotMatch(result.answer, /1건을 찾았습니다/u)
})

test('기간 밖 원문은 답변에 사용하지 않고 납품일은 업무 기록 그대로 답한다', async t => {
  const row = { route: 'work/15?team=2', title: 'scopeproof 장비', context: '기술영업', date: '2026-12-02',
    excerpt: '테스트 업체 · 담당자 검증 · 기간 2026-11-29 ~ 2026-12-02 · 대기' }
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('DB에서 바로 답해야 한다') })
  const db = { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, query: lookupAware(async () => {
      return { recordset: [{ ...row, matchPoints: 3 }, { ...row, route: 'work/16?team=2', title: '관련 없는 업무', matchPoints: 1 }] }
    }) }
  } }
  const ask = question => assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question }),
  }), { id: 3, teamId: 2 })
  const historical = await (await ask('2020-01-01 scopeproof 납품일 이유 알려줘')).json()
  assert.deepEqual(historical.sources, [])
  assert.match(historical.answer, /2020-01-01/u)
  const current = await (await ask('scopeproof 납품일')).json()
  assert.deepEqual(current.sources, [row])
  assert.match(current.answer, /12월 2일 마감.*대기/u)
  assert.doesNotMatch(current.answer, /완료했습니다/u)
  Object.assign(row, { route: 'team-reports?kind=daily&date=2026-12-02&team=2', approvalStatus: 'DRAFT',
    title: '검증운송표 회의', excerpt: '결정: 검증운송표는 추가 검토하기로 했습니다.' })
  const meeting = await (await ask('2026-12-02 검증운송표 근거를 설명해줘')).json()
  assert.match(meeting.answer, /초안.*추가 검토/u)
  // 임베딩·리랭커 호출은 실패해도 되지만(이전 순서로 대체) 생성 모델은 부르지 않는다.
  assert.equal(fetch.mock.calls.filter(call => String(call.arguments[0]).endsWith('/generate')).length, 0)
})

test('띄어쓰기가 빠진 팀 인원 질문은 공개 조직 범위에서 DB 건수를 반환한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Model should not run') })
  const bindings = {}
  const db = { request: () => ({
    input(name, _type, value) { bindings[name] = value },
    query: async () => ({ recordset: [{ name: '솔루션개발 2팀', memberCount: 4 }] }),
  }) }
  for (const question of ['현재 솔루션개발2팀의 팀원수가 몇명이야?', '솔루션개발 2팀 인원은 몇명이야 ?',
    '솔루션개발 2팀은 몇 명이야?', '솔루션개발 2팀에 몇 명 있어?', '솔루션개발 2팀 구성원 수 알려줘',
    '솔루션개발 2팀 사람 몇명이야?', '솔루션개발 2팀 인원이 어떻게 돼?', '솔루션개발 2팀 인원수는?',
    '솔루션개발 2팀 총 인원', '솔루션개발 2팀 몇명임', '솔루션개발 2팀 총원 알려줘']) {
    const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
    const response = await assistant(db, request, { id: 3, teamId: 5, isAdmin: false })
    assert.match((await response.json()).answer, /솔루션개발 2팀.*4명/, question)
    assert.equal(response.headers.get('x-assistant-mode'), 'structured')
  }
  assert.equal(bindings.teamName, '솔루션개발2팀')
  assert.equal(bindings.team, 5)
  assert.equal(bindings.allTeams, 1)
  assert.equal(fetch.mock.calls.length, 0)
})

test('부서를 특정하지 않은 총인원 질문은 조회 가능한 부서 합계와 부서별 인원을 반환한다', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Model should not run') })
  const bindings = {}
  const db = { request: () => ({
    input(name, _type, value) { bindings[name] = value },
    query: async sql => {
      assert.doesNotMatch(sql, /@teamName/)
      if (/team_id IS NULL/.test(sql)) return { recordset: [{ count: 2 }] }
      return { recordset: [{ name: '기술영업 1팀', memberCount: 3 }, { name: '기업부설연구소', memberCount: 2 }] }
    },
  }) }
  const ask = (question, user) => assistant(db, new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) }), user)
  for (const question of ['부서의 총인원은 몇명이야?', '전체 부서 인원 몇명?', '회사 전체 인원은?', '부서별 인원 알려줘', '총사원수 몇명이야?', '전체 직원 몇명?']) {
    const response = await ask(question, { id: 1, teamId: 5, isAdmin: true })
    assert.equal((await response.json()).answer,
      '현재 활성 사원은 총 7명입니다. 부서 소속 5명, 부서 미소속 2명입니다.\n· 기술영업 1팀 3명\n· 기업부설연구소 2명\n· 부서 미소속 2명', question)
    assert.equal(response.headers.get('x-assistant-mode'), 'structured')
  }
  assert.equal(bindings.team, 5)
  assert.equal((await (await ask('부서별 인원 알려줘', { id: 3, teamId: 5, isAdmin: false })).json()).answer,
    '현재 활성 사원은 총 7명입니다. 부서 소속 5명, 부서 미소속 2명입니다.\n· 기술영업 1팀 3명\n· 기업부설연구소 2명\n· 부서 미소속 2명')
  assert.equal(bindings.allTeams, 1)
})

test('여러 부서를 묶는 이름은 정확한 부서가 없을 때 앞부분이 같은 부서를 합산한다', async () => {
  const db = { request: () => {
    const bindings = {}
    return { input(name, _type, value) { bindings[name] = value }, query: async () => ({ recordset: bindings.stem === '솔루션개발'
      ? [{ name: '솔루션개발 1팀', memberCount: 4 }, { name: '솔루션개발 2팀', memberCount: 5 }] : [] }) }
  } }
  for (const question of ['솔루션개발팀 전체 몇명이야?', '솔루션 개발팀은 몇 명', '솔루션개발팀 전체는 인원 몇명']) {
    const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
    const answer = (await (await assistant(db, request, { id: 1, teamId: 5, isAdmin: true })).json()).answer
    assert.equal(answer, '솔루션개발팀 전체(2개 부서)의 현재 활성 구성원은 총 9명입니다.\n· 솔루션개발 1팀 4명\n· 솔루션개발 2팀 5명', question)
  }
})

test('팀으로 끝나지 않는 부서와 우리 부서 인원 질문도 팀 조회로 보낸다', async () => {
  const names = []
  const db = { request: () => {
    const bindings = {}
    return { input(name, _type, value) { bindings[name] = value }, query: async () => { names.push(bindings.teamName); return { recordset: [{ name: 'X', memberCount: 1 }] } } }
  } }
  for (const question of ['기업부설연구소 인원 몇명?', '우리 부서 인원 몇명이야?', '솔루션개발 2팀 부서 인원']) {
    const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
    await assistant(db, request, { id: 3, teamId: 5, isAdmin: false })
  }
  assert.deepEqual(names, ['기업부설연구소', '우리팀', '솔루션개발2팀'])
})

test('팀 이름과 인원 단어가 있어도 업무·회의·명단 질문은 인원수로 답하지 않는다', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const db = { request: () => ({ input() {}, query: async () => ({ recordset: [] }) }) }
  for (const question of ['솔루션개발 2팀 인원 배정된 업무 알려줘', '솔루션개발 2팀 회의 몇 명 참석했어?',
    '솔루션개발 2팀 사람 누구야?', '솔루션개발 2팀 구성원 명단 보여줘', '솔루션개발 2팀 몇 명이 맡았어?']) {
    const request = new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) })
    const answer = await assistant(db, request, { id: 3, teamId: 5, isAdmin: false }).then(r => r.json(), () => null)
    assert.doesNotMatch(answer?.answer ?? '', /현재 활성 구성원은/, question)
  }
})

test('다른 표현과 날짜 후속 질문을 같은 구조로 읽는다', () => {
  for (const question of ['손정익 프로가 하고있는 업무 뭐있어?', '손정익이 하고 있는 업무 뭐 있어?', '손정익님이 하는 작업 알려줘']) {
    assert.deepEqual(workQuestion(question), workQuestion('손정익님 담당 업무 알려줘'), question)
  }
  const first = workQuestion('손정익님 담당 건 뭐 있어?')
  assert.equal(first.name, '손정익')
  const due = workQuestion('그중 이번 주 마감만', first)
  assert.deepEqual(due, { ...first, period: 'thisWeek', dateField: 'due' })
  assert.deepEqual(workQuestion('다음 주는?', due), { ...due, period: 'nextWeek' })
  assert.equal(workQuestion('완료된 것만', due).status, 'done')
  assert.equal(workQuestion('삼성전자 납기가 왜 밀렸어?', due), null)
  assert.deepEqual(workPeriod('nextWeek', '2026-12-30'), ['2027-01-04', '2027-01-10'])
})

test('이름과 직급이 붙은 담당 업무 질문을 DB에서 직접 조회한다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Model should not run') })
  const bindings = {}
  const source = { route: 'work/7?team=2', title: '납품 확인', context: '기술영업', date: '2026-11-25', excerpt: '진행 중' }
  const db = { request: () => ({ input(name, _type, value) { bindings[name] = value }, query: lookupAware(async sql => ({
    recordset: sql.startsWith('SELECT u.id,u.name') ? [{ id: 19, name: '손정익' }] : [source],
  })) }) }
  const request = new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '손정익프로가 지금 맡은 업무 뭐가 있어?' }),
  })
  const result = await (await assistant(db, request, { id: 7, teamId: 2, isAdmin: false })).json()
  assert.equal(bindings.name, '손정익')
  assert.equal(bindings.team, 2)
  assert.equal(bindings.owner, 7)
  assert.equal(bindings.assigneeId, 19)
  assert.equal(result.kind, 'assignment')
  assert.match(result.answer, /모든 상태 업무 1건/)
  assert.deepEqual(result.sources, [source])
  assert.equal(fetch.mock.calls.length, 0)
})

test('브리핑은 서울 날짜와 세 그룹의 전체 건수 및 원문 링크를 제공한다', async () => {
  const rows = [
    { groupName: 'dueToday', total: 5, route: 'work/7?team=2', title: '오늘 마감', dueDate: '2026-11-25' },
    { groupName: 'tomorrow', total: 1, route: 'personal-work/8', title: '내일 일정', dueDate: '2026-11-26' },
  ]
  const db = { request: () => ({ input() {}, query: lookupAware(async () => ({ recordset: rows })) }) }
  const response = await teamBriefing(db, { id: 3, teamId: 2 }, '2026-11-25')
  const data = await response.json()
  assert.equal(data.date, '2026-11-25')
  assert.equal(data.dueToday.total, 5)
  assert.equal(data.dueToday.items[0].route, 'work/7?team=2')
  assert.equal(data.tomorrow.items[0].route, 'personal-work/8')
  assert.deepEqual(data.overdue, { total: 0, items: [] })
})

test('벡터 서비스 장애와 키워드 미일치 시 생성 호출 없이 빈 결과를 돌려준다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const calls = []
  const db = { request() {
    const values = {}
    return {
      input(name, type, value) { values[name] = value },
      async query(sql) {
        calls.push({ sql, values })
        return { recordset: [] }
      },
    }
  } }
  const request = new Request('http://localhost/api/team/assistant', {
    method: 'POST',
    body: JSON.stringify({ question: '삼성전자 납품 일정이 언제였지?' }),
  })
  const response = await assistant(db, request, { id: 7, teamId: 2, isAdmin: false })
  const data = await response.json()
  assert.deepEqual(data.sources, [])
  assert.equal(data.clarification.field, 'subject')
  assert.equal(response.headers.get('x-assistant-outcome'), 'no-source')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].values.owner, 7)
  assert.equal(calls[0].values.team, 2)
  assert.equal(calls[0].values.allTeams, 0)
  assert.ok(Object.values(calls[0].values).includes('삼성전자'))
  assert.ok(!calls[0].sql.includes('삼성전자'))
  assert.ok(fetch.mock.calls.every(call => !String(call.arguments[0]).endsWith('/generate')))
})

test('“어떻게 돼”·“할 일”·“내 업무” 기간 질문은 업무 DB 조회로 읽는다', () => {
  const week = { name: null, team: null, keyword: null, exclude: null, period: 'thisWeek', status: 'open', dateField: 'overlap' }
  for (const question of ['이번주업무 어떻게 돼?', '이번 주 업무 어떻게 돼요?', '이번 주 업무 어떻게 돼 있어?', '이번주 할 일 알려줘', '이번 주 업무 현황'])
    assert.deepEqual(workQuestion(question, null, '정하늘'), week, question)
  assert.deepEqual(workQuestion('이번주 내 업무', null, '정하늘'), { ...week, name: '정하늘' })
  assert.deepEqual(workQuestion('오늘 내 할 일', null, '정하늘'), { ...week, name: '정하늘', period: 'today' })
  assert.equal(workQuestion('이번주 내 업무', null, null), null)
  assert.equal(workQuestion('삼성전자 이번 주 업무 어떻게 돼?', null, '정하늘').keyword, '삼성전자')
  assert.equal(workQuestion('내일 어때?', null, '정하늘').period, 'tomorrow')
  for (const question of ['이번 주 회의 어떻게 돼?'])
    assert.equal(workQuestion(question, null, '정하늘'), null, question)
})

test('생성 한도로 끊긴 답은 마지막 완결 문장까지만 남긴다', () => {
  assert.equal(completeSentences('첫 문장입니다. 둘째 문장도 끝났습니다. 셋째는 진행 중인 업무를 우선'), '첫 문장입니다. 둘째 문장도 끝났습니다.')
  assert.equal(completeSentences('“마감은 11월 25일입니다.”'), '마감은 11월 25일입니다.')
  assert.equal(completeSentences('완결된 답입니다.'), '완결된 답입니다.')
  assert.equal(completeSentences('   '), null)
})

test('팀 띄어쓰기·예정·날짜·요일·사람 이름·키워드가 섞인 업무 질문을 조건으로 나눈다', () => {
  const ask = question => workQuestion(question, null, '정하늘', '2026-11-25')
  assert.deepEqual(ask('솔루션개발2팀에서 이번주예정인 업무 뭐있어'),
    { name: null, team: '솔루션개발2팀', keyword: null, exclude: null, period: 'thisWeek', status: 'all', dateField: 'overlap' })
  assert.equal(ask('이번주 예정 업무').period, 'thisWeek')
  assert.deepEqual([ask('내일 마감인 업무').name, ask('내일 마감인 업무').period, ask('내일 마감인 업무').dateField], [null, 'tomorrow', 'due'])
  assert.equal(ask('11월 27일 업무 뭐야').period, '2026-11-27')
  assert.equal(ask('금요일 마감 업무').period, '2026-11-27')
  assert.equal(ask('다음 주 월요일 일정').period, '2026-11-30')
  assert.equal(ask('김지우 팀장 업무 뭐야').name, '김지우')
  assert.equal(ask('이민준 이번주 업무').keyword, '이민준')
  assert.equal(ask('삼성전자 이번 주 업무').keyword, '삼성전자')
  assert.equal(ask('우리팀 이번주 업무').team, '우리팀')
  assert.equal(ask('이번 주에 마감되는 거 뭐 있어').dateField, 'due')
  for (const question of ['삼성전자 납품 일정은 언제로 정했어?', '이번 주 회의 어떻게 돼?', 'TSK-0085 변경 경위 알려줘'])
    assert.equal(ask(question), null, question)
})

test('생성 답의 인사말과 자기소개 문장을 걷어낸다', () => {
  assert.equal(completeSentences('안녕하세요, t&tech 사내 업무 비서입니다. 이번 주 마감은 3건입니다.'), '이번 주 마감은 3건입니다.')
  assert.equal(completeSentences('안녕하세요, 테크놀로지 팀입니다. 이민준 담당자입니다. 납품은 27일입니다.'), '납품은 27일입니다.')
})

function rankedSearchFixture(t, scoreOf) {
  const meeting = { route: 'team-reports?kind=weekly&date=2026-11-23&team=6', title: '2026-11-23 주간회의', context: '경영지원팀',
    date: '2026-11-23', excerpt: '안건: 보안 교육, 송년회\n결정: 송년회 예산은 1인당 5만원으로 한다.', approvalStatus: 'APPROVED', owner: null, team: 6 }
  const noise = { route: 'work/40?team=1', title: '송년 인사 메일 발송', context: '기술영업 1팀', date: '2026-11-20',
    excerpt: '담당자 강도윤 · 대기', approvalStatus: null, owner: null, team: 1, workId: 40 }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = String(url)
    if (path.endsWith('/api/embed')) return Response.json({ embeddings: [Array(1024).fill(0.01)] })
    if (path.endsWith('/points/query')) return Response.json({ result: { points: [] } })
    if (path.endsWith('/rerank')) return Response.json({ scores: JSON.parse(init.body).documents.map(scoreOf) })
    throw new Error('generation should not run')
  })
  const db = { request() {
    return { input() {}, async query(sql) {
      return { recordset: /TOP \(10\)/u.test(sql) ? [{ ...meeting, matchPoints: 3 }, { ...noise, matchPoints: 3 }] : [] }
    } }
  } }
  const ask = question => assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question }),
  }), { id: 1, teamId: null, isAdmin: true })
  return { ask, fetch, meeting }
}

test('리랭커 점수가 낮은 원문은 키워드가 맞아도 보여주지 않는다', async t => {
  const { ask, meeting } = rankedSearchFixture(t, document => document.includes('5만원') ? 0.92 : 0.01)
  const response = await ask('송년회 예산 결정 내용')
  const data = await response.json()
  assert.deepEqual(data.sources.map(source => source.route), [meeting.route])
  assert.equal(response.headers.get('x-assistant-score'), '0.9200')
})

test('모든 후보의 리랭커 점수가 기준 미만이면 원문 대신 되묻는다', async t => {
  const { ask } = rankedSearchFixture(t, () => 0.001)
  const response = await ask('송년회 예산 결정 내용')
  const data = await response.json()
  assert.deepEqual(data.sources, [])
  assert.equal(data.clarification.field, 'subject')
  assert.equal(response.headers.get('x-assistant-outcome'), 'low-score')
})

test('리랭커가 실패하면 이전 검색 순서로 원문을 보여준다', async t => {
  const { ask, fetch, meeting } = rankedSearchFixture(t, () => 0)
  fetch.mock.mockImplementation(async url => {
    if (String(url).endsWith('/rerank')) return new Response('down', { status: 503 })
    throw new Error('offline')
  })
  const data = await (await ask('송년회 예산 결정 내용')).json()
  assert.equal(data.sources[0].route, meeting.route)
})

test('질문 기록은 route만 남기고 개인 업무가 섞이면 질문 문장을 저장하지 않는다', async t => {
  process.env.ASSISTANT_QUERY_LOG = 'true'
  t.after(() => { process.env.ASSISTANT_QUERY_LOG = 'false' })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const inserts = []
  const personal = { route: 'personal-work/9', title: '병원 예약', context: '개인 캘린더', date: '2026-11-27', excerpt: '개인 일정',
    approvalStatus: null, owner: 3, team: null, matchPoints: 3 }
  const db = { request() {
    const values = {}
    return { input(name, _type, value) { values[name] = value }, async query(sql) {
      if (sql.includes('assistant_query_log')) { inserts.push(values); return { recordset: [] } }
      return { recordset: /TOP \(10\)/u.test(sql) ? [personal] : [] }
    } }
  } }
  const response = await assistant(db, new Request('http://localhost/api/team/assistant', {
    method: 'POST', body: JSON.stringify({ question: '병원 예약 언제였지' }),
  }), { id: 3, teamId: 2 })
  await response.json()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(inserts.length, 1)
  assert.equal(inserts[0].question, null)
  assert.equal(inserts[0].routes, JSON.stringify(['personal-work/9']))
  assert.equal(inserts[0].user, 3)
})

test('팀을 되물은 뒤 다른 질문을 하면 이전 질문과 합치지 않는다', async () => {
  const { continueQuestion } = await import('./assistant-dialogue.mjs')
  const previous = { question: '지난주 주간 업무보고는?', field: 'team' }
  assert.equal(continueQuestion('어제 일일회의에서 뭐 정했어?', previous, '2026-11-26'), '어제 일일회의에서 뭐 정했어?')
  assert.equal(continueQuestion('기술영업 1팀?', previous, '2026-11-26'), '기술영업 1팀? 지난주 주간 업무보고는?')
  assert.equal(continueQuestion('기술영업1팀', previous, '2026-11-26'), '기술영업1팀 지난주 주간 업무보고는?')
})

test('인사·감사·잡담·민감 정보는 모델 없이 대화로 답하고 업무 문장은 조회로 보낸다', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('model should not run') })
  const db = { request: () => ({ input() {}, query: async () => ({ recordset: [{ dueToday: 3, overdue: 2 }] }) }) }
  const ask = async question => {
    const response = await assistant(db, new Request('http://localhost/api/team/assistant', { method: 'POST', body: JSON.stringify({ question }) }),
      { id: 1, name: '정하늘', title: '대표', teamId: null, isAdmin: true })
    return { mode: response.headers.get('x-assistant-mode'), ...(await response.json()) }
  }
  const hello = await ask('안녕?')
  assert.equal(hello.mode, 'chat')
  assert.match(hello.answer, /정하늘 대표님.*오늘 마감이 3건.*기한이 지난 미완료 업무가 2건/u)
  assert.match((await ask('고마워!')).answer, /다행입니다/u)
  assert.match((await ask('너 뭐 할 수 있어?')).answer, /업무 비서/u)
  assert.match((await ask('오늘 날씨 어때?')).answer, /업무 기록 밖/u)
  assert.match((await ask('김지우 연봉 얼마야')).answer, /민감한 정보/u)
  assert.notEqual((await ask('점심 미팅 일정')).mode, 'chat')
  assert.equal(fetch.mock.calls.filter(call => String(call.arguments[0]).endsWith('/generate')).length, 0)
})

test('직전 업무 조회를 팀·담당자로 좁히는 짧은 후속 질문은 기간·상태를 이어받는다', () => {
  let previous = { ...workQuestion('오늘 회사 전체 업무', null, '정하늘', '2026-11-26'), period: 'thisWeek', status: 'open' }
  previous = workQuestion('기술영업1팀만 보여줘', previous, '정하늘', '2026-11-26')
  assert.deepEqual([previous.team, previous.period, previous.status], ['기술영업1팀', 'thisWeek', 'open'])
  previous = workQuestion('그 중 김지우 담당은?', previous, '정하늘', '2026-11-26')
  assert.deepEqual([previous.team, previous.keyword, previous.period], ['기술영업1팀', '김지우', 'thisWeek'])
  assert.equal(workQuestion('이번 달 지연된 업무 몇 건이야?', null, '정하늘', '2026-11-26').keyword, null)
  assert.equal(workQuestion('이번 주 마감인데 아직 안 끝난 거 정리해줘', null, '정하늘', '2026-11-26').keyword, null)
})
