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
export type Override = Partial<Record<'domain' | 'intent' | 'status' | 'scope' | 'overdue' | 'date_field' | 'keyword', string | number | null>>
export type Suggestion = { text: string; override: Override }
export type Interpretation = { traceId: string; modelVersion: string; decision: 'execute' | 'confirm' | 'clarify' | 'unsupported'; items: InterpretationItem[]; unexplained: string[]; notes: string[]; suggestions: Suggestion[] }
// 실행된 업무 Query Plan(서버가 검증). 화면은 내용을 해석하지 않고 수정 요청에 그대로 돌려보낸다.
export type QueryPlan = Record<string, unknown>
export type PlanEdit = { field: string; op: 'set' | 'add' | 'remove'; value?: string | null }
export type Option = { value: string; text: string }
export type ConditionSource = 'user' | 'ai' | 'default' | 'inherited'
export type ConditionItem = { field: string; label: string; text: string; value: string | null; removable: boolean; options: Option[]; input?: string; source: ConditionSource }
export type AddableCondition = { field: string; label: string; options: Option[]; input?: string; value?: string }
export type Conditions = { items: ConditionItem[]; addable: AddableCondition[] }
export type Choice = { text: string; override?: Override; edit?: PlanEdit[]; agent?: { choose: string } }
// 에이전트 판정(EXECUTE/REPAIR/CLARIFY/PARTIAL/UNSUPPORTED/DENIED/ERROR)과 확인 질문 상태. 상태는 서버가 매번 다시 검증하므로 화면은 그대로 돌려보낸다.
export type AgentStatus = 'EXECUTE' | 'REPAIR' | 'CLARIFY' | 'PARTIAL' | 'UNSUPPORTED' | 'DENIED' | 'ERROR'
export type AgentInfo = { status: AgentStatus; repairs: string[]; tool?: string; toolTitle?: string; selected?: string; state?: Record<string, unknown> }
// 결과 검산: 실제로 수행한 검사만 표시한다(verified 독립 검산 일치, partial 일부만, mismatch 불일치, unchecked 검산 안 함).
export type Coverage = { status: 'met' | 'unmet'; missing: string[] }
export type Verification = { status: 'verified' | 'repaired' | 'counted' | 'partial' | 'mismatch' | 'unchecked'; checks: { label: string; ok: boolean }[]; note?: string }
export type AnswerDisplay = { summary: string; table?: { title: string; columns: string[]; rows: string[][] } }
export const answerTitles = { history: '변경 경위', assignment: '업무 조회', meeting: '회의 조회', weeklyReport: '주간 업무보고', reports: '보고서', clarification: '추가 확인', approval: '결재 조회', org: '조직 조회', stats: '업무 집계', help: '안내', chat: '안내' } as const
export type Answer = { answer: string | null; sources: Source[]; unavailable: boolean; kind?: keyof typeof answerTitles; criteria?: string[]; warnings?: string[]; context?: WorkContext; presentation?: 'count' | 'list';
  clarification?: Clarification; evidence?: Evidence[]; workSummary?: WorkSummary; interpretation?: Interpretation; message?: string; display?: AnswerDisplay; turnV2?: Record<string, unknown>; followups?: string[]
  plan?: QueryPlan; conditions?: Conditions; choices: Choice[]; agent?: AgentInfo; verification?: Verification; coverage?: Coverage; run?: { feature: string; title: string; params: Record<string, string>; executed: boolean } }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
function answerDisplay(value: unknown): AnswerDisplay | undefined {
  if (!isObj(value) || typeof value.summary !== 'string') return undefined
  const display: AnswerDisplay = { summary: value.summary }
  const table = value.table
  if (isObj(table) && typeof table.title === 'string' && Array.isArray(table.rows)) {
    const columns = strList(table.columns).slice(0, 8)
    const rows = table.rows.filter((row): row is unknown[] => Array.isArray(row) && row.length === columns.length)
      .slice(0, 20).map(row => row.map(cell => typeof cell === 'string' || typeof cell === 'number' ? String(cell) : '—'))
    if (columns.length && rows.length) display.table = { title: table.title, columns, rows }
  }
  return display
}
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
  const suggestions = Array.isArray(v.suggestions) ? v.suggestions.filter(isObj).filter(x => typeof x.text === 'string' && isObj(x.override)).map(x => ({ text: str(x.text), override: x.override as Override })) : []
  return { traceId: v.traceId, modelVersion: str(v.modelVersion), decision, items, unexplained: strList(v.unexplained), notes: strList(v.notes).filter(Boolean), suggestions }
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

const options = (v: unknown): Option[] => Array.isArray(v) ? v.filter(isObj).filter(o => typeof o.value === 'string' && typeof o.text === 'string').map(o => ({ value: String(o.value), text: String(o.text) })) : []
const edits = (v: unknown): PlanEdit[] | undefined => Array.isArray(v) ? v.filter(isObj).filter(e => typeof e.field === 'string' && ['set', 'add', 'remove'].includes(String(e.op)))
  .map(e => ({ field: String(e.field), op: e.op as PlanEdit['op'], value: typeof e.value === 'string' ? e.value : null })) : undefined
