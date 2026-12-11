// v2 응답 경로(assistant-llm-v2-answer.mjs) 단위 시험: Ollama 응답을 고정하고(fetch 대체), 회의록 도구는 가짜로 넘긴다(DB 없음).
import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_V2 } from './assistant-llm-v2.mjs'
import { llmV2Answer, llmV2Enabled } from './assistant-llm-v2-answer.mjs'
import { clarificationReply } from './assistant-dialogue.mjs'

const today = '2026-12-04'
const user = { id: 7, name: '한지민', teamId: 3, isAdmin: false }
const realFetch = globalThis.fetch
// 모델 답 순서대로(첫 해석, 두 번째 해석 …). 받은 메시지도 남긴다.
function fakeOllama(...answers) {
  const seen = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    seen.push(body)
    const next = answers.length > 1 ? answers.shift() : answers[0]
    return { json: async () => ({ message: { content: JSON.stringify({ requests: next }) } }) }
  }
  return seen
}
const meetingCalls = []
const helpers = {
  knownCompanies: async () => ['KT', '네이버'], knownPeople: async () => ['한지민', '강도윤'], clarificationReply,
  workPage: () => { throw new Error('업무 조회는 이 시험에서 쓰지 않는다') }, planView: () => ({ items: [] }),
  unconfirmedResult: () => ({ kind: 'help', sources: [], unavailable: false, answer: '확인 실패' }),
  executeMeetingTool: async (_db, _user, name, plan) => { meetingCalls.push({ name, plan }); return { tool: name, kind: 'count', criteria: {}, total: plan.filters.approvalStatus === 'draft' ? 2 : 5 } },
}
const ask = async (question, input = {}) => {
  const { arch = false, ...body } = input
  const response = await llmV2Answer(null, user, { question, ...body }, question, today, 'ttech-planner-v2-e1', { ...helpers, arch })
  return { response, data: await response.json(), decision: response.headers.get('x-assistant-decision') }
}
const req = extra => ({ ...BASE_V2, ...extra })
test.afterEach(() => { globalThis.fetch = realFetch; meetingCalls.length = 0 })

test('v2 경로는 개발 서버에서 설정이나 평가 헤더로만 켜진다', () => {
  const header = new Request('http://x', { headers: { 'X-Assistant-Eval-Schema': 'v2' } })
  const env = { ...process.env }
  try {
    process.env.NODE_ENV = 'production'; process.env.ASSISTANT_LLM_V2 = 'true'
    assert.equal(llmV2Enabled(header), false)
    process.env.NODE_ENV = 'development'; delete process.env.ASSISTANT_LLM_V2
    assert.equal(llmV2Enabled(null), false)
    assert.equal(llmV2Enabled(header), true)
    process.env.ASSISTANT_LLM_V2 = 'true'
    assert.equal(llmV2Enabled(null), true)
  } finally { process.env = env }
})

test('ask는 되묻고, 이전 기록(turnV2)을 그대로 돌려준다(사용자 결정: 되묻기 뒤에도 이전 조건 유지)', async () => {
  fakeOllama([req({ action: 'ask', clarify: '어느 팀인가요?' })])
  const previous = { v: 2, requests: [{ ...Object.fromEntries(Object.entries(req({ action: 'work', include_companies: ['KT'] })).filter(([k]) => !k.endsWith('_text') && k !== 'clarify')), period_range: '' }] }
  const { data, decision } = await ask('그거 다른 팀은', { turnV2: previous })
  assert.equal(decision, 'clarify')
  assert.match(data.answer, /어느 팀/u)
  assert.deepEqual(data.turnV2, previous)
})

test('등록·수정 요청은 모델이 조회로 골라도 서버가 지원 안 함으로 답한다(LLM 한 번만 부름)', async () => {
  const seen = fakeOllama([req({ action: 'work', keyword: '견적' })])
  const { data, decision } = await ask('견적 확인 업무 하나 추가해줘')
  assert.equal(decision, 'unsupported')
  assert.match(data.answer, /대신할 수 없어요/u)
  assert.equal(seen.length, 1)
})

