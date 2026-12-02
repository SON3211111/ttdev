// 평가 도구 공통 프리로드(LLM 경로 실험, 2026-12-02). NODE_OPTIONS=--import=./engine-preload.mjs 로 평가 스크립트에 붙인다.
// STRESS_ENGINE(예: llm:qwen2.5:3b)이 있으면 비서 질문 요청에 X-Assistant-Eval-Engine 헤더를 붙이고, 질문별 지표(LLM 호출 수·형식 위반·
// 답 수치 위반·총 시간)를 STRESS_ENGINE_LOG(JSONL)에 남긴다. 평가 스크립트의 판정 로직은 바꾸지 않는다.
// 결함 주입·verifier:off 측정 요청에는 엔진 헤더를 붙이지 않는다(규칙 경로 측정용 요청이라 LLM 경로 비교 대상이 아님).
import { appendFileSync } from 'node:fs'
const engine = process.env.STRESS_ENGINE
const log = process.env.STRESS_ENGINE_LOG
if (engine) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url)
    const isAsk = target.endsWith('/api/team/assistant') && (init.method ?? 'GET') === 'POST'
    const headers = { ...(init.headers ?? {}) }
    const faulted = Object.keys(headers).some(key => key.toLowerCase() === 'x-assistant-eval-fault')
    if (!isAsk || faulted) return original(url, init)
    headers['X-Assistant-Eval-Engine'] = engine
    const started = performance.now()
    const response = await original(url, { ...init, headers })
    if (log) {
      let question = null
      try { question = JSON.parse(init.body).question } catch {}
      appendFileSync(log, JSON.stringify({ question, status: response.status, ms: Math.round(performance.now() - started),
        engine: response.headers.get('x-assistant-engine'), calls: Number(response.headers.get('x-assistant-llm-calls') ?? 0),
        formatErrors: Number(response.headers.get('x-assistant-llm-format-errors') ?? 0), numberMismatch: Number(response.headers.get('x-assistant-llm-number-mismatch') ?? 0) }) + '\n')
    }
    return response
  }
}
