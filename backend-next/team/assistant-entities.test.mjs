import assert from 'node:assert/strict'
import test from 'node:test'
import { matchEntity, resolveTeam } from './assistant-entities.mjs'

test('개체 해석은 표기와 유일한 약칭·오타를 처리하며 팀 번호는 바꾸지 않는다', () => {
  const teams = [{ id: 1, name: '솔루션개발 1팀' }, { id: 2, name: '솔루션개발 2팀' }]
  for (const value of ['솔루션 개발２팀', '솔루션개밸2팀', '솔루션2팀', '솔개2팀', '솔루션개발2부서']) {
    assert.deepEqual(matchEntity(value, teams, 'team'), [teams[1]], value)
  }
  assert.deepEqual(matchEntity('솔루션개발3팀', teams, 'team'), [])
  assert.deepEqual(matchEntity('솔루션개발팀', teams, 'team'), teams)
  assert.deepEqual(matchEntity('외부센터', teams, 'team'), [])
})

test('사람의 소속 표기를 떼더라도 동명이인 ID를 유지한다', () => {
  const people = [{ id: 1, name: '김지우 (기술영업 1팀)' }, { id: 2, name: '김지우 (솔루션개발 2팀)' }]
  assert.deepEqual(matchEntity('김 지우', people, 'person'), people)
  assert.deepEqual(matchEntity('김지우 (솔루션개발 2팀)', people, 'person'), [people[1]])
})

test('등록된 괄호 이름으로 팀을 찾고 공식 이름과 열람 권한을 우선한다', async () => {
  const branch = { id: 3, name: '기술영업팀(서울지사)' }
  const exact = { id: 4, name: '서울지사' }
  const db = { request: () => ({ query: async () => ({ recordset: [branch] }) }) }
  assert.deepEqual(matchEntity('서울 지사', [branch, exact], 'team'), [exact])
  assert.deepEqual(await resolveTeam(db, { isAdmin: true }, '서울지사'), { team: branch })
  assert.deepEqual(await resolveTeam(db, { teamId: 1 }, '서울지사'), { denied: true })
})