test('형식 오류(요청 없음)는 되묻는다', async () => {
  globalThis.fetch = async () => ({ json: async () => ({ message: { content: 'not json' } }) })
  const { decision, data } = await ask('뭐 있어')
  assert.equal(decision, 'clarify')
  assert.ok(data.clarification)
})

test('뜻이 갈리는 월 경계(‘11월 이전’)는 업무 결과 전 두 날짜를 묻고 기존 조건을 보관한다', async () => {
  fakeOllama([req({ period_text: '11월 이전', status: 'waiting', date_field: 'due' })])
  const { data, decision } = await ask('11월 이전 마감인 우리 팀 대기 업무', { arch: true })
  assert.equal(decision, 'clarify')
  assert.deepEqual(data.sources, [])
  assert.match(data.answer, /10월 31일까지.*11월 30일까지/u)
  assert.equal(data.turnV2.state, 'pending')
  assert.equal(data.turnV2.requests[0].scope, 'my_team')
  assert.equal(data.turnV2.requests[0].status, 'waiting')
  assert.equal(data.turnV2.requests[0].date_field, 'due')
})

test('달 경계: ‘11월 이후’는 11월을 빼고 12월 1일부터 바로 찾는다(2026-12-11 사용자 결정)', async () => {
  fakeOllama([req({ action: 'meeting', period_text: '11월 이후', approval: 'PENDING', output: 'count' })])
  const answer = await ask('11월 이후 결재 대기 회의록 몇 건이야?', { arch: true })
  assert.equal(answer.decision, 'answered')
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-12-01', field: 'meeting' })
  assert.equal(meetingCalls[0].plan.filters.approvalStatus, 'pending')
})

test('같은 질문의 ‘그 전날’은 앞 요청의 날짜를 기준으로 계산한다(R3-040 유형)', async () => {
  const daily = { action: 'meeting', meeting_kind: 'daily', output: 'count' }
  fakeOllama([req({ ...daily, period_text: '11월 마지막 금요일' }), req({ ...daily, period_text: '그 전날' })])
  const answer = await ask('11월 마지막 금요일하고 그 전날 일일회의 기록 몇 건씩이야?', { arch: true })
  assert.equal(answer.decision, 'answered')
  assert.deepEqual(meetingCalls.map(c => c.plan.filters.period), [{ start: '2026-11-27', end: '2026-11-27', field: 'meeting' }, { start: '2026-11-26', end: '2026-11-26', field: 'meeting' }])
})

test('날짜가 명시된 경계는 바로 조회하고 월 이전은 종료일을 확인한다', async () => {
  const meeting = { action: 'meeting', approval: 'PENDING', output: 'count' }
  fakeOllama([req({ ...meeting, period_text: '11월 1일 이후' })])
  const direct = await ask('11월 1일 이후 결재 대기 회의록 몇 건이야?', { arch: true })
  assert.equal(direct.decision, 'answered')
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-11-01', field: 'meeting' })
  fakeOllama([req({ ...meeting, period_text: '11월 이전' })])
  const before = await ask('11월 이전 결재 대기 회의록 몇 건이야?', { arch: true })
  assert.equal(before.decision, 'clarify')
  assert.match(before.data.answer, /10월 31일까지.*11월 30일까지/u)
  const picked = await ask('앞에 거', { arch: true, turnV2: before.data.turnV2 })
  assert.equal(picked.decision, 'answered')
  assert.deepEqual(meetingCalls[1].plan.filters.period, { end: '2026-10-31', field: 'meeting' })
})

test('달 없는 날짜는 직전 조회의 단일 월을 이어받는다', async () => {
  const meeting = { action: 'meeting', approval: 'PENDING', output: 'count' }
  fakeOllama([req({ ...meeting, period_text: '11월' })])
  const first = await ask('11월 결재 대기 회의록 몇 건이야?', { arch: true })
  fakeOllama([req({ ...meeting, period_text: '27일부터' })])
  await ask('그중 27일부터', { arch: true, turnV2: first.data.turnV2 })
  assert.deepEqual(meetingCalls[1].plan.filters.period, { start: '2026-11-27', field: 'meeting' })
})

