// AI 비서 응답 계약. 백엔드 backend-next/team/assistant-contract.mjs 와 같은 구조를 유지한다.
// 서버가 계약을 지키더라도 화면은 응답을 신뢰하지 않고 한 번 더 정규화한다(누락·null·잘못된 타입 → 안전한 기본값).
export const approvalLabels = { APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' } as const
export type ApprovalStatus = keyof typeof approvalLabels
export type Source = { route: string; title: string; context: string; date: string; excerpt: string; approvalStatus?: ApprovalStatus | null }
export type WorkContext = { name: string | null; team: string | null; keyword?: string | null; period: string | null; status: string | { include: ('done' | 'progress' | 'waiting')[] }; dateField: string; overdue?: boolean }
export type ClarificationField = 'intent' | 'team' | 'period' | 'status' | 'subject'
export type Clarification = { question: string; field: ClarificationField; attempt?: number }
export type Evidence = { title: string; message: string | null; quotes: (Pick<Source, 'route' | 'title' | 'approvalStatus'> & { text: string })[] }
export type WorkCursor = { offset: number; snapshot: string }
export type WorkSummary = { total: number; displayed: number; byStatus: { done: number; progress: number; waiting: number }; nextCursor: WorkCursor | null; referenceRoutes?: string[] }
export type InterpretationItem = { field: string; label: string; value: string | number | null; text: string; p?: number; alternatives?: { value: string | null; text: string }[] }
export type Interpretation = { traceId: string; modelVersion: string; decision: 'execute' | 'confirm' | 'clarify' | 'unsupported'; items: InterpretationItem[]; unexplained: string[]; notes: string[] }
export const answerTitles = { history: '변경 경위', assignment: '업무 조회', meeting: '회의 조회', weeklyReport: '주간 업무보고', reports: '보고서', clarification: '추가 확인', approval: '결재 조회', org: '조직 조회', stats: '업무 집계', help: '안내', chat: '안내' } as const
export type Answer = { answer: string | null; sources: Source[]; unavailable: boolean; kind?: keyof typeof answerTitles; criteria?: string[]; context?: WorkContext;
  clarification?: Clarification; evidence?: Evidence[]; workSummary?: WorkSummary; interpretation?: Interpretation; message?: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function source(v: unknown): Source | null {
  if (!isObj(v) || typeof v.route !== 'string' || !v.route) return null
  const status = v.approvalStatus
  return { route: v.route, title: str(v.title) || '(제목 없음)', context: str(v.context), date: str(v.date), excerpt: str(v.excerpt),
    approvalStatus: typeof status === 'string' && status in approvalLabels ? status as ApprovalStatus : null }
}
function workSummary(v: unknown): WorkSummary | undefined {
  if (!isObj(v)) return undefined
  const by = isObj(v.byStatus) ? v.byStatus : {}
  const cursor = isObj(v.nextCursor) && typeof v.nextCursor.offset === 'number' && typeof v.nextCursor.snapshot === 'string' ? { offset: v.nextCursor.offset, snapshot: v.nextCursor.snapshot } : null
  return { total: num(v.total), displayed: num(v.displayed), byStatus: { done: num(by.done), progress: num(by.progress), waiting: num(by.waiting) }, nextCursor: cursor,
    ...(Array.isArray(v.referenceRoutes) && { referenceRoutes: strList(v.referenceRoutes) }) }
}
function interpretation(v: unknown): Interpretation | undefined {
  if (!isObj(v) || typeof v.traceId !== 'string' || !Array.isArray(v.items)) return undefined
  const items = v.items.filter(isObj).filter(i => typeof i.label === 'string' && typeof i.text === 'string').map(i => ({
    field: str(i.field), label: str(i.label), text: str(i.text), value: typeof i.value === 'string' || typeof i.value === 'number' ? i.value : null,
    alternatives: Array.isArray(i.alternatives) ? i.alternatives.filter(isObj).map(a => ({ value: typeof a.value === 'string' ? a.value : null, text: str(a.text) })).filter(a => a.text) : [] }))
  const decision = ['execute', 'confirm', 'clarify', 'unsupported'].includes(String(v.decision)) ? v.decision as Interpretation['decision'] : 'execute'
  return { traceId: v.traceId, modelVersion: str(v.modelVersion), decision, items, unexplained: strList(v.unexplained), notes: strList(v.notes).filter(Boolean) }
}
function clarification(v: unknown): Clarification | undefined {
  if (!isObj(v) || typeof v.question !== 'string' || !['intent', 'team', 'period', 'status', 'subject'].includes(String(v.field))) return undefined
  return { question: v.question, field: v.field as ClarificationField, ...(typeof v.attempt === 'number' && { attempt: v.attempt }) }
}
function evidence(v: unknown): Evidence[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.filter(isObj).map(g => ({ title: str(g.title), message: typeof g.message === 'string' ? g.message : null,
    quotes: Array.isArray(g.quotes) ? g.quotes.filter(isObj).filter(q => typeof q.route === 'string').map(q => ({ route: String(q.route), title: str(q.title), text: str(q.text),
      approvalStatus: typeof q.approvalStatus === 'string' && q.approvalStatus in approvalLabels ? q.approvalStatus as ApprovalStatus : null })) : [] }))
}

export function normalizeAnswer(raw: unknown): Answer {
  const v = isObj(raw) ? raw : {}
  const kind = typeof v.kind === 'string' && v.kind in answerTitles ? v.kind as Answer['kind'] : undefined
  const sources = Array.isArray(v.sources) ? v.sources.map(source).filter((s): s is Source => !!s) : []
  const answer = typeof v.answer === 'string' ? v.answer : typeof v.message === 'string' ? v.message : null
  return { answer, sources, unavailable: v.unavailable === true, kind, criteria: strList(v.criteria),
    context: isObj(v.context) ? v.context as WorkContext : undefined, clarification: clarification(v.clarification), evidence: evidence(v.evidence),
    workSummary: workSummary(v.workSummary), interpretation: interpretation(v.interpretation) }
}
