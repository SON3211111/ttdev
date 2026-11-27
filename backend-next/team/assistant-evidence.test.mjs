import assert from 'node:assert/strict'
import test from 'node:test'
import { verifiedCitations, conflictingDecisions, validCount } from './assistant-evidence.mjs'

test('인용은 제출한 동일 원문에 있는 온전한 줄만 허용한다', () => {
  const sources = [
    { route: 'report/1', excerpt: '결정: 12월 9일로 확정하지 않았다.' },
    { route: 'report/2', excerpt: '결정: 담당자는 정하늘이다.' },
  ]
  const cite = (route, quote) => ({ route, quote })
  const verified = [cite('report/1', sources[0].excerpt), cite('report/2', sources[1].excerpt)]
  const check = citations => verifiedCitations(JSON.stringify({ citations }), sources)
  assert.deepEqual(check(verified), verified)
  assert.equal(check([cite('report/2', sources[0].excerpt)]), null)
  assert.equal(check([cite('report/1', '12월 9일로 확정')]), null)
  assert.equal(check([cite('report/1', '박민준 담당, 12월 8일 완료')]), null)
  assert.equal(verifiedCitations(JSON.stringify({ citations: verified, answer: '총 999건 완료' }), sources), null)
})

test('서로 다른 결정 내용이나 유효하지 않은 SQL 집계값을 식별한다', () => {
  const first = { excerpt: '결정: 12월 9일 납품' }
  assert.equal(conflictingDecisions([first, { excerpt: '결정: 12월 12일 납품' }]), true)
  assert.equal(conflictingDecisions([first, { ...first }]), false)
  assert.equal(validCount(0), true)
  for (const bad of [null, '3', -1, 1.5, NaN]) assert.equal(validCount(bad), false)
})
