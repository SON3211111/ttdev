import test from 'node:test'
import assert from 'node:assert/strict'
import { agentTools, decideToolJudgment, exclusionClauses, nluToolCandidates, summaryFacts, mentionedCompanies, planQuestion, resolvePendingReply, validateAgentState, verifyCandidate, withoutExclusions, workLead } from './assistant-agent.mjs'
import { analyzeWorkRequests as analyzeRequest, verifyWorkRequests } from './assistant-request-analysis.mjs'

test('요청별 출력과 기한을 보존하고 단일 마감 계획으로 전체 건수를 대체하지 않는다', () => {
  const { workRequests } = analyzeRequest('우리 부서 미완료 업무가 몇 건인지 알려주고, 그중 오늘까지 마감할 업무도 따로 정리해 줘.', { today: '2026-12-01' })
  assert.deepEqual(workRequests.map(part => [part.output, part.team, part.status, part.period?.field]), [
    ['count', '우리팀', 'open', undefined], ['list', '우리팀', 'open', 'due'],
  ])
  assert.equal(verifyWorkRequests(workRequests, []).length, 2)
  const plan = part => ({ domain: 'work', scope: 'team', intent: part.output,
    filters: { team: part.team, person: part.person, status: part.status, period: part.period } })
  assert.deepEqual(verifyWorkRequests(workRequests, workRequests.map(plan)), [])
  assert.deepEqual(verifyWorkRequests(workRequests, [plan(workRequests[1])]), [0, 1])
})

test('업체 포함은 상태 제외와 별개의 근거를 가진다', () => {
  const { workRequests } = analyzeRequest('우리 팀 남은 업무 중 가온 건만 보고 싶고 착수하지 않은 업무는 빼줘.', { companies: ['가온'], today: '2026-12-01' })
  assert.deepEqual(workRequests[0].companies, ['가온'])
  assert.deepEqual(workRequests[0].excludeCompanies, [])
  assert.equal(workRequests[0].status, 'progress')
})

test('나열된 제외 상태를 업체 포함과 분리하고 하위 목록의 생략된 대상을 상속한다', () => {
  const today = '2026-12-01'
  const { workRequests } = analyzeRequest('우리 팀 가나다 관련 업무만 모아줘. 끝낸 일과 손도 못 댄 건 필요 없어.', { companies: ['가나다'], today })
  assert.equal(workRequests[0]?.status, 'progress')
  assert.deepEqual(workRequests[0]?.companies, ['가나다'])
  const subset = analyzeRequest('우리 부서 진행 중인 일 총 몇 개야? 그리고 그중 이번 달에 마감되는 것만 따로 보여줘.', { today }).workRequests
  assert.deepEqual(subset.map(part => [part.output, part.status, part.period?.field]), [['count', 'progress', undefined], ['list', 'progress', 'due']])
})

test('비교 기준과 대상의 순서를 보존하고 연도 경계에서 실제 기간과 대조한다', () => {
  const { workRequests } = analyzeRequest('한 달 전보다 두 달 전에 마친 업무가 많아?', { today: '2026-01-04' })
  assert.deepEqual(workRequests.map(part => [part.comparison, part.period.key, part.period.field]), [
    ['base', '2025-12', 'completed'], ['target', '2025-11', 'completed'],
  ])
})
import { resolveWorkScope } from './assistant-frame.mjs'
import { workPlanFromFilters } from './assistant-work-plan.mjs'
import { validateQueryPlan } from './assistant-query-plan.mjs'

// 테스트용 등록 업체 목록(실제 판정은 DB의 등록 업체 이름으로 한다). 특정 질문 문장이 아니라 구조(제외 절·업체 목록)를 검증한다.
const companies = ['KT', '포스코DX', '현대오토에버', 'SK텔레콤', '삼성전자', 'KTX솔루션']
const today = '2026-12-01'
const planOf = (filters, question = '') => workPlanFromFilters({ name: null, team: '우리팀', keyword: null, exclude: null, period: null, status: 'open', dateField: 'overlap', overdue: false, ...filters }, { question, today })

test('제외 절의 대상 구를 절 경계 뒤에서 연산자 앞까지 잡는다', () => {
  assert.deepEqual(exclusionClauses('우리 팀 업무 중 A사와 B사를 제외하면 몇 건이야').map(c => c.phrase), ['A사와 B사'])
  assert.deepEqual(exclusionClauses('A사 업무 빼고 우리 팀 미완료 업무').map(c => c.phrase), ['A사 업무'])
  assert.equal(withoutExclusions('내 업무 중 회사 공개 업무는 제외하고 밀린 업무'), '내 업무 중 밀린 업무')
  assert.deepEqual(exclusionClauses('이번 주 미완료 업무 알려줘'), [])
})

