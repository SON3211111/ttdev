// Reasoning Path용 LLM 역할 어댑터. 역할마다 닫힌 출력 스키마와 서버 검증 함수를 둔다.
// LLM은 SQL·권한·개체 ID를 정하지 않는다. 출력이 검증을 통과하지 못하면 버린다.
// 활성화: NLU_LLM_ROLES=select,clarify,split  (측정 후 효과가 있는 역할만 켠다. 기본은 모두 끔)
// 모델 교체: NLU_LLM_MODEL (기본 qwen2.5:1.5b). 같은 계약을 지키면 더 좋은 모델로 바꿀 수 있다.

export const llmRoles = () => new Set((process.env.NLU_LLM_ROLES ?? '').split(',').map(s => s.trim()).filter(Boolean))
let inFlight = 0

async function chat({ system, user, schema, timeoutMs, signal, maxTokens = 40, waitMs = 0 }) {
  // Ollama는 NUM_PARALLEL=1이다. 다른 호출이 진행 중이면 waitMs까지만 기다리고, 그래도 바쁘면 건너뛴다(응답 지연 방지).
  const waitUntil = performance.now() + waitMs
  while (inFlight > 0 && performance.now() < waitUntil) await new Promise(resolve => setTimeout(resolve, 100))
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
    try { return { value: JSON.parse(data.message?.content ?? 'null'), ms: performance.now() - started } }
    catch { return { error: 'invalid-json', ms: performance.now() - started } }
  } catch (error) {
    return { error: error?.name === 'TimeoutError' ? 'timeout' : 'failed', ms: performance.now() - started }
  } finally { inFlight-- }
}

