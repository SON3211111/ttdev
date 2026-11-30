// AI 비서 응답 계약(모든 경로 공통). 프론트엔드 frontend/src/api/assistantContract.ts 와 같은 구조를 유지한다.
// 실행기마다 반환 모양이 조금씩 다르므로, 응답을 보내기 직전에 검증·정규화한다.
// 필수: answer(string|null), sources(배열), unavailable(boolean). 알 수 없는 내부 신호(missingKeyword 등)는 내보내지 않는다.
export const ASSISTANT_CONTRACT_VERSION = 1
const kinds = new Set(['history', 'assignment', 'meeting', 'weeklyReport', 'reports', 'clarification', 'approval', 'org', 'stats', 'help', 'chat'])
const clarificationFields = new Set(['intent', 'team', 'period', 'status', 'subject'])
const approval = new Set(['APPROVED', 'PENDING', 'DRAFT'])
const str = (v, max = 20000) => typeof v === 'string' ? v.slice(0, max) : null
const strings = (v, max = 20) => Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, max) : undefined

function source(v) {
  if (!v || typeof v !== 'object' || typeof v.route !== 'string' || !v.route) return null
  return { route: v.route, title: str(v.title, 500) ?? '(제목 없음)', context: str(v.context, 200) ?? '', date: str(v.date, 40) ?? '',
    excerpt: str(v.excerpt, 2000) ?? '', ...(approval.has(v.approvalStatus) && { approvalStatus: v.approvalStatus }) }
}

// 반환: { payload, issues } — issues가 있으면 진단 로그에 남긴다(응답은 안전한 모양으로 보낸다).
export function normalizeAssistantPayload(raw) {
  const issues = []
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : (issues.push('payload not object'), {})
  if (typeof data.message === 'string' && data.answer == null && !Array.isArray(data.sources)) {
    // 오류 응답(예: 409 stale page, ApiError)은 message만 가진다. 그대로 두되 sources를 채운다.
    return { payload: { message: data.message, answer: null, sources: [], unavailable: false }, issues }
  }
  const sources = Array.isArray(data.sources) ? data.sources.map(source).filter(Boolean) : (issues.push('sources missing'), [])
  if (Array.isArray(data.sources) && sources.length !== data.sources.length) issues.push('invalid source dropped')
  let answer = str(data.answer)
  if (answer == null && data.answer !== null) issues.push('answer missing')
  if (answer == null && !sources.length && !data.clarification && !data.workSummary) answer = '답변을 만들지 못했습니다. 질문을 조금 바꿔 다시 물어봐 주세요.'
  const payload = { ...data, answer, sources, unavailable: data.unavailable === true }
  delete payload.missingKeyword
  if (payload.kind != null && !kinds.has(payload.kind)) { issues.push(`unknown kind ${payload.kind}`); delete payload.kind }
  for (const key of ['criteria']) { const v = strings(payload[key]); if (v) payload[key] = v; else delete payload[key] }
  if (payload.clarification != null) {
    const c = payload.clarification
    if (!c || !clarificationFields.has(c.field) || typeof c.question !== 'string') { issues.push('invalid clarification'); delete payload.clarification }
  }
  if (payload.evidence != null && !Array.isArray(payload.evidence)) { issues.push('invalid evidence'); delete payload.evidence }
  if (payload.interpretation != null) {
    const it = payload.interpretation
    if (!it || typeof it.traceId !== 'string' || !Array.isArray(it.items)) { issues.push('invalid interpretation'); delete payload.interpretation }
    else payload.interpretation = { ...it, items: it.items.filter(i => i && typeof i.label === 'string' && typeof i.text === 'string'), unexplained: strings(it.unexplained) ?? [], notes: (strings(it.notes) ?? []).filter(Boolean) }
  }
  payload.contractVersion = ASSISTANT_CONTRACT_VERSION
  return { payload, issues }
}

// Response를 검증해 같은 상태·헤더로 다시 만든다. JSON이 아니면 그대로 둔다.
export async function enforceContract(response, onIssues) {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response
  let raw
  try { raw = await response.clone().json() } catch { return response }
  const { payload, issues } = normalizeAssistantPayload(raw)
  if (issues.length) onIssues?.(issues)
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(payload), { status: response.status, headers })
}