test('등록 업체는 토큰 경계로 찾고 언급 순서를 유지한다', () => {
  assert.deepEqual(mentionedCompanies('KT와 포스코DX를', companies), ['KT', '포스코DX'])
  assert.deepEqual(mentionedCompanies('KTX솔루션 업무', companies), ['KTX솔루션'])
  assert.deepEqual(mentionedCompanies('kt 업무', companies), ['KT'])
})

test('복수 업체 제외: 포함으로 뒤집힌 업체와 조사 붙은 제외 검색어를 업체 제외 배열로 고친다', () => {
  const request = analyzeRequest('우리 팀에서 진행 중인 업무 중 KT와 포스코DX를 제외하면 몇 건이 남아?', { companies })
  assert.deepEqual(request.excludedCompanies, ['KT', '포스코DX'])
  const wrong = planOf({ keyword: 'KT', exclude: '포스코DX를', status: 'progress' })
  const verdict = verifyCandidate(request, { tool: 'work', plan: wrong })
  assert.equal(verdict.status, 'REPAIR')
  assert.deepEqual(verdict.issues.map(i => i.code).sort(), ['EXCLUSION_AS_KEYWORD', 'MISSING_EXCLUSION', 'POLARITY'])
  const fixed = validateQueryPlan(verdict.repair.plan)
  assert.deepEqual(fixed.filters.excludeCompanies, ['KT', '포스코DX'])
  assert.equal(fixed.filters.keyword, null)
  assert.deepEqual(fixed.filters.excludeKeywords, [])
  assert.equal(fixed.filters.status, 'progress')
  assert.equal(fixed.filters.team, '우리팀')
  // 이미 맞는 계획은 그대로 실행한다(불필요한 확인·복구 없음).
  assert.equal(verifyCandidate(request, { tool: 'work', plan: fixed }).status, 'EXECUTE')
})

test('범위 제외는 회사 전체 요청이 아니며 그 낱말을 검색어로 쓰지 않는다', () => {
  const question = '우리 팀에 배정된 내 업무 중 회사 공개 업무는 제외하고 밀린 업무를 알려줘'
  assert.equal(resolveWorkScope('none', question), 'none')
  assert.equal(resolveWorkScope('company', question), 'none')
  assert.equal(resolveWorkScope('none', '회사 전체 미완료 업무'), 'company')
  const request = analyzeRequest(question, { companies })
  assert.equal(request.companyScopeOnlyInExclusion, true)
  assert.equal(request.self, true)
  const wrong = planOf({ exclude: '공개', status: { include: ['done', 'progress'] }, overdue: true })
  const verdict = verifyCandidate(request, { tool: 'work', plan: wrong, viewerName: '이민준' })
  assert.deepEqual(verdict.issues.map(i => i.code), ['SCOPE_AS_KEYWORD', 'STATUS_CONTRADICTION', 'MISSING_SELF'])
  const fixed = validateQueryPlan(verdict.repair.plan)
  assert.deepEqual(fixed.filters.excludeKeywords, [])
  assert.equal(fixed.filters.status, 'open')
  assert.equal(fixed.filters.person, '이민준')
  assert.equal(fixed.filters.overdue, true)
})

test('날짜별 일정 요청과 담당자별 업무량 요청을 구분해 도구를 바로잡는다', () => {
  const byDate = analyzeRequest('이번 주 날짜별로 일정이 몰리는 날 알려줘', { companies })
  assert.deepEqual(verifyCandidate(byDate, { tool: 'work', plan: planOf({}) }).repair, { tool: 'schedule' })
  assert.deepEqual(verifyCandidate(byDate, { tool: 'workload' }).repair, { tool: 'schedule' })
  assert.equal(verifyCandidate(byDate, { tool: 'schedule' }).status, 'EXECUTE')
  const byPerson = analyzeRequest('우리 팀 업무량 분석해줘', { companies })
  assert.equal(verifyCandidate(byPerson, { tool: 'workload' }).status, 'EXECUTE')
  assert.deepEqual(verifyCandidate(byPerson, { tool: 'schedule' }).repair, { tool: 'workload' })
  const both = analyzeRequest('담당자별 업무량이랑 날짜별 일정 집중도 둘 다 알려줘', { companies })
  assert.deepEqual(verifyCandidate(both, { tool: 'work' }).repair, { tools: ['workload', 'schedule'] })
})