test('달 없는 날짜가 오늘 뒤면 이미 있는 기록(회의록)은 지난달, 마감 업무는 이번 달로 본다', async () => {
  const { canonicalPeriod } = await import('./assistant-canonical.mjs')
  const at = r => canonicalPeriod({ period: 'none', ...r }, { today, context: null }).range
  assert.deepEqual(at({ action: 'meeting', period_text: '27일' }), { start: '2026-11-27', end: '2026-11-27' })
  assert.deepEqual(at({ action: 'report', period_text: '27일' }), { start: '2026-11-27', end: '2026-11-27' })
  assert.deepEqual(at({ action: 'work', date_field: 'completed', period_text: '27일' }), { start: '2026-11-27', end: '2026-11-27' })
  assert.deepEqual(at({ action: 'work', date_field: 'due', period_text: '27일' }), { start: '2026-12-27', end: '2026-12-27' })
  assert.deepEqual(at({ action: 'meeting', period_text: '3일' }), { start: '2026-12-03', end: '2026-12-03' })
  const meeting = { action: 'meeting', approval: 'PENDING', output: 'count' }
  fakeOllama([req({ ...meeting, period_text: '27일' })])
  const { data } = await ask('27일 결재 대기 회의록 몇 건이야?', { arch: true })
  assert.deepEqual(meetingCalls.at(-1).plan.filters.period, { start: '2026-11-27', end: '2026-11-27', field: 'meeting' })
  assert.match(data.answer, /11월 27일|11-27/u)
})

test('기간 말: 상대 기간·‘지금까지’는 토큰보다 우선, ‘최근’은 기간 없이, 조사가 붙은 달 경계도 같은 규칙(2026-12-09, 12-11)', async () => {
  const { canonicalPeriod, PeriodChoiceError } = await import('./assistant-canonical.mjs')
  const at = r => canonicalPeriod({ ...BASE_V2, action: 'work', ...r }, { today, context: null })
  assert.deepEqual(at({ period_text: '다음 달', period: 'next_week' }).range, { start: '2027-01-01', end: '2027-01-31' })
  assert.deepEqual(at({ period_text: '지난주에', period: 'this_week' }).range, { start: '2026-11-23', end: '2026-11-29' })
  assert.deepEqual(at({ period_text: '9월부터 지금까지', period: 'this_month' }).range, { start: '2026-09-01', end: '2026-12-04' })
  assert.deepEqual(at({ action: 'meeting', period_text: '최근', period: 'last_week' }), { range: null, from: 'vague' })
  assert.deepEqual(at({ period_text: '10월 이후로' }).range, { start: '2026-11-01' })
  assert.throws(() => at({ period_text: '10월 이전으로' }), PeriodChoiceError)
  // 지난달로 봐야 하는데 그 달에 없는 날(11월 31일)은 이번 달 미래 날짜로 두지 않고 되묻는다
  assert.throws(() => at({ action: 'meeting', period_text: '31일' }), /11월에는 31일이 없어요/u)
  assert.deepEqual(at({ period_text: '31일', date_field: 'due' }).range, { start: '2026-12-31', end: '2026-12-31' })
})

test('모델 응답을 받지 못하면(시간 초과·Ollama 오류) 질문 탓이 아니라 다시 보내 달라고 안내한다(2026-12-09)', async () => {
  globalThis.fetch = async () => ({ json: async () => ({ error: 'timed out waiting for llama-server to start' }) })
  const { data, decision } = await ask('이번 주 마감 업무 알려줘', { arch: true })
  assert.equal(decision, 'unavailable')
  assert.match(data.answer, /응답을 받지 못했어요/u)
  globalThis.fetch = async () => { throw new DOMException('timeout', 'TimeoutError') }
  assert.equal((await ask('이번 주 마감 업무 알려줘', { arch: true })).decision, 'unavailable')
})

test('업무 요청에 결재 조건이 붙으면 버리고 답하지 않고 회의록 결재인지 되묻는다(2026-12-09)', async () => {
  fakeOllama([req({ action: 'work', approval: 'PENDING', output: 'count' })])
  const { data, decision } = await ask('결재 안 된 거 몇 건', { arch: true })
  assert.equal(decision, 'clarify')
  assert.match(data.answer, /결재는 회의록에만/u)
  assert.ok(data.followups.length)
})

