// 확인 범위 표시(P0-VERIFY-SCOPE-01): 원문 조건 대조 표시가 없는 'verified'는 어느 경로에서 왔든 최종 출구에서 '수치 대조만'이 된다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { scopeFinalVerification } from './team-assistant.mjs'

test('원문 대조 표시 없는 verified는 counted로 낮춘다', () => {
  const out = scopeFinalVerification({ answer: 'x', verification: { status: 'verified', checks: [] } })
  assert.equal(out.verification.status, 'counted')
  assert.match(out.verification.note, /수치만/u)
})

test('원문 대조·직접 선택 표시가 있거나 다른 상태면 그대로 둔다', () => {
  for (const v of [{ status: 'verified', conditions: 'checked', checks: [] }, { status: 'verified', conditions: 'user-selected', checks: [] },
    { status: 'repaired', checks: [] }, { status: 'partial', checks: [] }]) {
    assert.deepEqual(scopeFinalVerification({ verification: v }).verification, v)
  }
  assert.deepEqual(scopeFinalVerification({ answer: 'x' }), { answer: 'x' })
})
