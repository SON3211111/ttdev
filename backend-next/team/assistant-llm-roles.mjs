// Reasoning Path용 LLM 역할 어댑터. 역할마다 닫힌 출력 스키마와 서버 검증 함수를 둔다.
// LLM은 SQL·권한·개체 ID를 정하지 않는다. 출력이 검증을 통과하지 못하면 버린다.
// 활성화: NLU_LLM_ROLES=select,clarify,split  (측정 후 효과가 있는 역할만 켠다. 기본은 모두 끔)
// 모델 교체: NLU_LLM_MODEL (기본 qwen2.5:1.5b). 같은 계약을 지키면 더 좋은 모델로 바꿀 수 있다.

export const llmRoles = () => new Set((process.env.NLU_LLM_ROLES ?? '').split(',').map(s => s.trim()).filter(Boolean))
let inFlight = 0

async function chat({ system, user, schema, timeoutMs, signal, maxTokens = 40 }) {
  // Ollama는 NUM_PARALLEL=1이다. 다른 호출이 진행 중이면 기다리지 않고 건너뛴다(응답 지연 방지).
  if (inFlight > 0) return { skipped: 'busy' }
  inFlight++
  const started = performance.now()
  try {
    const response = await fetch(new URL('/api/chat', process.env.OLLAMA_URL ?? 'http://ollama:11434'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model: process.env.NLU_LLM_MODEL ?? 'qwen2.5:1.5b', stream: false, format: schema,
        keep_alive: process.env.NLU_LLM_KEEP_ALIVE ?? '30m',
        options: { temperature: 0, num_predict: maxTokens, num_ctx: 1024 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    })
    if (!response.ok) return { error: `HTTP ${response.status}`, ms: performance.now() - started }
    const data = await response.json()
    return { value: JSON.parse(data.message?.content ?? 'null'), ms: performance.now() - started }
  } catch (error) {
    return { error: error?.name === 'TimeoutError' ? 'timeout' : 'failed', ms: performance.now() - started }
  } finally { inFlight-- }
}

// 역할 1: 의미 후보 선택. candidates: [{ id, text }]. 'none' = 모두 부적절.
export async function selectCandidate(question, candidates, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 2500), signal } = {}) {
  const ids = candidates.map(c => c.id)
  const result = await chat({
    system: '너는 사내 업무 비서의 의미 판별기다. 사용자 질문의 뜻에 가장 맞는 해석의 id 하나를 고른다. 어느 해석도 맞지 않으면 none을 고른다. 다른 말은 하지 않는다.',
    user: `질문: ${question}\n해석 후보:\n${candidates.map(c => `- ${c.id}: ${c.text}`).join('\n')}\n- none: 어느 것도 아님`,
    schema: { type: 'object', properties: { choice: { type: 'string', enum: [...ids, 'none'] } }, required: ['choice'] },
    timeoutMs, signal,
  })
  const choice = result.value?.choice
  return { ...result, choice: [...ids, 'none'].includes(choice) ? choice : null }
}

// 역할 2: 확인 질문의 답인지 새 질문인지 판정.
export async function isClarificationAnswer(prompt, reply, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 2500), signal } = {}) {
  const result = await chat({
    system: '비서가 사용자에게 확인 질문을 했다. 사용자의 다음 말이 그 질문에 대한 답이면 answer, 새로운 다른 질문이면 new 를 고른다.',
    user: `비서의 확인 질문: ${prompt}\n사용자의 다음 말: ${reply}`,
    schema: { type: 'object', properties: { kind: { type: 'string', enum: ['answer', 'new'] } }, required: ['kind'] },
    timeoutMs, signal,
  })
  return { ...result, kind: ['answer', 'new'].includes(result.value?.kind) ? result.value.kind : null }
}

// 역할 3: 복합 질문 분해. 각 부분은 원문 부분 문자열이어야 한다(서버 검증).
export async function splitQuestion(question, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 2500), signal } = {}) {
  const result = await chat({
    system: '사용자 질문이 서로 다른 요청 여러 개를 담고 있으면 원문 그대로의 조각으로 나눈다. 단어를 바꾸거나 추가하지 않는다. 요청이 하나면 parts에 원문 하나만 넣는다.',
    user: question,
    schema: { type: 'object', properties: { parts: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 } }, required: ['parts'] },
    timeoutMs, signal, maxTokens: 120,
  })
  const parts = Array.isArray(result.value?.parts) ? result.value.parts.map(p => String(p).trim()).filter(Boolean) : []
  const valid = parts.length >= 2 && parts.every(p => p.length >= 3 && question.includes(p))
  return { ...result, parts: valid ? parts : null }
}