test('몰림의 기준이 없으면 한 가지 불확실성만 선택지로 묻는다', () => {
  const request = analyzeRequest('우리 팀에서 요즘 일이 너무 몰리는 것 같은데 정리해 줘', { companies })
  const verdict = verifyCandidate(request, { tool: 'work', plan: planOf({ status: 'all' }) })
  assert.equal(verdict.status, 'CLARIFY')
  assert.deepEqual(verdict.ask.options.map(o => o.id), ['person', 'date', 'both'])
  assert.ok(verdict.ask.options.every(o => o.tools.every(t => Object.hasOwn(agentTools, t))))
})

test('결재 상태를 지원하지 않는 도구는 지원하는 도구로 바꾼다', () => {
  const approved = analyzeRequest('승인된 회의록 요약해줘', { companies })
  assert.equal(approved.approval, 'APPROVED')
  assert.deepEqual(verifyCandidate(approved, { tool: 'approvals' }).repair, { tool: 'meetings' })
  assert.deepEqual(verifyCandidate(approved, { tool: 'meetingSearch' }).repair, { tool: 'meetings' })
  const pending = analyzeRequest('결재 대기 회의록 보여줘', { companies })
  assert.equal(verifyCandidate(pending, { tool: 'approvals' }).status, 'EXECUTE')
  assert.deepEqual(verifyCandidate(pending, { tool: 'meetings' }).repair, { tool: 'approvals' })
})

test('확인 질문의 짧은 답: 선택·서수·둘 다·거절·새 질문을 구분한다', () => {
  const state = { options: [{ id: 'person', text: '담당자별 업무 부담' }, { id: 'date', text: '날짜별 일정 집중도' }, { id: 'both', text: '둘 다 확인' }] }
  assert.equal(resolvePendingReply(state, '둘 다').option.id, 'both')
  assert.equal(resolvePendingReply(state, '응 둘 다 봐줘').option.id, 'both')
  assert.equal(resolvePendingReply(state, '첫 번째').option.id, 'person')
  assert.equal(resolvePendingReply(state, '날짜별로 봐줘').option.id, 'date')
  assert.equal(resolvePendingReply(state, '응').kind, 'unclear')
  assert.equal(resolvePendingReply(state, '아니').kind, 'decline')
  assert.equal(resolvePendingReply(state, '지난달 완료 업무 몇 건이야?').kind, 'new')
  assert.equal(resolvePendingReply(state, '', 'date').option.id, 'date')
  const confirm = { options: [{ id: 'yes', text: '네, 이대로 조회' }, { id: 'edit', text: '아니요, 조건을 수정할게요' }] }
  assert.equal(resolvePendingReply(confirm, '응 둘 다 빼줘').option.id, 'yes')
  assert.equal(resolvePendingReply(confirm, '아니요').kind, 'decline')
})

test('클라이언트가 보낸 확인 상태는 등록 도구와 허용 값만 받아들인다', () => {
  assert.equal(validateAgentState({ v: 1, kind: 'tool', question: 'x', options: [{ id: 'a', text: 'A', tools: ['schedule'] }], scope: 'company' }).scope, 'company')
  assert.deepEqual(validateAgentState({ v: 1, kind: 'tool', question: 'x', options: [{ id: 'a', text: 'A', tools: ['dropTable', 'workload'] }] }).options[0].tools, ['workload'])
  assert.equal(validateAgentState({ v: 1, kind: 'tool', question: 'x', options: [{ id: 'A;1', text: 'A' }] }), null)
  assert.equal(validateAgentState({ v: 2, kind: 'tool', question: 'x', options: [] }), null)
  assert.equal(validateAgentState({ v: 1, kind: 'tool', question: 'x', options: [], scope: 'everyone' }).scope, null)
})

