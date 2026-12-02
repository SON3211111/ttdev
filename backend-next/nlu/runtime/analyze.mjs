// 학습된 NLU 분석 진입점. 모델은 프로세스당 한 번 로드한다.
// 반환값은 의미 후보일 뿐이며 권한·개체 ID·SQL을 정하지 않는다(서버가 검증).
import { nluPath } from './paths.mjs'
import { loadModel, predictHeads, crfSpans } from './model.mjs'
import { embedQuestion } from './embed.mjs'

// NLU_MODEL_DIR는 평가 스크립트에서 모델 버전을 비교할 때만 쓴다(사용자 입력으로 바꿀 수 없음).
const modelDir = process.env.NLU_MODEL_DIR ?? nluPath('models') + '/'
let loaded = null
export function models() {
  if (!loaded) {
    const started = performance.now()
    const primary = loadModel(modelDir + 'nlu-model.json')
    const text = loadModel(modelDir + 'nlu-model-text.json') ?? (primary?.bgeDims ? null : primary)
    loaded = { primary, text, loadMs: Math.round(performance.now() - started) }
  }
  return loaded
}

// embedTimeoutMs 안에 임베딩을 받지 못하면 텍스트 전용 모델로 분석한다(응답을 막지 않는다).
export async function analyzeText(text, { embedTimeoutMs = Number(process.env.NLU_EMBED_TIMEOUT_MS ?? 800), signal, embed = embedQuestion } = {}) {
  const { primary, text: textModel } = models()
  if (!primary) throw new Error('NLU model not found')
  const timings = {}
  let model = primary, embedding = null, embedStatus = 'not-needed'
  if (primary.bgeDims) {
    const started = performance.now()
    try {
      const result = await embed(text, { timeoutMs: embedTimeoutMs, signal })
      embedding = result.vector
      embedStatus = result.cached ? 'cached' : 'ok'
    } catch (error) {
      embedStatus = error?.name === 'TimeoutError' ? 'timeout' : 'error'
      model = textModel
      if (!model) throw new Error('NLU text fallback model not found')
    }
    timings.embed = Math.round(performance.now() - started)
  }
  const started = performance.now()
  const { heads, knownFeatures } = predictHeads(model, text, model.bgeDims ? embedding : null)
  const spans = crfSpans(model, text)
  timings.classify = Math.round((performance.now() - started) * 10) / 10
  return { modelVersion: model.version, variant: model.variant, embedStatus, heads, spans, knownFeatures, timings, embedding }
}

// ── 준비 상태(2026-12-02 결정): 서버 시작 시 NLU 모델과 임베딩 경로를 미리 불러온 뒤에 준비 완료로 표시한다. ──
// 헬스체크(/api/health)는 준비 전 503을 돌려주고, 비서 요청은 준비가 끝날 때까지 처리하지 않는다(app/api/[...path]/route.js).
let warming = null, ready = false, warmMs = null
export function warmNlu() {
  if (!warming) {
    const started = performance.now()
    warming = (async () => {
      models()
      // 임베딩까지 한 번 거쳐 첫 요청의 지연(모델·임베딩 적재)을 시작 시점으로 옮긴다. 임베딩 실패는 텍스트 모델로 대신하므로 준비를 막지 않는다.
      await analyzeText('우리 팀 미완료 업무 알려줘', { embedTimeoutMs: 15000 }).catch(() => null)
      ready = true
      warmMs = Math.round(performance.now() - started)
    })()
  }
  return warming
}
export const nluStatus = () => ({ ready, warmMs, loadMs: loaded?.loadMs ?? null })
