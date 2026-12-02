import test from 'node:test'
import assert from 'node:assert/strict'
import { clarificationTurn, effectiveStatus, mergeFollowup, removalOps, renumberTeam, resolveWorkScope, searchTarget, stateLock, stripCorrection, validateOverride, wholeAssigneeScope, workFiltersFromFrame, workTitleModifier } from './assistant-frame.mjs'

test('조건 없이 요청에서도 업체·날짜만 제거하고 이번 턴 담당자를 적용한다', () => {
  const removals = removalOps('업체와 날짜 조건 없이 그 담당자의 미완료 업무 보여줘')
  assert.deepEqual(removals, ['period', 'keyword'])
  const result = mergeFollowup({ team: '우리팀', status: 'open', period: 'lastWeek', companies: ['KT'] }, {}, { person: '검증담당자' }, null, removals)
  assert.equal(result.name, '검증담당자')
  assert.equal(result.period, null)
  assert.equal(result.companies, null)
  assert.equal(result.status, 'open')
  assert.equal(result.team, '우리팀')
})

test('담당자 전체 범위와 이전 범위 안 전체를 구분한다', () => {
  assert.equal(wholeAssigneeScope('해당 담당자의 미완료 업무 전체를 알려줘.'), true)
  assert.equal(wholeAssigneeScope('그 담당자가 맡은 미완료 일을 모두 알려줘.'), true)
  assert.equal(wholeAssigneeScope('그중 해당 담당자의 미완료 업무 전체를 알려줘.'), false)
  assert.equal(wholeAssigneeScope('해당 담당자의 미완료 업무 전체 중 어제 마감인 것만 알려줘.'), false)
})

const head = (label, p = 0.95, alternatives = []) => ({ label, p, alternatives, probs: [] })
const nlu = (over = {}, spans = []) => ({ spans, heads: { domain: head('work'), intent: head('list'), status: head('none'), overdue: head(0), scope: head('none'),
  date_field: head('none'), group_by: head('none'), dialogue: head('new'), has_target: head(0), ...over } })
const frame = over => ({ domain: 'work', intent: 'list', status: 'none', overdue: 0, scope: 'none', date_field: 'none', group_by: 'none', target: null, ...over })

test('업무 조회는 제목 수식어와 문장 중간의 잔여 표현을 구분한다', () => {
  assert.equal(workTitleModifier('이번 달 대시보드 일만 보여줘', ['대시보드']), '대시보드')
  assert.equal(workTitleModifier('SK텔레콤 현장 지원 업무에서 담당자가 해야 할 일을 설명해 줘.', ['현장', '지원']), '현장 지원')
  assert.equal(workTitleModifier('마감 날짜가 지났는데 여전히 처리하지 못한 일들이 있어?', ['날짜', '여전히']), null)
})

test('전체 업무는 전사 팀 업무로 한정하지 않고, 명시한 전사 범위만 적용한다', () => {
  assert.equal(resolveWorkScope('company', '전체 업무를 알려줘'), 'none')
  assert.equal(resolveWorkScope('company', '모든 업무 목록 보여줘'), 'none')
  assert.equal(resolveWorkScope('my_team', '전사 업무 목록 보여줘'), 'company')
  assert.equal(resolveWorkScope('company', '전체 업무를 알려줘', 'company'), 'company')
})

test('명시적인 미완료 표현에서 완료를 부분 일치시키지 않는다', () => {
  assert.equal(stateLock('미완료 업무 건수'), 'open')
  assert.equal(stateLock('안 끝난 업무 보여줘'), 'open')
  assert.equal(stateLock('아직 완료되지 않은 업무'), 'open')
  assert.equal(stateLock('완료되지 못한 건'), 'open')
  assert.equal(stateLock('완료된 업무'), 'done')
  assert.equal(stateLock('아직 마치지 않은 업무 중 대기만'), 'waiting')
})

test('정책 기본값: 상태 미지정 목록은 완료 포함 전체, 우선순위는 미완료, 지연은 기한 초과', () => {
  assert.equal(effectiveStatus('none', 'list', 0), 'all')
  assert.equal(effectiveStatus('none', 'priority', 0), 'open')
  assert.equal(effectiveStatus('done', 'list', 1), 'overdue')
})

