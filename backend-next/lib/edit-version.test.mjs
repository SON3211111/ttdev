import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSameVersion } from './validation.mjs'

const version = '17326d97-8e35-47c3-9ea7-96d1fee71bf0'

test('shared edits require the version originally read, even for a new document', () => {
  assert.doesNotThrow(() => assertSameVersion(null, undefined))
  assert.doesNotThrow(() => assertSameVersion(version, version))
  for (const [base, current] of [[undefined, version], [undefined, undefined], [null, version], [version, undefined]]) {
    assert.throws(() => assertSameVersion(base, current), { status: 409, code: 'EDIT_CONFLICT' })
  }
})