test('회의록 요청 두 개(초안 + 결재 대기)는 각각 실행해 답을 이어 붙이고 다음 턴 기록을 남긴다', async () => {
  const both = [req({ action: 'meeting', period: 'this_week', approval: 'DRAFT', output: 'count' }), req({ action: 'meeting', period: 'this_week', approval: 'PENDING', output: 'count' })]
  fakeOllama(both)
  const { data, decision } = await ask('이번주 회의록 결재 아직인거 몇 건')
  assert.equal(decision, 'answered')
  assert.deepEqual(meetingCalls.map(c => c.plan.filters.approvalStatus), ['draft', 'pending'])
  assert.match(data.answer, /초안 회의록은 2건/u)
  assert.match(data.answer, /결재 대기 회의록은 5건/u)
  assert.equal(data.turnV2.requests.length, 2)
  assert.equal(data.turnV2.requests[0].period_range, '2026-11-30~2026-12-06')
})

test('두 번째 해석이 다르면 경고를 붙이고 답은 첫 해석으로 한다', async () => {
  fakeOllama([req({ action: 'meeting', period: 'this_week', output: 'count' })], [req({ action: 'meeting', period: 'last_week', output: 'count' })])
  const { data, decision } = await ask('회의록 몇 건이야')
  assert.equal(decision, 'answered-with-warning')
  assert.ok(data.warnings.some(w => /다르게 이해/u.test(w)))
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-11-30', end: '2026-12-06', field: 'meeting' })
})

test('후속 질문일 때만 이전 조건을 모델에 보이고, 새 질문이면 보이지 않는다', async () => {
  const previous = { v: 2, requests: [{ ...Object.fromEntries(Object.entries(req({ action: 'meeting', period: 'this_week' })).filter(([k]) => !k.endsWith('_text') && k !== 'clarify')), period_range: '2026-11-30~2026-12-06' }] }
  let seen = fakeOllama([req({ action: 'meeting', period: 'previous', meeting_kind: 'daily', output: 'count' })])
  await ask('일일회의만', { turnV2: previous })
  assert.match(seen[0].messages.at(-1).content, /^이전 조건:/u)
  assert.deepEqual(meetingCalls[0].plan.filters.period, { start: '2026-11-30', end: '2026-12-06', field: 'meeting' })
  seen = fakeOllama([req({ action: 'meeting', period: 'last_month', output: 'count' })])
  await ask('지난달 우리 팀 회의록이 전부 몇 건인지 알려주세요', { turnV2: previous })
  assert.doesNotMatch(seen[0].messages.at(-1).content, /이전 조건/u)
})

test('조작된 turnV2는 버리고 이전 조건 없이 처리한다', async () => {
  const seen = fakeOllama([req({ action: 'meeting', output: 'count' })])
  const { data } = await ask('그중 일일회의', { turnV2: { v: 2, requests: [{ action: 'meeting', period_range: '2026-13-99~' }] } })
  assert.doesNotMatch(seen[0].messages.at(-1).content, /이전 조건/u)
  assert.equal(data.turnV2.requests[0].action, 'meeting')
})

test('화면이 제안한 후속 질문 버튼은 직전 업무 요청을 정해진 대로 바꾼다(LLM 없이)', async () => {
  const { chipRequests } = await import('./assistant-llm-v2-answer.mjs')
  const previous = { v: 2, requests: [req({ status_text: '미완료', status: 'open', period_text: '이번 주', period: 'this_week', date_field: 'due', output: 'count', period_range: { start: '2026-12-07', end: '2026-12-13' } })] }
  const [noPeriod] = chipRequests('그중 기간 제한을 빼고 다시 찾아줘', previous)
  assert.equal(noPeriod.period, 'none'); assert.equal(noPeriod.period_text, ''); assert.equal(noPeriod.status, 'open'); assert.equal(noPeriod.output, 'count')
  assert.equal('period_range' in noPeriod, false)
  const [overdue] = chipRequests('그중 기한이 지난 업무 알려줘', previous)
  assert.equal(overdue.overdue, true); assert.equal(overdue.period, 'this_week')
  const [byPerson] = chipRequests('그중 담당자별로 업무를 정리해 줘', previous)
  assert.equal(byPerson.output, 'group_count'); assert.equal(byPerson.group_by, 'person')
  // 직전 기록이 없거나, 업무가 아니거나, 여러 요청이면 버튼 처리를 하지 않는다(일반 해석으로).
  assert.equal(chipRequests('그중 기간 제한을 빼고 다시 찾아줘', null), null)
  assert.equal(chipRequests('그중 기간 제한을 빼고 다시 찾아줘', { v: 2, requests: [req({ action: 'meeting' })] }), null)
  assert.equal(chipRequests('그중 기간 제한을 빼고 다시 찾아줘', { v: 2, requests: [req({}), req({ person: '강도윤' })] }), null)
  assert.equal(chipRequests('그중 대기만', previous), null)
})

