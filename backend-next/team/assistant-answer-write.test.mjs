import test from 'node:test'
import assert from 'node:assert/strict'
import { writtenProblems, writeInput } from './assistant-answer-write.mjs'
import { workFacts } from './assistant-facts.mjs'

const today = '2026-12-04'
const plan = filters => ({ version: 1, domain: 'work', intent: 'list', scope: 'team', filters: { team: '우리팀', person: null, keyword: null, excludeKeywords: [], status: 'open', overdue: false, period: { start: '2026-11-30', end: '2026-12-06', field: 'due' }, ...filters } })
const source = (title, company, owner, due, status) => ({ title, context: '평가검증팀', excerpt: `${company} · 담당자 ${owner} · 기간 2026-11-20 ~ ${due} · ${status}` })
const result = { sources: [source('견적서 검토', 'KT', '강도윤', '2026-12-05', '진행 중'), source('계약 갱신', '네이버', '한지민', '2026-12-06', '대기')] }
const names = { companies: ['KT', '네이버', '삼성전자'], people: ['강도윤', '한지민', '김서연'], viewer: '한지민' }
const facts = (filters = {}, r = result) => workFacts(plan(filters), r, { today })

test('사실대로 쓴 답(조건·건수 모두)은 통과', () => {
  assert.deepEqual(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이에요(진행 중 1건, 대기 1건). 가장 가까운 건 ‘견적서 검토’(마감 12월 5일)입니다.', facts(), names), [])
})

test('상대 기간 말은 가리키는 날짜가 조회 기간과 같을 때만 날짜 대신 인정', () => {
  assert.deepEqual(writtenProblems('우리 팀에서 이번 주 마감인 미완료 업무는 2건입니다.', facts(), names), [])
  assert.ok(writtenProblems('우리 팀에서 다음 주 마감인 미완료 업무는 2건입니다.', facts(), names).some(p => p.includes('11월 30일')))
})

test('조건 빠짐: 상태·기간·제외 업체·담당자', () => {
  assert.ok(writtenProblems('우리 팀 11월 30일~12월 6일 마감 업무는 2건입니다.', facts(), names).some(p => p.includes('미완료')))
  assert.ok(writtenProblems('우리 팀 미완료 업무는 2건입니다.', facts(), names).some(p => p.includes('11월 30일')))
  const ex = facts({ excludeCompanies: ['삼성전자'] })
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이에요.', ex, names).some(p => p.includes('제외')))
  assert.deepEqual(writtenProblems('삼성전자를 제외한 우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이에요.', ex, names), [])
  const person = facts({ person: '강도윤' })
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이에요.', person, names).some(p => p.includes('강도윤')))
})

test('지어냄: 숫자·업체·사람·기간 말·판단 말', () => {
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 3건이에요.', facts(), names).some(p => p.includes('건수') || p.includes('숫자')))
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이고 삼성전자 건은 없어요.', facts(), names).some(p => p.includes('삼성전자')))
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이고 김서연님이 맡았어요.', facts(), names).some(p => p.includes('김서연')))
  assert.ok(writtenProblems('우리 팀의 11월 30일~12월 6일 마감 미완료 업무는 2건이에요. 강도윤님이 성실하게 진행 중입니다.', facts(), names).some(p => p.includes('판단')))
  const noRange = facts({ period: null, status: 'all' })
  assert.ok(writtenProblems('우리 팀의 모든 상태 업무는 2건이고 오늘 마감은 없어요.', noRange, names).some(p => p.includes('기간')))
  assert.ok(writtenProblems('우리 팀의 모든 상태 업무는 2건입니다. 總 2건.', noRange, names).some(p => p.includes('한자')))
})

test('0건 답은 찾지 못했다고 밝히면 통과, 건수 없이 넘어가면 탈락', () => {
  const none = facts({}, { sources: [] })
  assert.deepEqual(writtenProblems('우리 팀에 11월 30일~12월 6일 마감 미완료 업무는 없습니다(0건).', none, names), [])
  assert.ok(writtenProblems('우리 팀 11월 30일~12월 6일 마감 미완료 업무를 확인했습니다.', none, names).some(p => p.includes('건수')))
})

test('LLM 입력은 조건 표시 한 줄과 결과(보인 업무 최대 5개)만', () => {
  const input = writeInput('이번 주 남은 거?', facts())
  assert.equal(input.조건, '우리 팀 · 11월 30일~12월 6일 마감 · 미완료(진행 중·대기)')
  assert.equal(input.결과.전체, 2); assert.equal(input.결과.업무.length, 2)
})

test('업무 순서는 사실(마감 이른 순): 반대 방향 최상급은 탈락, 보인 업무의 마감일은 기간 말로 보지 않음', () => {
  const noRange = facts({ period: null })
  assert.equal(noRange.result.items[0].title, '견적서 검토')
  assert.deepEqual(writtenProblems('우리 팀의 미완료 업무는 2건이에요. 가장 이른 마감은 ‘견적서 검토’(마감 12월 5일)입니다.', noRange, names), [])
  assert.ok(writtenProblems('우리 팀의 미완료 업무는 2건이에요. 가장 최근 마감은 ‘견적서 검토’입니다.', noRange, names).some(p => p.includes('순서')))
})

test('끝 쪽 달을 줄인 범위(12월 1일부터 10일까지)는 날짜로 계산해 같으면 인정', () => {
  const f = facts({ period: { start: '2026-12-01', end: '2026-12-10', field: 'due' } })
  assert.deepEqual(writtenProblems('우리 팀의 12월 1일부터 10일까지 마감 미완료 업무는 2건이에요.', f, names), [])
  assert.ok(writtenProblems('우리 팀의 12월 1일부터 11일까지 마감 미완료 업무는 2건이에요.', f, names).some(p => p.includes('12월 1일~12월 10일')))
})

test('사용자 결정: 뜻이 바뀌지 않는 기본값(우리 팀·모든 상태)은 생략해도 통과, 본인 담당은 밝힌다(Codex 감사 후 정정)', () => {
  const all = facts({ status: 'all' })
  assert.deepEqual(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요.', all, names), [])
  // 조회 결과는 조건과 맞아야 한다(진행 중 조건이면 결과도 진행 중)
  const progressOnly = { sources: [source('견적서 검토', 'KT', '한지민', '2026-12-05', '진행 중'), source('계약 갱신', '네이버', '한지민', '2026-12-06', '진행 중')] }
  const mine = facts({ person: '한지민 (평가검증팀)', status: 'progress', period: null }, progressOnly)
  assert.ok(writtenProblems('진행 중인 업무는 2건입니다.', mine, names).some(p => p.includes('한지민')))
  assert.deepEqual(writtenProblems('한지민님 담당 진행 중인 업무는 2건입니다.', mine, names), [])
  // 다른 사람 담당·특정 상태·다른 팀은 꼭 밝힌다
  assert.ok(writtenProblems('진행 중인 업무는 2건입니다.', facts({ person: '강도윤', status: 'progress', period: null }, progressOnly), names).some(p => p.includes('강도윤')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요.', facts({ status: 'waiting' }), names).some(p => p.includes('대기')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 모든 상태 업무는 2건이에요.', workFacts(plan({ team: '영업팀', status: 'all' }), result, { today }), names).some(p => p.includes('영업팀')))
})

test('기한 초과에 딸린 미완료는 생략 가능, 기한 초과 자체는 꼭', () => {
  const late = facts({ overdue: true, period: null })
  assert.deepEqual(writtenProblems('기한이 지난 업무는 2건이에요.', late, names), [])
  assert.ok(writtenProblems('남은 업무는 2건이에요.', late, names).some(p => p.includes('기한 초과')))
})

test('날짜 기준 말은 같은 뜻 표현(완료한·끝낸)도 인정', () => {
  const done = facts({ status: 'done', period: { start: '2026-11-01', end: '2026-11-30', field: 'completed' } })
  assert.deepEqual(writtenProblems('11월 1일~11월 30일에 끝낸 업무는 2건이에요.', done, names), [])
})

test('상태별 건수 왜곡: 상태 말 뒤 건수가 그 상태 건수와 다르면 탈락', () => {
  const all = facts({ status: 'all', period: null })
  assert.ok(writtenProblems('‘현장 지원’ 업무 중 완료 기록은 2건이에요.', all, names).some(p => p.includes('상태별 건수')))
  assert.deepEqual(writtenProblems('업무는 2건이에요(진행 중 1건, 대기 1건, 완료 0건).', all, names), [])
  assert.deepEqual(writtenProblems('미완료(진행 중·대기) 업무는 2건이에요.', facts({ period: null }), names), [])
})

test('인용한 업무의 상태 왜곡, 마감 아닌 순서 말은 탈락', () => {
  const all = facts({ status: 'all', period: null })
  assert.ok(writtenProblems('업무는 2건이에요. ‘계약 갱신’은 아직 진행 중입니다.', all, names).some(p => p.includes('계약 갱신')))
  assert.deepEqual(writtenProblems('업무는 2건이에요. ‘계약 갱신’은 대기 중입니다.', all, names), [])
  assert.ok(writtenProblems('업무는 2건이에요. 가장 먼저 완료된 업무는 ‘견적서 검토’입니다.', all, names).some(p => p.includes('완료·시작')))
})

test('최상급 뒤 업무는 순서상 맨 앞이어야, 완료일·자리 표시 글자는 사실에 없음', () => {
  const all = facts({ status: 'all', period: null })
  assert.deepEqual(writtenProblems('업무는 2건이에요. 가장 가까운 마감은 ‘[평가] 견적서 검토’입니다.', all, names), [])
  assert.ok(writtenProblems('업무는 2건이에요. 가장 가까운 마감은 ‘계약 갱신’입니다.', all, names).some(p => p.includes('맨 앞')))
  assert.ok(writtenProblems('업무는 2건이에요. ‘견적서 검토’의 완료일은 2026-12-05입니다.', all, names).some(p => p.includes('완료일')))
  assert.ok(writtenProblems('업무는 2건(N건)이에요.', all, names).some(p => p.includes('자리 표시')))
})

test('명백한 사실 왜곡(2026-12-07): 결과가 있는데 없다고 함·포함/제외 뒤바꿈·다른 업무 날짜·없는 역할', () => {
  const all = facts({ status: 'all' })
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 찾지 못했어요(2건).', all, names).some(p => p.includes('없다고')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요. ‘견적서 검토’(12월 6일 마감)가 있어요.', all, names).some(p => p.includes('다른 날짜')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요. ‘견적서 검토’는 한지민님이 작성했어요.', all, names).some(p => p.includes('역할')))
  const exc = facts({ status: 'all', companies: ['KT'], excludeCompanies: ['네이버'] })
  assert.ok(writtenProblems('네이버 제외, KT 관련 11월 30일~12월 6일 마감 업무는 2건이에요.', exc, names).every(p => !p.includes('뒤바꿔')))
  assert.ok(writtenProblems('KT 제외, 네이버 관련 11월 30일~12월 6일 마감 업무는 2건이에요.', exc, names).some(p => p.includes('뒤바꿔')))
})

test('숫자 형식 날짜(2026-12-06)도 업무와 묶어 확인, ‘작성한’ 역할도 탈락, 업무 이름 속 ‘작성’은 통과', () => {
  const all = facts({ status: 'all' })
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요. ‘견적서 검토’(마감 2026-12-06)가 있어요.', all, names).some(p => p.includes('다른 날짜')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요. ‘견적서 검토’(마감 2026-12-05)가 있어요.', all, names).every(p => !p.includes('다른 날짜')))
  assert.ok(writtenProblems('강도윤님이 작성한 11월 30일~12월 6일 마감 업무는 2건이에요.', all, names).some(p => p.includes('역할')))
  const titled = { sources: [source('제안서 작성', 'KT', '강도윤', '2026-12-05', '진행 중'), source('계약 갱신', '네이버', '한지민', '2026-12-06', '대기')] }
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 업무는 2건이에요. ‘제안서 작성’(마감 12월 5일)이 있어요.', facts({ status: 'all' }, titled), names).every(p => !p.includes('역할')))
})

test('최상급 문장의 첫 날짜는 순서상 맨 앞 업무의 마감(같은 이름 업무가 여럿이어도)', () => {
  const dup = { sources: [source('견적서 검토', 'KT', '강도윤', '2026-12-01', '진행 중'), source('견적서 검토', 'KT', '강도윤', '2026-12-06', '진행 중')] }
  const f = facts({ status: 'progress' }, dup)
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 진행 중인 업무는 2건이에요. 가장 가까운 마감은 ‘견적서 검토’(마감 12월 6일)입니다.', f, names).some(p => p.includes('최상급 문장의 날짜')))
  assert.ok(writtenProblems('11월 30일~12월 6일 마감 진행 중인 업무는 2건이에요. 가장 가까운 마감은 ‘견적서 검토’(마감 12월 1일)입니다.', f, names).every(p => !p.includes('최상급')))
})
