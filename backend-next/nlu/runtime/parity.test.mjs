// Python 학습 결과와 Node 추론의 일치 검사. 실행: node --test backend-next/nlu/runtime/parity.test.mjs
// D(BGE) 모델은 Ollama가 필요하다(OLLAMA_URL, 없으면 건너뜀).
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { loadModel, predictHeads, crfTags } from './model.mjs'
import { embedQuestion } from './embed.mjs'

const dir = fileURLToPath(new URL('../models/', import.meta.url))
for (const file of ['nlu-model-text.json', 'nlu-model.json']) {
  const model = loadModel(dir + file)
  if (!model) continue
  test(`${file} parity with Python`, async t => {
    if (model.bgeDims) {
      try { await embedQuestion('연결 확인', { timeoutMs: 20000 }) } catch { t.skip('Ollama unavailable'); return }
    }
    let maxDiff = 0
    for (const entry of model.parity) {
      const embedding = model.bgeDims ? (await embedQuestion(entry.text, { timeoutMs: 20000 })).vector : null
      const { heads } = predictHeads(model, entry.text, embedding)
      for (const [name, probs] of Object.entries(entry)) {
        if (!heads[name]) continue
        heads[name].probs.forEach((p, i) => { maxDiff = Math.max(maxDiff, Math.abs(p - probs[i])) })
      }
      if (entry.crf) assert.deepEqual(crfTags(model, entry.text), entry.crf, entry.text)
    }
    // BGE는 실행 시점 임베딩 수치 차이를 허용한다.
    assert.ok(maxDiff < (model.bgeDims ? 0.02 : 1e-3), `max prob diff ${maxDiff}`)
    t.diagnostic(`max prob diff ${maxDiff.toExponential(2)}`)
  })
}