test('답 문장 다듬기 대조: 조회하지 않은 기간·업체·중국어는 탈락, 맞는 문장은 통과', async () => {
  const { phraseProblems } = await import('./assistant-llm-v2-answer.mjs')
  const facts = { total: 3, counts: { done: 0, progress: 2, waiting: 1 }, items: [{ title: '[테스트] 기아 견적', company: '기아', due: '2026-12-09', status: '진행 중' }],
    period: null, status: 'open', overdue: false, scope: 'team', person: null, companies: [], excludeCompanies: [], viewerName: '김지우', days: null }
  assert.deepEqual(phraseProblems('우리 팀 미완료 업무는 3건이에요(진행 중 2, 대기 1).', facts, ['기아', 'KT']), [])
  assert.ok(phraseProblems('오늘 마감인 미완료 업무가 3건 있어요.', facts, ['기아', 'KT']).includes('조회하지 않은 기간을 말함'))
  assert.ok(phraseProblems('KT 미완료 업무는 3건이에요.', facts, ['기아', 'KT']).some(p => p.includes('KT')))
  assert.ok(phraseProblems('미완료 업务는 3건이에요.', facts, []).includes('한자·중국어 섞임'))
})

// 앞 턴 기간에 기댄 말·이어 묻는 말(2026-12-10, rep30 R1-061·R2-064)
test('anchored period words shift the previous range, and follow-ups without a period keep it', async () => {
  const { canonicalPeriod, periodEvidenceDoubts } = await import('./assistant-canonical.mjs')
  const today = '2026-12-04'
  const week = { period: '2026-11-16~2026-11-22', action: 'report' }
  const day = { period: '2026-11-27~2026-11-27', action: 'meeting' }
  const at = (r, context, question = '') => canonicalPeriod({ period: 'none', ...r }, { today, context, question }).range
  assert.deepEqual(at({ action: 'report', period_text: '한 주 전에도', period: 'last_week' }, week), { start: '2026-11-09', end: '2026-11-15' })
  assert.deepEqual(at({ action: 'meeting', period_text: '그 전날' }, day), { start: '2026-11-26', end: '2026-11-26' })
  assert.deepEqual(at({ action: 'meeting', period_text: '다음 날' }, day), { start: '2026-11-28', end: '2026-11-28' })
  assert.deepEqual(at({ action: 'report' }, week, '그럼 미제출자는 이름으로'), { start: '2026-11-16', end: '2026-11-22' })
  // 이전 기간이 없거나, 오늘 기준 말이거나, 이어 묻는 말이 아니거나, 업무 목록이면 그대로
  assert.equal(at({ action: 'report', period_text: '한 주 전', period: 'last_week' }, null).start, '2026-11-23')
  assert.deepEqual(at({ action: 'report', period_text: '다음 주', period: 'next_week' }, week), { start: '2026-12-07', end: '2026-12-13' })
  assert.equal(at({ action: 'report' }, week, '우리 팀 미제출자 알려줘'), null)
  assert.equal(at({ action: 'work' }, { ...week, action: 'work' }, '그럼 진행 중인 거'), null)
  assert.deepEqual(periodEvidenceDoubts([{ action: 'report', period: 'last_week', period_text: '한 주 전' }], '한 주 전에도 그 팀에서 안 낸 사람 있었어?', today, true), [])
})