function conditions(v: unknown): Conditions | undefined {
  if (!isObj(v) || !Array.isArray(v.items)) return undefined
  const items = v.items.filter(isObj).filter(i => typeof i.field === 'string' && typeof i.label === 'string' && typeof i.text === 'string').map(i => ({
    field: String(i.field), label: String(i.label), text: String(i.text), value: typeof i.value === 'string' ? i.value : null, removable: i.removable === true, options: options(i.options),
    source: (['user', 'ai', 'default', 'inherited'].includes(String(i.source)) ? i.source : 'ai') as ConditionSource,
    ...(typeof i.input === 'string' && { input: i.input }) }))
  const addable = Array.isArray(v.addable) ? v.addable.filter(isObj).filter(a => typeof a.field === 'string' && typeof a.label === 'string').map(a => ({
    field: String(a.field), label: String(a.label), options: options(a.options), ...(typeof a.input === 'string' && { input: a.input }), ...(typeof a.value === 'string' && { value: a.value }) })) : []
  return { items, addable }
}
const choices = (v: unknown): Choice[] => Array.isArray(v) ? v.filter(isObj).filter(c => typeof c.text === 'string' && (isObj(c.override) || Array.isArray(c.edit) || (isObj(c.agent) && typeof c.agent.choose === 'string')))
  .map(c => ({ text: String(c.text), ...(isObj(c.override) && { override: c.override as Override }), ...(Array.isArray(c.edit) && { edit: edits(c.edit) }),
    ...(isObj(c.agent) && typeof c.agent.choose === 'string' && { agent: { choose: c.agent.choose } }) })) : []
const agentStatuses = ['EXECUTE', 'REPAIR', 'CLARIFY', 'PARTIAL', 'UNSUPPORTED', 'DENIED', 'ERROR']
function agentInfo(v: unknown): AgentInfo | undefined {
  if (!isObj(v) || !agentStatuses.includes(String(v.status))) return undefined
  return { status: v.status as AgentStatus, repairs: strList(v.repairs), ...(typeof v.tool === 'string' && { tool: v.tool }), ...(typeof v.toolTitle === 'string' && { toolTitle: v.toolTitle }),
    ...(typeof v.selected === 'string' && { selected: v.selected }), ...(isObj(v.state) && { state: v.state }) }
}
function verification(v: unknown): Verification | undefined {
  if (!isObj(v) || !['verified', 'repaired', 'counted', 'partial', 'mismatch', 'unchecked'].includes(String(v.status))) return undefined
  const checks = Array.isArray(v.checks) ? v.checks.filter(isObj).filter(c => typeof c.label === 'string').map(c => ({ label: String(c.label), ok: c.ok === true })) : []
  return { status: v.status as Verification['status'], checks, ...(typeof v.note === 'string' && { note: v.note }) }
}

export function normalizeAnswer(raw: unknown): Answer {
  const v = isObj(raw) ? raw : {}
  const kind = typeof v.kind === 'string' && v.kind in answerTitles ? v.kind as Answer['kind'] : undefined
  const sources = Array.isArray(v.sources) ? v.sources.map(source).filter((s): s is Source => !!s) : []
  const answer = typeof v.answer === 'string' ? v.answer : typeof v.message === 'string' ? v.message : null
  return { answer, sources, unavailable: v.unavailable === true, kind, criteria: strList(v.criteria), warnings: strList(v.warnings),
    ...(v.presentation === 'count' || v.presentation === 'list' ? { presentation: v.presentation } : {}),
    context: isObj(v.context) ? v.context as WorkContext : undefined, clarification: clarification(v.clarification), evidence: evidence(v.evidence), display: answerDisplay(v.display),
    workSummary: workSummary(v.workSummary), interpretation: interpretation(v.interpretation),
    ...(isObj(v.plan) && { plan: v.plan }), ...(isObj(v.turnV2) && { turnV2: v.turnV2 }),
    ...(Array.isArray(v.followups) && { followups: strList(v.followups).filter(s => s.length <= 60).slice(0, 5) }), conditions: conditions(v.conditions), choices: choices(v.choices), agent: agentInfo(v.agent), verification: verification(v.verification),
    ...(isObj(v.coverage) && (v.coverage.status === 'met' || v.coverage.status === 'unmet') && { coverage: { status: v.coverage.status, missing: strList(v.coverage.missing) } }),
    ...(isObj(v.run) && typeof v.run.feature === 'string' && { run: { feature: v.run.feature, title: str(v.run.title), executed: v.run.executed !== false, params: isObj(v.run.params) ? Object.fromEntries(Object.entries(v.run.params).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {} } }) }
}