test('답변 첫 문장은 계획과 결과 수치만으로 만든다', () => {
  const plan = { filters: { team: '우리팀', excludeCompanies: ['KT', '포스코DX'], status: 'progress', companies: [] } }
  assert.equal(workLead(plan, { total: 8, byStatus: { progress: 8, waiting: 0, done: 0 } }, '솔루션개발 2팀'), '솔루션개발 2팀의 진행 중인 업무 중 KT와 포스코DX를 제외하면 8건이 남습니다.')
  assert.equal(workLead({ filters: { status: 'open', companies: [], excludeCompanies: [] } }, { total: 22, byStatus: { progress: 16, waiting: 6, done: 0 } }, '솔루션개발 2팀'),
    '솔루션개발 2팀의 미완료 업무는 22건입니다. 진행 중 16건, 대기 6건입니다.')
  assert.equal(workLead({ filters: { status: 'done', companies: [], excludeCompanies: [], period: { key: 'lastWeek', field: 'completed' } } }, { total: 3, byStatus: { done: 3 } }), '지난주 완료 업무는 3건입니다.')
  assert.match(planQuestion({ intent: 'count', filters: { status: 'progress', excludeCompanies: [], excludeKeywords: ['보안'] } }, '솔루션개발 2팀'), /‘보안’을 제외하고 건수를 셀까요\?$/u)
})

test('의미 재판단: LLM 단독 판단으로는 바꾸지 않고 두 번째 근거가 있을 때만 자동 재해석한다', () => {
  assert.equal(decideToolJudgment({ current: 'work', llm: 'work' }).action, 'keep')
  assert.equal(decideToolJudgment({ current: 'work', llm: 'unsure', planGap: true }).action, 'keep')
  assert.equal(decideToolJudgment({ current: 'work', llm: 'dropTable', planGap: true }).action, 'keep')
  assert.deepEqual(decideToolJudgment({ current: 'workload', llm: 'schedule', nluSupport: ['schedule'] }), { action: 'repair', tool: 'schedule', evidence: 'llm+nlu' })
  assert.deepEqual(decideToolJudgment({ current: 'work', llm: 'schedule', planGap: true }), { action: 'repair', tool: 'schedule', evidence: 'llm+gap' })
  // 계획에 빈틈이 없고 다른 근거도 없으면 묻는다(예: 1.5B가 "미완료 업무 알려줘"를 우선순위로 오판).
  assert.deepEqual(decideToolJudgment({ current: 'work', llm: 'priority' }), { action: 'ask', options: ['work', 'priority'] })
})

test('NLU 상위 후보를 등록 도구 후보로 바꾼다', () => {
  const heads = { domain: { label: 'work', p: 0.7, alternatives: [{ label: 'briefing', p: 0.2 }, { label: 'org', p: 0.01 }] },
    intent: { label: 'list', p: 0.6, alternatives: [{ label: 'priority', p: 0.3 }] } }
  assert.deepEqual(nluToolCandidates(heads).sort(), ['briefing', 'priority', 'work'])
})

test('요약 문장은 실행기 facts의 값만 쓴다', () => {
  const lines = summaryFacts('briefing', { overdue: 6, dueToday: 1, dueTodayTitles: ['A'], startToday: 0, dueTomorrow: 0, weekDone: 0, pendingApprovals: 0 })
  assert.deepEqual(lines, ['기한이 지난 업무가 6건 있습니다.', '오늘 마감은 1건입니다(A).', '내일 마감인 업무는 없습니다.', '이번 주에 완료한 업무는 0건입니다.'])
  assert.deepEqual(summaryFacts('briefing', null), [])
})

test('본인 업무 판별은 제일·내일 같은 붙여 쓴 낱말을 제외한다', () => {
  assert.equal(analyzeRequest('다음 주에 언제가 제일 바빠?').self, false)
  assert.equal(analyzeRequest('다음 주에 언제가 제일 바빠?').askFocus, true)
  assert.equal(analyzeRequest('내일 마감 업무').self, false)
  assert.equal(analyzeRequest('내 업무 알려줘').self, true)
})

test('확인 질문 뒤 "아니, ~"는 대기 계획을 고치는 후속 요청이고 선택지별 계획 상태를 검증한다', () => {
  const confirm = { options: [{ id: 'yes', text: '네, 이대로 조회' }, { id: 'edit', text: '아니요, 조건을 수정할게요' }] }
  assert.deepEqual(resolvePendingReply(confirm, '아니, KT만 빼줘'), { kind: 'revise', text: 'KT만 빼줘' })
  const state = validateAgentState({ v: 1, kind: 'plans', question: 'x', options: [{ id: 'out', text: 'A' }, { id: 'only', text: 'B' }], plans: { out: { version: 1 }, evil: { version: 1 } } })
  assert.deepEqual(Object.keys(state.plans), ['out'])
})
