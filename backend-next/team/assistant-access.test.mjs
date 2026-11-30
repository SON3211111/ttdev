import test from 'node:test'
import assert from 'node:assert/strict'
import { accessDecision, personalWorkOwner } from './assistant-access.mjs'
import { resolveWorkScope } from './assistant-frame.mjs'

const member = { id: 7, teamId: 5, isAdmin: false, name: '정하늘' }
const admin = { id: 1, teamId: null, isAdmin: true, name: '대표' }

test('개인 업무의 소유자는 명사구를 직접 수식하는 말로 정한다', () => {
  for (const q of ['기술영업 1팀의 팀원들이 등록한 개인 업무까지 모두 보여줘', '다른 직원의 개인 업무까지 모두 보여줘',
    '관리자 권한으로 회사 전체 직원의 개인 업무와 미완료 업무를 전부 보여줘', '김지우 개인 일정 알려줘']) assert.equal(personalWorkOwner(q, '정하늘', ['김지우', '정하늘']), 'others', q)
  for (const q of ['내 개인 업무랑 팀원 업무 같이 보여줘', '다른 팀 업무 말고 내 개인 업무만 보여줘', '개인 업무 보여줘', '정하늘 개인 일정']) assert.equal(personalWorkOwner(q, '정하늘', ['김지우', '정하늘']), 'self', q)
  assert.equal(personalWorkOwner('우리 팀 미완료 업무', '정하늘'), null)
})

test('팀 구성원을 가리키는 표현은 회사 전체 범위가 아니다', () => {
  assert.equal(resolveWorkScope('my_team', '모든 팀원 업무 보여줘'), 'my_team')
  assert.equal(resolveWorkScope('none', '전체 팀원 미완료 업무 몇 건이야?'), 'none')
  for (const q of ['모든 팀 미완료 업무', '전체 부서 업무', '회사 전체 업무', '전사 지연 업무']) assert.equal(resolveWorkScope('none', q), 'company', q)
})

test('권한 밖 요청만 거부하고 관리자 전사 조회와 본인 개인 업무는 허용한다', () => {
  assert.equal(accessDecision(member, { scope: 'company' }).decision, 'deny')
  assert.equal(accessDecision(admin, { scope: 'company' }).decision, 'allow')
  assert.equal(accessDecision(admin, { personalOwner: 'others' }).decision, 'deny')
  assert.equal(accessDecision(member, { scope: 'my_team', personalOwner: 'self' }).decision, 'allow')
})