// 범위 근거(2026-12-10): 질문에 회사·전체·부서별 같은 말이 없으면 모델이 고른 ‘회사 전체’는 기본 범위(우리 팀)로 둔다
test('company scope without a company-wide word in the question falls back to my team', async () => {
  fakeOllama([req({ action: 'meeting', scope: 'company', approval: 'PENDING', output: 'count' })])
  await ask('결재 대기 회의록 몇 건이야?', { arch: true })
  fakeOllama([req({ action: 'meeting', scope: 'company', approval: 'PENDING', output: 'count' })])
  await ask('회사 전체 결재 대기 회의록 몇 건이야?', { arch: true })
  assert.deepEqual(meetingCalls.map(call => [call.plan.scope, call.plan.filters.team]), [['team', '우리팀'], ['company', null]])
})

test('질문에 적힌 부서 이름은 모델이 비운 부서 칸을 채운다(우리 팀·이미 적은 부서는 그대로)', async () => {
  const { groundTeams, mentionedTeams } = await import('./assistant-llm-v2-answer.mjs')
  const names = ['평가검증팀', '경영지원팀', '기업부설연구소', '기술영업 1팀', '기술영업팀(서울지사)']
  const base = { action: 'org', scope: 'my_team', team: '', keyword: '' }
  assert.deepEqual(mentionedTeams(names, '기업부설연구소랑 경영지원팀은 각각 몇 분이에요?'), ['기업부설연구소', '경영지원팀'])
  assert.deepEqual(mentionedTeams(names, '기술영업1팀 업무'), ['기술영업 1팀'])
  const two = groundTeams([base, base], names, '기업부설연구소랑 경영지원팀은 각각 몇 분이에요?', '평가검증팀')
  assert.deepEqual(two.map(r => r.team), ['기업부설연구소', '경영지원팀'])
  const one = groundTeams([{ ...base, keyword: '기업부설연구소' }], names, '기업부설연구소에는 누가 일해요', '평가검증팀')
  assert.equal(one[0].team, '기업부설연구소'); assert.equal(one[0].keyword, '')
  const own = [{ ...base, action: 'report' }]
  assert.equal(groundTeams(own, names, '평가검증팀 11월 23일 주차 업무보고 안 올린 사람', '평가검증팀'), own)
  const set = [{ ...base, team: '경영지원팀' }, base]
  assert.deepEqual(groundTeams(set, names, '경영지원팀이랑 기업부설연구소 인원', '평가검증팀').map(r => r.team), ['경영지원팀', '기업부설연구소'])
  const many = [base]
  assert.equal(groundTeams(many, names, '경영지원팀이랑 기업부설연구소 인원 합쳐서', '평가검증팀'), many)
})

test('두 해석이 다르면 경고 대신 두 번째 해석을 ‘○○ 보기’ 버튼으로 붙이고, 누르면 모델 없이 그 조건으로 조회한다(2026-12-11)', async () => {
  const meeting = { action: 'meeting', output: 'count' }
  const seen = fakeOllama([req({ ...meeting, approval: 'PENDING' })], [req({ ...meeting, approval: 'DRAFT' })])
  const first = await ask('결재 안 끝난 회의록 몇 건이야?', { arch: true })
  assert.equal(first.decision, 'answered')
  assert.ok(!(first.data.warnings ?? []).some(w => /다르게 이해할 수도/u.test(w)))
  assert.deepEqual(first.data.followups, ['초안 보기'])
  assert.match(first.data.answer, /혹시 다른 뜻이었나요\? 아래 ‘초안 보기’ 버튼/u)
  assert.equal(first.data.turnV2.alternative.label, '초안 보기')
  const calls = seen.length
  const picked = await ask('초안 보기', { arch: true, turnV2: first.data.turnV2 })
  assert.equal(seen.length, calls)
  assert.equal(picked.decision, 'answered')
  assert.equal(meetingCalls.at(-1).plan.filters.approvalStatus, 'draft')
})

test('두 해석이 같은 조회가 되면 버튼도 경고도 없다', async () => {
  fakeOllama([req({ action: 'meeting', output: 'count', approval: 'PENDING' })])
  const { data, decision } = await ask('결재 대기 회의록 몇 건이야?', { arch: true })
  assert.equal(decision, 'answered')
  assert.equal(data.followups, undefined)
  assert.equal(data.turnV2.alternative, undefined)
})
