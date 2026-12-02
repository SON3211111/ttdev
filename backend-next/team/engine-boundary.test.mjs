// 해석기와 검증기 분리(P0-SPEC-SPLIT-01) 회귀 검사.
// - 해석 쪽 모듈은 검증 쪽 모듈에 (간접적으로도) 닿지 않는다. 검증 쪽 원문 판독 모듈은 해석 쪽에 닿지 않는다.
// - 팀 비서 모듈 사이에 순환 import가 없다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const graph = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.mjs') && !f.includes('.test.')).map(f => [f,
  [...readFileSync(join(dir, f), 'utf8').matchAll(/^(?:import|export)\s[^\n]*?\sfrom\s'\.\/([^']+)'/gmu)].map(m => m[1])]))
const reach = (start, seen = new Set()) => { for (const next of graph[start] ?? []) if (!seen.has(next)) { seen.add(next); reach(next, seen) } return seen }

const interpretation = ['assistant-frame.mjs', 'assistant-work-query.mjs', 'assistant-slots.mjs']
const verification = ['assistant-agent.mjs', 'assistant-polarity.mjs', 'assistant-requirements.mjs', 'assistant-exclusions.mjs']
const textVerifiers = ['assistant-polarity.mjs', 'assistant-requirements.mjs', 'assistant-exclusions.mjs']

test('해석 쪽 모듈은 검증 쪽 모듈을 import하지 않는다', () => {
  for (const file of interpretation) assert.deepEqual([...reach(file)].filter(f => verification.includes(f)), [], file)
})

test('원문 판독 검증 모듈은 해석 쪽 모듈을 import하지 않는다', () => {
  for (const file of textVerifiers) assert.deepEqual([...reach(file)].filter(f => interpretation.includes(f)), [], file)
})

test('공유 업무 정의 모듈은 아무것도 import하지 않는다', () => {
  assert.deepEqual(graph['assistant-work-definitions.mjs'], [])
  assert.deepEqual(graph['assistant-exclusions.mjs'], [])
})

test('팀 비서 모듈 사이에 순환 import가 없다', () => {
  for (const file of Object.keys(graph)) assert.equal(reach(file).has(file), false, `${file}이(가) 자기 자신으로 돌아온다`)
})
