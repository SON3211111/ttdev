// LLM 중심 경로 실험(assistant-llm-path.mjs)은 개발 서버 + 평가 헤더일 때만 켜진다. 기본 경로·운영 빌드에는 영향이 없어야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { llmEngineOf } from './assistant-llm-path.mjs'

const requestWith = header => ({ headers: new Headers(header ? { 'X-Assistant-Eval-Engine': header } : {}) })
const withEnv = (value, fn) => { const before = process.env.NODE_ENV; process.env.NODE_ENV = value; try { return fn() } finally { process.env.NODE_ENV = before } }

test('헤더가 없으면 실험 경로를 쓰지 않는다', () => {
  withEnv('development', () => assert.equal(llmEngineOf(requestWith(null)), null))
})

test('운영(production)에서는 헤더가 있어도 실험 경로를 쓰지 않는다', () => {
  withEnv('production', () => assert.equal(llmEngineOf(requestWith('llm:qwen2.5:3b')), null))
})

test('개발 서버에서 허용된 모델 헤더일 때만 켜진다', () => {
  withEnv('development', () => {
    assert.equal(llmEngineOf(requestWith('llm:qwen2.5:3b')), 'qwen2.5:3b')
    assert.equal(llmEngineOf(requestWith('llm:unknown-model')), null)
    assert.equal(llmEngineOf(requestWith('qwen2.5:3b')), null)
  })
})
