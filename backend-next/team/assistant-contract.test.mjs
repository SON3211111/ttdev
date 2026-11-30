import test from 'node:test'
import assert from 'node:assert/strict'
import { enforceContract, normalizeAssistantPayload } from './assistant-contract.mjs'

test('내부 신호만 있는 응답(missingKeyword)은 안전한 답변으로 바뀐다', () => {
  const { payload, issues } = normalizeAssistantPayload({ missingKeyword: '있으면', interpretation: { traceId: 't', items: [{ label: '대상', text: '회의' }] } })
  assert.deepEqual(payload.sources, [])
  assert.equal(typeof payload.answer, 'string')
  assert.equal(payload.missingKeyword, undefined)
  assert.ok(issues.includes('sources missing'))
})

test('잘못된 출처·종류·확인 질문은 걸러진다', () => {
  const { payload } = normalizeAssistantPayload({ answer: 'x', sources: [{ route: 'work/1?team=1', title: 'a' }, { title: 'no route' }, null], kind: 'weird', clarification: { field: 'bogus', question: 'q' }, criteria: ['a', 3] })
  assert.equal(payload.sources.length, 1)
  assert.equal(payload.sources[0].excerpt, '')
  assert.equal(payload.kind, undefined)
  assert.equal(payload.clarification, undefined)
  assert.deepEqual(payload.criteria, ['a'])
})

test('정상 응답·확인 질문·오류 응답은 의미가 유지된다', () => {
  const ok = normalizeAssistantPayload({ answer: '10건', sources: [], unavailable: false, kind: 'assignment', workSummary: { total: 0 } }).payload
  assert.equal(ok.answer, '10건'); assert.equal(ok.kind, 'assignment')
  const clar = normalizeAssistantPayload({ kind: 'clarification', answer: '어느 팀?', clarification: { field: 'team', question: 'q' }, sources: [] }).payload
  assert.equal(clar.clarification.field, 'team')
  const err = normalizeAssistantPayload({ message: '업무 목록이 변경됐습니다.' }).payload
  assert.equal(err.message, '업무 목록이 변경됐습니다.'); assert.deepEqual(err.sources, [])
})

test('Response 상태와 헤더를 유지한다', async () => {
  const r = await enforceContract(Response.json({ missingKeyword: 'x' }, { status: 200, headers: { 'X-Assistant-Mode': 'structured' } }))
  assert.equal(r.status, 200); assert.equal(r.headers.get('X-Assistant-Mode'), 'structured')
  assert.ok(Array.isArray((await r.json()).sources))
})
