// LLM 전용 기본 조회 경로(assistant-llm-path.mjs)는 개발 서버에서 평가 헤더 또는 데모 기본 모델 설정일 때만 켜진다. 운영 빌드에는 영향이 없어야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { llmEngineOf } from './assistant-llm-path.mjs'

const requestWith = header => ({ headers: new Headers(header ? { 'X-Assistant-Eval-Engine': header } : {}) })
const withEnv = (value, fn) => { const before = process.env.NODE_ENV; process.env.NODE_ENV = value; try { return fn() } finally { process.env.NODE_ENV = before } }

test('헤더도 기본 모델 설정도 없으면 LLM 경로를 쓰지 않는다', () => {
  withEnv('development', () => assert.equal(llmEngineOf(requestWith(null)), null))
})

test('운영(production)에서는 헤더나 기본 모델 설정이 있어도 LLM 경로를 쓰지 않는다', () => {
  withEnv('production', () => {
    assert.equal(llmEngineOf(requestWith('llm:qwen2.5:3b')), null)
    assert.equal(llmEngineOf(requestWith(null), { basicModel: 'qwen2.5:3b' }), null)
  })
})

test('개발 서버에서 허용된 모델 헤더일 때만 켜진다', () => {
  withEnv('development', () => {
    assert.equal(llmEngineOf(requestWith('llm:qwen2.5:3b')), 'qwen2.5:3b')
    assert.equal(llmEngineOf(requestWith('llm:unknown-model')), null)
    assert.equal(llmEngineOf(requestWith('qwen2.5:3b')), null)
  })
})

test('데모 기본 모델은 허용 목록에 있을 때 모든 질문에 적용하고, 헤더가 있으면 헤더가 우선한다', () => {
  withEnv('development', () => {
    assert.equal(llmEngineOf(requestWith(null), { basicModel: 'qwen2.5:3b' }), 'qwen2.5:3b')
    assert.equal(llmEngineOf(requestWith(null), { basicModel: 'unknown' }), null)
    assert.equal(llmEngineOf(requestWith('llm:qwen2.5:1.5b'), { basicModel: 'qwen2.5:3b' }), 'qwen2.5:1.5b')
  })
})