// 역할 1: 의미 후보 선택. candidates: [{ id, text }]. 'none' = 모두 부적절.
export async function selectCandidate(question, candidates, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 2500), signal, waitMs = 1500 } = {}) {
  const ids = candidates.map(c => c.id)
  const result = await chat({
    system: '너는 사내 업무 비서의 의미 판별기다. 사용자 질문의 뜻에 가장 맞는 해석의 id 하나를 고른다. 어느 해석도 맞지 않으면 none을 고른다. 다른 말은 하지 않는다.',
    user: `질문: ${question}\n해석 후보:\n${candidates.map(c => `- ${c.id}: ${c.text}`).join('\n')}\n- none: 어느 것도 아님`,
    schema: { type: 'object', properties: { choice: { type: 'string', enum: [...ids, 'none'] } }, required: ['choice'] },
    timeoutMs, signal, waitMs,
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

// ── 에이전트 의미 판단 역할(2026-12-01) ──
// 시스템 문장은 고정해 Ollama 프롬프트 캐시를 재사용한다(CPU 측정: 기능 판별 p50 약 0.9초, 첫 호출 3.8초).
// 출력은 닫힌 스키마이며, 호출자(서버)가 등록 도구·원문 부분 문자열·등록 업체로 다시 검증한다.
const toolGuide = {
  work: '조건에 맞는 업무 목록이나 건수', stats: '완료율 같은 비율 통계', compare: '두 기간의 건수 비교', report: '일·주·월 업무 보고서 작성',
  briefing: '출근·퇴근할 때 오늘 챙길 일 브리핑', priority: '내 미완료 업무를 무엇부터 할지 순서 추천', workload: '사람별 업무 부담과 쏠림',
  risk: '늦어질 위험이 있는 업무', schedule: '날짜·요일별 일정 분포와 바쁜 날', meetings: '결재(승인)가 끝난 회의록의 결정사항 요약',
  approvals: '아직 결재되지 않은(대기·초안) 회의록 목록',
}
const judgeSystem = '사내 업무 비서의 기능 판별기다. 사용자 질문의 목적에 맞는 기능 id 하나만 고른다. 확실하지 않으면 unsure.\n기능:\n'
  + Object.entries(toolGuide).map(([id, text]) => `- ${id}: ${text}`).join('\n')
export const judgeableTools = Object.keys(toolGuide)

// 역할 4(judge): 질문 목적에 맞는 등록 도구 판별. allowed 밖의 값은 버린다.
export async function judgeTool(question, allowed = judgeableTools, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 4000), signal } = {}) {
  const ids = allowed.filter(id => Object.hasOwn(toolGuide, id))
  const result = await chat({ system: judgeSystem, user: `질문: ${question}`, timeoutMs, signal, maxTokens: 16, waitMs: 2500,
    schema: { type: 'object', properties: { tool: { type: 'string', enum: [...ids, 'unsure'] } }, required: ['tool'] } })
  const tool = result.value?.tool
  return { ...result, tool: ids.includes(tool) ? tool : tool === 'unsure' ? 'unsure' : null }
}

// 역할 5(exclude): 질문에서 '빼 달라'고 한 대상을 원문 글자 그대로 뽑는다. 원문에 없는 문자열은 버린다(서버가 등록 업체로 다시 확인).
const excludeSystem = '사내 업무 비서의 조건 추출기다. 사용자 질문에서 빼 달라고(제외) 한 대상을 질문에 적힌 글자 그대로 뽑는다. 팀 이름·기간·상태 단어는 대상이 아니다. 없으면 빈 배열.'
export async function extractExclusions(question, { timeoutMs = Number(process.env.NLU_LLM_TIMEOUT_MS ?? 4000), signal } = {}) {
  const result = await chat({ system: excludeSystem, user: `질문: ${question}`, timeoutMs, signal, maxTokens: 48,
    schema: { type: 'object', properties: { exclude: { type: 'array', items: { type: 'string' }, maxItems: 4 } }, required: ['exclude'] } })
  const items = Array.isArray(result.value?.exclude) ? result.value.exclude.map(x => String(x).trim()).filter(x => x.length >= 2 && question.includes(x)) : []
  return { ...result, exclude: [...new Set(items)] }
}

// 역할 6(compose): 서버가 확인한 사실 문장 중 질문에 답하는 문장의 순서만 고른다. 문장 자체는 서버가 만든 것을 그대로 쓴다.
// (측정: 1.5B 자유 문장화는 3건 모두 사실 오류 — "기한 초과 6건 완료" 등 — 이므로 쓰지 않는다.)
const composeSystem = '사내 업무 비서의 답변 구성기다. 서버가 확인한 사실 문장 목록에서 사용자 질문에 직접 답하는 문장의 번호를 중요한 순서로 1~3개 고른다. 질문이 묻는 것을 가장 먼저 둔다.'
export async function composeOrder(question, facts, { timeoutMs = Number(process.env.NLU_LLM_COMPOSE_TIMEOUT_MS ?? 3500), signal } = {}) {
  const result = await chat({ system: composeSystem, user: `질문: ${question}\n사실:\n${facts.map((f, i) => `${i + 1}. ${f}`).join('\n')}`, timeoutMs, signal, maxTokens: 20,
    schema: { type: 'object', properties: { order: { type: 'array', items: { type: 'integer', minimum: 1, maximum: facts.length }, minItems: 1, maxItems: 3 } }, required: ['order'] } })
  const order = Array.isArray(result.value?.order) ? [...new Set(result.value.order.filter(i => Number.isInteger(i) && i >= 1 && i <= facts.length))] : []
  return { ...result, order: order.length ? order.map(i => i - 1) : null }
}

// 예열: 첫 요청에서 모델 적재·기능 판별 프롬프트 캐시를 미리 만든다(백그라운드, 응답을 기다리지 않음). 프로세스당 한 번.
let warmed = false
export function warmLlm() {
  if (warmed || !llmRoles().has('judge')) return
  warmed = true
  void judgeTool('우리 팀 업무 알려줘', judgeableTools, { timeoutMs: 30000 }).catch(() => {})
}