test('상태 집합은 실행기 status로 바뀌고 범위·대상은 결정론 조건이 우선한다', () => {
  const f = workFiltersFromFrame(frame({ status: 'done+waiting', scope: 'my_team', target: '삼성전자', date_field: 'due' }), { team: null, period: 'thisWeek' }, '이민준')
  assert.deepEqual(f.status, { include: ['done', 'waiting'] })
  assert.equal(f.team, '우리팀'); assert.equal(f.keyword, '삼성전자'); assert.equal(f.dateField, 'due'); assert.equal(f.period, 'thisWeek')
  assert.equal(workFiltersFromFrame(frame({ scope: 'my_team' }), { team: '기술영업 2팀' }, 'x').team, '기술영업 2팀')
  assert.equal(workFiltersFromFrame(frame({ scope: 'self' }), {}, '이민준').name, '이민준')
})

test('후속 발화: 기간은 유지하고 범위만 바꾸며, 제외는 이전 상태 집합과 교집합', () => {
  const previous = { name: null, team: '기술영업 1팀', keyword: null, exclude: null, period: 'thisWeek', status: 'all', dateField: 'overlap' }
  const company = mergeFollowup(previous, frame({ scope: 'company' }), {}, 'x')
  assert.equal(company.team, '회사 전체'); assert.equal(company.period, 'thisWeek'); assert.equal(company.status, 'all')
  const open = mergeFollowup(previous, frame({ status: 'open' }), {}, 'x')
  assert.equal(open.status, 'open'); assert.equal(open.team, '기술영업 1팀')
  const fromOpen = mergeFollowup({ ...previous, status: 'open' }, frame({ status: 'done+waiting' }), {}, 'x')
  assert.equal(fromOpen.status, 'waiting')
})

test('정정 표현 제거와 팀 번호 교체', () => {
  assert.equal(stripCorrection('아니 2팀 말한 거야'), '2팀')
  assert.equal(stripCorrection('아니, 지난달 기준으로'), '지난달 기준으로')
  assert.equal(renumberTeam('2팀', '기술영업 1팀'), '기술영업 2팀')
  assert.equal(renumberTeam('마케팅팀', '기술영업 1팀'), '마케팅팀')
})

test('팀 확인 답변에서 정정 서술어를 팀 이름과 분리한다', () => {
  assert.equal(stripCorrection('솔루션개발 2팀 말하는 거야.'), '솔루션개발 2팀')
  assert.equal(stripCorrection('기술영업 1팀을 말하는 거예요.'), '기술영업 1팀을')
})

test('확인 질문의 답은 대기 항목을 채워야 하고, 무관한 짧은 말은 새 질문으로 본다(I-02)', () => {
  const pending = { field: 'team', question: '아니 2팀 말한 거야' }
  assert.equal(clarificationTurn('완료한 건 빼줘', nlu({ status: head('open') }), pending, {}), 'new')
  assert.equal(clarificationTurn('기술영업 2팀', nlu(), pending, { team: '기술영업 2팀' }), 'answer')
  assert.equal(clarificationTurn('솔개2팀 이번주 기한초과업무는 몇건이야?', nlu({ intent: head('count') }), { field: 'subject', question: '이번달에' }, { team: '솔개2팀' }), 'new')
  assert.equal(clarificationTurn('이번 주', nlu(), { field: 'period', question: 'x' }, { period: 'thisWeek' }), 'answer')
})

test('검색 대상: DB 사전 업체가 우선, 남은 문자열은 검색어가 되지 않는다', () => {
  assert.equal(searchTarget('SKT 업무', nlu(), ['KT']).company, null)
  assert.equal(searchTarget('KT와 관련된 업무', nlu(), ['KT']).company, 'KT')
  const t = searchTarget('삼성전자 쪽 일 어떻게 돌아가고 있어?', nlu({}, []), ['삼성전자', 'LG화학'])
  assert.equal(t.company, '삼성전자'); assert.equal(t.source, 'dictionary')
  const none = searchTarget('남은 일 몇 개야', nlu({}, []), ['삼성전자'])
  assert.equal(none.company, null); assert.equal(none.keyword, null)
  assert.equal(searchTarget('오픈AI와 관련된 업무가 있어?', nlu(), []).keyword, '오픈AI')
  assert.equal(searchTarget('테슬라 쪽 업무 있나 확인해줘', nlu(), []).keyword, '테슬라')
})

test('해석 수정 값은 허용 목록만 받는다(권한·실행기·SQL 필드 거부)', () => {
  assert.deepEqual(validateOverride({ status: 'done', scope: 'company' }), { status: 'done', scope: 'company' })
  assert.equal(validateOverride({ team: 3, sql: 'DROP TABLE x', allTeams: 1 }), null)
  assert.equal(validateOverride({ status: "done' OR 1=1 --" }), null)
  assert.deepEqual(validateOverride({ keyword: null }), { keyword: null })
  assert.equal(validateOverride({ keyword: 'a'.repeat(41) }), null)
})
