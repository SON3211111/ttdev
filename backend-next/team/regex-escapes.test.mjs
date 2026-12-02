// 정규식 역슬래시 누락 회귀(2026-12-02): 셸로 넣은 코드에서 \d·\s가 빠져 ‘d’·‘s’ 글자를 찾던 곳을 고치고 동작을 고정한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { answerNumbersFit } from './assistant-llm-path.mjs'
import { companyKey } from './assistant-work-definitions.mjs'
import { requirementSpec } from './assistant-requirements.mjs'

test('LLM 답 숫자 검사: 확인된 사실에 없는 숫자가 있으면 맞지 않는다', () => {
  const facts = [{ 전체건수: 22, 상태별: { progress: 16, waiting: 6 } }]
  assert.equal(answerNumbersFit('미완료 업무는 22건이고 진행 중 16건, 대기 6건입니다.', facts), true)
  assert.equal(answerNumbersFit('미완료 업무 6건이 있습니다.', facts), true) // 6은 사실 안의 숫자(대기 6건)
  assert.equal(answerNumbersFit('미완료 업무 7건이 있습니다.', facts), false) // 지어낸 숫자
  assert.equal(answerNumbersFit('미완료 업무가 있습니다.', facts), true)
  assert.equal(answerNumbersFit('dd 업무', facts), true) // 숫자가 아닌 글자 d는 숫자로 세지 않는다
})

test('업체 이름 비교는 공백·대소문자를 무시한다', () => {
  assert.equal(companyKey('LG CNS'), companyKey('LGCNS'))
  assert.equal(companyKey(' kt '), companyKey('KT'))
  assert.equal(companyKey('삼성 SDS'), '삼성sds')
  assert.notEqual(companyKey('KT'), companyKey('KTs'))
  assert.equal(companyKey('sss'), 'sss') // 글자 s를 지우지 않는다
})

test('‘마감 지난’은 띄어 써도 기한 초과 근거로 덮인다', () => {
  assert.deepEqual(requirementSpec('우리 팀 마감 지난 업무', '2026-12-02').unread, [])
  assert.deepEqual(requirementSpec('우리 팀 마감이 지난 업무', '2026-12-02').unread, [])
})

test('부분집합 후속 표현은 띄어 쓴 ‘그 중’·‘이 중’도 잡는다', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('./team-assistant.mjs', import.meta.url), 'utf8')
  const literal = source.match(/if \(\/(\^\(\?:그럼[^/]*)\/u\.test\(question\.trim\(\)\) && !\(await previousResult/u)?.[1]
  assert.ok(literal, '부분집합 후속 정규식을 찾지 못했다')
  const re = new RegExp(literal, 'u')
  for (const q of ['그중 대기는?', '그 중 대기는?', '이 중 KT만', '그럼 그중 기한 지난 건?', '거기서 포스코DX만']) assert.equal(re.test(q), true, q)
  assert.equal(re.test('그사이 바뀐 것'), false)
})

test('업무와 회의록을 함께 요청했는데 한쪽만 처리하면 확답하지 않고 빠진 요청을 밝힌다', async () => {
  const { applyCoverage, compoundWorkAndMeeting } = await import('./assistant-coverage.mjs')
  assert.equal(compoundWorkAndMeeting('우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘'), true)
  assert.equal(compoundWorkAndMeeting('결재 대기랑 승인된 회의록 보여줘'), false)
  assert.equal(compoundWorkAndMeeting('지난주 회의록 몇 건이야?'), false)
  const payload = { kind: 'assignment', answer: '솔루션개발 2팀의 지난주 미완료 업무는 4건입니다.', workSummary: { total: 4 },
    plan: { filters: { period: { start: '2026-11-23', end: '2026-11-30' } } }, verification: { status: 'verified', conditions: 'checked', checks: [] } }
  const out = applyCoverage('우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘', payload)
  assert.equal(out.verification.status, 'partial')
  assert.match(out.answer, /‘회의록 건수·목록’은 이 답에 포함하지 못했습니다/u)
  assert.match(out.answer, /기간 2026-11-23 ~ 2026-11-30을\(를\) 적용했습니다/u)
})
