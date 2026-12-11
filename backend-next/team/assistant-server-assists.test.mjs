// 서버 보조 규칙 스위치: 끄면 그 규칙이 돌지 않는다(e4 뒤 모델만으로 측정할 때 쓴다)
import test from 'node:test'
import assert from 'node:assert/strict'
import { SERVER_ASSISTS, assistOn } from './assistant-server-assists.mjs'
import { orgCall } from './assistant-llm-v2.mjs'
import { canonicalPeriod } from './assistant-canonical.mjs'

const withOff = (value, run) => { const before = process.env.ASSISTANT_ASSIST_OFF; process.env.ASSISTANT_ASSIST_OFF = value; try { return run() } finally { if (before === undefined) delete process.env.ASSISTANT_ASSIST_OFF; else process.env.ASSISTANT_ASSIST_OFF = before } }

test('기본은 모두 켜짐, 이름·all로 끈다', () => {
  for (const id of Object.keys(SERVER_ASSISTS)) assert.equal(withOff('', () => assistOn(id)), true, id)
  assert.equal(withOff('per-team, team-ground', () => assistOn('team-ground')), false)
  assert.equal(withOff('per-team', () => assistOn('team-ground')), true)
  assert.equal(withOff('all', () => assistOn('soon-due')), false)
})

test('부서별 인원 규칙을 끄면 모델 요청 그대로(우리 팀 명단)', () => {
  const r = { action: 'org', org_target: 'members', person: '', team: '' }
  assert.equal(withOff('', () => orgCall(r, '부서별 인원 알려줘').op), 'teams')
  assert.notEqual(withOff('per-team', () => orgCall(r, '부서별 인원 알려줘').op), 'teams')
})

test('후속 기간 잇기 규칙을 끄면 기간이 이어지지 않는다', () => {
  const ctx = { today: '2026-12-04', context: { action: 'report', period: '2026-11-23~2026-11-29' }, question: '그럼 미제출자는 이름으로' }
  const r = { action: 'report', period: 'none', period_text: '' }
  assert.equal(withOff('', () => canonicalPeriod(r, ctx).from), 'follow-up')
  assert.notEqual(withOff('follow-up-period', () => canonicalPeriod(r, ctx).from), 'follow-up')
})

test('부서별로 묶은 인원 요청(group_by=team)은 보조 규칙 없이도 부서 목록으로 답한다', async () => {
  const { orgCall, BASE_V2 } = await import('./assistant-llm-v2.mjs')
  const before = process.env.ASSISTANT_ASSIST_OFF
  process.env.ASSISTANT_ASSIST_OFF = 'per-team'
  try {
    assert.deepEqual(orgCall({ ...BASE_V2, action: 'org', org_target: 'members', output: 'count', group_by: 'team' }, '부서별 인원 알려줘'), { op: 'teams' })
    assert.equal(orgCall({ ...BASE_V2, action: 'org', org_target: 'members', output: 'count' }, '부서별 인원 알려줘').op, 'headcount')
  } finally { if (before === undefined) delete process.env.ASSISTANT_ASSIST_OFF; else process.env.ASSISTANT_ASSIST_OFF = before }
})
