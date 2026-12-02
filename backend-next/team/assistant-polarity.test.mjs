import assert from 'node:assert/strict'
import test from 'node:test'
import { exclusionClauses } from './assistant-agent.mjs'
import { polarityCheck, polarityGuard, repairPolarity } from './assistant-polarity.mjs'

test('공통 부정 연산자: 아닌·아니라·외에도 제외 절이다(“외에도”는 포함)', () => {
  const phrases = q => exclusionClauses(q).map(c => c.phrase)
  assert.deepEqual(phrases('우리 팀 업무 중 KT 아닌 것만 보여줘'), ['KT'])
  assert.deepEqual(phrases('현대오토에버가 아니라 KT 업무 보여줘'), ['현대오토에버'])
  assert.deepEqual(phrases('포스코DX 외에 다른 업체 업무'), ['포스코DX'])
  assert.deepEqual(phrases('KT 외에도 SK텔레콤 업무까지'), [])
  assert.deepEqual(phrases('우리 팀에서 진행 중이 아닌 업무'), ['진행 중'])
})

test('극성 충돌: 부정한 대상이 긍정 조건으로 들어가면 종류별로 고치거나 막는다', () => {
  const kinds = (q, f) => polarityCheck(q, f).conflicts.map(c => [c.type, c.repairable])
  assert.deepEqual(kinds('KT 아닌 업무', { status: 'all', keyword: 'KT' }), [['keyword', true]])
  assert.deepEqual(kinds('KT 아닌 업무', { status: 'all', companies: ['KT'] }), [['company', true]])
  assert.deepEqual(kinds('이민준 말고 다른 사람 업무', { status: 'all', person: '이민준 (솔루션개발 2팀)' }), [['person', false]])
  assert.deepEqual(kinds('이번 주 마감 아닌 것', { status: 'all', period: { key: 'thisWeek' } }), [['period', false]])
  assert.deepEqual(kinds('지연된 거 빼고 미완료 업무', { status: 'open', overdue: true }), [['deadline', true]])
  assert.deepEqual(kinds('완료된 거 말고 업무 전부', { status: 'all' }), [['status', true]])
  assert.deepEqual(kinds('KT 업무 중에 완료 안 된 것', { status: 'done' }), [['status', true]])
  // 반대 방향: 긍정으로 말한 상태가 계획에서 빠졌다.
  assert.deepEqual(kinds('SK텔레콤 빼고 진행 업무', { status: { include: ['done', 'waiting'] }, excludeCompanies: ['SK텔레콤'] }), [['statusDropped', true]])
  // 반영된 부정·관련 없는 말은 충돌이 아니다.
  assert.deepEqual(kinds('KT 빼고 우리 팀 업무', { status: 'all', excludeCompanies: ['KT'] }), [])
  assert.deepEqual(kinds('완료된 거 말고 업무', { status: 'open' }), [])
  assert.deepEqual(kinds('우리 팀 진행 상황 알려줘', { status: 'all' }), [])
})

test('극성 수리: 업체·검색어는 제외로, 기한 초과는 기한 미도래로, 상태는 여집합으로', () => {
  const f = { status: 'all', keyword: 'KT', overdue: true }
  const fixed = repairPolarity(f, polarityCheck('KT 아닌 것 중 지연된 거 말고', f).conflicts)
  assert.equal(fixed.keyword, null)
  assert.deepEqual(fixed.excludeKeywords, ['KT'])
  assert.equal(fixed.overdue, false)
  assert.equal(fixed.notOverdue, true)
  assert.equal(repairPolarity({ status: 'done' }, polarityCheck('완료 안 된 것', { status: 'done' }).conflicts).status, 'open')
  assert.equal(repairPolarity({ status: 'all', person: '이민준' }, polarityCheck('이민준 말고', { status: 'all', person: '이민준' }).conflicts), null)
})

test('최종 안전장치: 남은 충돌은 확정 답을 막고, 반영 못한 부정은 밝힌다', () => {
  const blocked = polarityGuard('이민준 말고 다른 사람 업무', { kind: 'assignment', answer: '이민준님의 업무는 5건입니다.', sources: [{}], plan: { filters: { status: 'all', person: '이민준' } }, verification: { status: 'verified', checks: [] } })
  assert.equal(blocked.kind, 'help')
  assert.equal(blocked.sources.length, 0)
  assert.equal(blocked.verification, undefined)
  assert.match(blocked.answer, /담당자 제외 조건은 아직 지원하지 않습니다/u)
  const noted = polarityGuard('대시보드 아닌 것', { kind: 'assignment', answer: '전체 업무는 83건입니다.', sources: [], plan: { filters: { status: 'all' } }, verification: { status: 'verified', checks: [] } })
  assert.equal(noted.verification.status, 'partial')
  assert.deepEqual(noted.coverage, { status: 'unmet', missing: ['‘대시보드’ 제외'] })
  const fine = { kind: 'assignment', answer: 'x', sources: [], plan: { filters: { status: 'all', excludeCompanies: ['KT'] } } }
  assert.equal(polarityGuard('KT 빼고', fine), fine)
})

test('조건 해제("업체 조건 빼고")는 대상 제외가 아니다: 조건이 비었으면 반영, 남아 있으면 막는다', async () => {
  const { conditionRemoval } = await import('./assistant-polarity.mjs')
  assert.deepEqual(conditionRemoval('업체 조건'), ['company'])
  assert.deepEqual(conditionRemoval('기간 기준은'), ['period'])
  assert.equal(conditionRemoval('KT'), null)
  assert.equal(conditionRemoval('완료된 거'), null)
  const q = '업체 조건 빼고 우리 팀 대기 업무 보여줘'
  assert.deepEqual(polarityCheck(q, { status: 'waiting', team: '우리팀', keyword: null }), { conflicts: [], unreflected: [] })
  assert.deepEqual(polarityCheck(q, { status: 'waiting', team: '우리팀', keyword: '포스코DX' }).conflicts.map(c => c.type), ['removalDropped'])
  const guarded = polarityGuard(q, { kind: 'assignment', answer: '대기 6건', plan: { filters: { status: 'waiting', team: '우리팀', keyword: null } }, verification: { status: 'verified' } })
  assert.equal(guarded.answer, '대기 6건')
  assert.equal(guarded.verification.status, 'verified')
})

test('조건 해제 경계: ‘조건’ 바로 앞의 조건 이름만 지운다(소유격 수식어의 담당자는 유지)', async () => {
  const { conditionRemoval } = await import('./assistant-polarity.mjs')
  const { removalOps } = await import('./assistant-frame.mjs')
  assert.deepEqual(conditionRemoval('그 담당자의 업체 조건'), ['company'])
  assert.deepEqual(conditionRemoval('업체와 날짜 조건'), ['company', 'period'].reverse())
  assert.deepEqual(removalOps('그 담당자의 업체 조건을 빼고 미완료 업무를 알려줘.'), ['keyword'])
  assert.deepEqual(removalOps('업체와 날짜 조건을 빼고 그 담당자의 대기 업무만 보여줘.'), ['period', 'keyword'])
  assert.deepEqual(removalOps('업체 및 기간 조건 없애줘'), ['period', 'keyword'])
  assert.deepEqual(removalOps('담당자 조건 풀어줘'), ['name'])
  // 담당자를 유지한 계획은 막지 않는다.
  assert.deepEqual(polarityCheck('그 담당자의 업체 조건을 빼고 미완료 업무를 알려줘.', { status: 'open', person: '박서연 (솔루션개발 2팀)', keyword: null }).conflicts, [])
})
