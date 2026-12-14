import assert from 'node:assert/strict'
import test from 'node:test'
import { assistantEnabled } from './assistant-switch.mjs'

test('assistant is on unless TEAM_ASSISTANT is off', () => {
  assert.equal(assistantEnabled({}), true)
  assert.equal(assistantEnabled({ TEAM_ASSISTANT: 'on' }), true)
  assert.equal(assistantEnabled({ TEAM_ASSISTANT: 'off' }), false)
  assert.equal(assistantEnabled({ TEAM_ASSISTANT: ' OFF ' }), false)
})
