import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { AlertTriangle, ArrowLeft, ArrowRight, Bot, FileText, LayoutGrid, LoaderCircle, Plus, Send, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { apiRequest } from '../api/request'
import './WorkAssistant.css'

import { answerTitles, approvalLabels, normalizeAnswer, type Answer, type Choice, type Clarification, type InterpretationItem, type Override, type PlanEdit, type QueryPlan, type WorkContext } from '../api/assistantContract'
import { AssistantErrorBoundary } from '../components/AssistantErrorBoundary'
import { FeatureRunner, type FeatureDraft, type FeatureId, type RunParams } from './FeatureRunner'
// 어시스턴트 답 대기 시간. 기본 45초. 개발 서버의 LLM 시험(CPU에서 질문당 1~3분)에서는 VITE_ASSISTANT_TIMEOUT_MS로 늘린다.
const listStep = 10
const assistantTimeoutMs = Number(import.meta.env.VITE_ASSISTANT_TIMEOUT_MS) || 45000

const examples = [
  '이번 주 마감 업무 알려줘',
  '우리 팀 주간 업무보고 보여줘',
  '부서별 인원 알려줘',
]
// 조건 출처 표시: 사용자가 정한 조건·AI 해석·시스템 기본값·이전 대화에서 이어진 조건을 구분한다.
const sourceText = { user: '직접 지정', ai: 'AI 해석', default: '기본값', inherited: '이전 대화' } as const
type AssistantRequest = { question: string; context?: WorkContext; clarification?: Clarification; references: string[]; conversation?: string; override?: Override
  plan?: QueryPlan; edit?: PlanEdit[]; origin?: string; turnV2?: Record<string, unknown>; agent?: { state: Record<string, unknown>; choose?: string } }
type Turn = { asked: string; answer: string; title: string }

function followupQuestions(answer: Answer) {
  // 서버가 정한 버튼(후보 고르기·‘다른 기준으로 다시 보기’)은 확인 질문에도 보인다(2026-12-09)
  const server = answer.followups ?? []
  if (answer.clarification || answer.agent?.state || answer.unavailable || answer.agent?.status === 'ERROR') return server
  if (answer.workSummary && answer.context) {
    if (!answer.workSummary.total) return [...server, ...(answer.context.period ? ['그중 기간 제한을 빼고 다시 찾아줘'] : [])]
    if (answer.workSummary.byStatus.progress + answer.workSummary.byStatus.waiting) return [
      ...server,
      ...(!answer.context.overdue && answer.context.status !== 'overdue' ? ['그중 기한이 지난 업무 알려줘'] : []),
      ...(!answer.context.name && answer.run?.feature !== 'priority' ? ['그중 담당자별로 업무를 정리해 줘'] : []),
    ]
  }
  return server
}

function recoveryDraft(answer: Answer): FeatureDraft | undefined {
  if (answer.run) return answer.run
  const plan = answer.plan
  if (!plan || plan.domain !== 'work' || typeof plan.filters !== 'object' || !plan.filters) return undefined
  const f = plan.filters as Record<string, unknown>
  const params: RunParams = { output: plan.intent === 'count' ? 'count' : 'list' }
  const notices: string[] = []
  const team = typeof f.team === 'string' ? f.team : null
  params.scope = team ? (team.replace(/\s/g, '') === '우리팀' ? 'my_team' : 'team') : String(plan.scope ?? 'authorized')
  if (params.scope === 'team' && team) params.team = team
  for (const key of ['keyword', 'personal'] as const) if (typeof f[key] === 'string' && f[key]) params[key] = f[key]
  if (typeof f.person === 'string' && f.person) params.person = f.person
  if (f.overdue === true) params.overdue = 'yes'
  const states = (f.status as { include?: string[] } | null)?.include
  if (f.status === 'overdue') { params.status = 'open'; params.overdue = 'yes' }
  else if (typeof f.status === 'string') params.status = f.status
  else if (Array.isArray(states)) {
    const set = new Set(states)
    params.status = set.size === 3 ? 'all' : set.has('done') ? set.size === 1 ? 'done' : set.has('progress') ? 'done+progress' : 'done+waiting'
      : set.size === 2 ? 'open' : set.has('progress') ? 'progress' : 'waiting'
  } else params.status = ''
  const period = f.period as { key?: string; start?: string; end?: string; field?: string } | null
  if (period?.start || period?.end) params.period = period.key || `${period.start ?? ''}~${period.end ?? ''}`
  if (period?.field) params.dateField = period.field
  const stringList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  const companies = stringList(f.companies)
  if (typeof f.company === 'string') companies.unshift(f.company)
  if (companies.length) params.company = [...new Set(companies)].join('\n')
  const excluded = stringList(f.excludeCompanies)
  if (excluded.length) params.excludeCompany = excluded.join('\n')
  const excludedWords = stringList(f.excludeKeywords)
  if (excludedWords.length) params.exclude = excludedWords[0]
  if (excludedWords.length > 1) notices.push('제외 검색어는 첫 번째 값만 가져왔습니다. 전체 값은 조회 조건 칩에서 유지할 수 있습니다.')
  return { feature: 'work', params, notices }
}

function AnswerText({ text }: { text: string }) {
  return <div className="sw-assistant-answer-text">
    {text.split('\n').filter(line => line.trim()).map((line, index) => line.startsWith('■ ')
      ? <h3 key={index}>{line.slice(2)}</h3>
      : <p className={line.startsWith('※') ? 'sw-assistant-muted' : undefined} key={index}>{line.trim()}</p>)}
  </div>
}

export function AssistantLauncher({ admin }: { admin: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  return <>
    <button className="sw-assistant-launcher" type="button" aria-label="테크 열기"
      aria-haspopup="dialog" aria-controls="assistant-dialog" aria-expanded={open}
      onClick={() => { dialog.current?.showModal(); setOpen(true) }}>
      <Bot size={23} aria-hidden="true" />
      <span>테크</span>
    </button>
    <dialog id="assistant-dialog" className="sw-assistant-dialog" ref={dialog}
      aria-labelledby="assistant-title" onClose={() => setOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
      <AssistantErrorBoundary>
        <WorkAssistant admin={admin} onClose={() => dialog.current?.close()} />
      </AssistantErrorBoundary>
    </dialog>
  </>
}

export default function WorkAssistant({ onClose, admin }: { onClose?: () => void; admin: boolean }) {
  const [question, setQuestion] = useState('')
  const [asked, setAsked] = useState('')
  const [result, setResult] = useState<Answer>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  // 받아 둔 목록을 화면에서 10건씩 펼친다(서버를 다시 부르지 않음). 새 답이 오면 처음 10건으로 돌아간다.
  const [shown, setShown] = useState(listStep)
  const [context, setContext] = useState<WorkContext>()
  const [feedback, setFeedback] = useState<'up' | 'down' | 'sent' | null>(null)
  // 열려 있는 조건 편집기(조건 칩 키 또는 'add:필드')와 입력 중인 값
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // AI 기능 직접 실행 패널(자연어 없이 기능·조건 선택)과 마지막 실행 조건
  const [showFeatures, setShowFeatures] = useState(false)
  const [lastRun, setLastRun] = useState<FeatureDraft>()
  const [inlineOpen, setInlineOpen] = useState(false)
  const [inlineDraft, setInlineDraft] = useState<FeatureDraft>()
  const clarification = useRef<Clarification>(undefined)
  // 에이전트 확인 질문 상태(서버가 준 그대로 돌려보낸다). 짧은 답("응", "둘 다")과 선택지가 같은 경로로 처리된다.
  const agentState = useRef<Record<string, unknown>>(undefined)
  // 스키마 v2 경로의 직전 조건 기록(서버가 만들어 돌려준 값을 그대로 돌려보낸다. 서버가 다시 검증한다)
  const turnV2 = useRef<Record<string, unknown>>(undefined)
  // 이전 대화(최근 6턴): 질문과 답변 요약만 보관한다.
  const [turns, setTurns] = useState<Turn[]>([])
  const [advanced, setAdvanced] = useState(false)
  const references = useRef<string[]>([])
  // 대화 ID: 서버가 이 대화의 턴별 결과 집합(업무 ID·건수·조건·조회 시각)을 보관한다. ‘새로 시작’하면 서버 기록을 지우고 새 ID를 쓴다.
  const conversation = useRef<string>(crypto.randomUUID())
  const active = useRef<AbortController>(null)
  const replay = useRef<AssistantRequest>(null)
  const log = useRef<HTMLDivElement>(null)
  const latestQuestion = useRef<HTMLParagraphElement>(null)

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (!pending) return
    const started = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => { window.clearInterval(timer); setElapsed(0) }
  }, [pending])
  useLayoutEffect(() => {
    const panel = log.current
    const question = latestQuestion.current
    if (!pending || !panel || !question) return
    panel.scrollTop += question.getBoundingClientRect().top - panel.getBoundingClientRect().top
  }, [pending])

  // 처음 질문과 사용자의 확정 행동을 서버가 이어서 기록하도록 직전 답변의 trace를 함께 보낸다.
  const origin = () => result?.interpretation?.traceId

  function submit(text: string, override?: Override) {
    if (!text.trim()) return
    setInlineOpen(false)
    // 해석 수정·선택지는 직전 질문과 같은 문맥으로 다시 보낸다(서버가 허용 값만 받아들인다). 직접 수정한 Plan은 버리고 다시 해석한다.
    const payload: AssistantRequest = override && replay.current
      ? { ...replay.current, plan: undefined, edit: undefined, override: { ...replay.current.override, ...override }, origin: origin() }
      : { question: text, context, clarification: clarification.current, references: references.current, conversation: conversation.current, origin: origin(), turnV2: turnV2.current,
        ...(agentState.current && { agent: { state: agentState.current } }) }
    void send(payload, text.trim())
  }

  // 조건 칩 수정: 실행된 Query Plan에 바꾼 조건만 적용해 다시 조회한다(질문을 다시 해석하지 않음).
  function editPlan(edit: PlanEdit[]) {
    if (!result?.plan) return
    void send({ question: asked, plan: result.plan, edit, origin: origin(), references: references.current, conversation: conversation.current }, asked)
  }

  function choose(choice: Choice) {
    // 에이전트 선택지는 일반 대화 답과 같은 경로로 보낸다(이미 확정된 조건은 서버 상태에 남아 있다).
    if (choice.agent && agentState.current) void send({ question: choice.text, context, references: references.current, conversation: conversation.current, origin: origin(),
      agent: { state: agentState.current, choose: choice.agent.choose } }, choice.text)
    else if (choice.edit?.length) editPlan(choice.edit)
    else if (choice.override) submit(asked, choice.override)
  }

  // 기능 직접 실행: 같은 서버 실행기·권한 검증을 쓰며 질문은 해석하지 않는다.
  function runFeature(feature: FeatureId, params: RunParams, title: string) {
    setLastRun({ feature, params })
    if (inlineOpen) setInlineDraft({ feature, params })
    setShowFeatures(false)
    replay.current = null
    void send({ feature, params } as unknown as AssistantRequest, `[기능] ${title}`, '/api/team/assistant/run')
  }

  async function send(payload: AssistantRequest, shown: string, url = '/api/team/assistant') {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    // 조건 칩 수정은 같은 턴을 고치는 것이므로 대화 기록에 새 턴으로 남기지 않는다.
    if (result && asked && !payload.plan) setTurns(previous => [...previous, { asked, title: result.run?.title ?? result.agent?.toolTitle ?? (result.kind ? answerTitles[result.kind] : '답변'),
      answer: (result.display?.summary ?? result.answer ?? '').split('\n').filter(line => line.trim()).slice(0, 3).join('\n') }].slice(-6))
    setAsked(shown)
    setAdvanced(false)
    if (url !== '/api/team/assistant/run' && !payload.plan) setResult(undefined)
    setError('')
    setFeedback(null)
    try {
      const answer = normalizeAnswer(await apiRequest<unknown>(url, {
        method: 'POST', body: JSON.stringify(payload), signal: controller.signal,
      }, assistantTimeoutMs))
      if (url === '/api/team/assistant') replay.current = payload
      setResult(answer)
      setShown(listStep)
      if (answer.run?.executed !== false && !answer.clarification) {
        setInlineOpen(false)
        setEditing(null)
        if (url === '/api/team/assistant/run' && answer.run && answer.criteria?.length) {
          setAsked('[기능] ' + [answer.run.title, ...answer.criteria].join(' · '))
        }
      } else if (url === '/api/team/assistant/run' && !inlineOpen) setShowFeatures(true)
      clarification.current = answer.clarification
      agentState.current = answer.agent?.state
      if (url !== '/api/team/assistant/run' && answer.turnV2) turnV2.current = answer.turnV2
      // 되묻는 답이나 원문 없는 답 뒤에도 이어지는 질문("그중", "그거")이 앞 조건·원문을 쓰도록 유지한다.
      setContext(url === '/api/team/assistant/run' ? undefined : answer.context ?? context)
      const routes = answer.workSummary?.referenceRoutes ?? answer.sources.slice(0, 5).map(source => source.route)
      // 업무 조회 결과(workSummary)는 0건이어도 직전 결과다. 빈 결과 뒤에 그 이전 턴의 링크를 직전 결과로 보내지 않는다.
      if (routes.length || answer.workSummary || url === '/api/team/assistant/run') references.current = routes
      setQuestion('')
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : '질문을 처리하지 못했습니다.')
        if (url === '/api/team/assistant/run' && !inlineOpen) setShowFeatures(true)
      }
    } finally {
      active.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  async function loadMore() {
    const workCursor = result?.workSummary?.nextCursor
    const direct = !replay.current && result?.run
    const payload = direct ? { feature: direct.feature, params: direct.params } : replay.current
    if (!workCursor || !payload || active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoadingMore(true)
    setError('')
    try {
      const page = normalizeAnswer(await apiRequest<unknown>(direct ? '/api/team/assistant/run' : '/api/team/assistant', {
        method: 'POST', body: JSON.stringify({ ...payload, workCursor }), signal: controller.signal,
      }, assistantTimeoutMs))
      setResult(previous => previous && { ...previous, sources: [...previous.sources, ...page.sources], workSummary: page.workSummary })
      setShown(n => n + page.sources.length)
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '업무 원문을 더 불러오지 못했습니다.')
    } finally {
      active.current = null
      if (!controller.signal.aborted) setLoadingMore(false)
    }
  }

  function correct(item: InterpretationItem, value: string | null) {
    const override: Override = item.field === 'overdue' ? { overdue: value == null ? 0 : 1 } : item.field === 'status'
      ? value === 'overdue' ? { overdue: 1, status: 'none' } : { status: value, overdue: 0 }
      : { [item.field]: value }
    void submit(asked, override)
  }

  async function sendFeedback(rating: 'up' | 'down', field?: string) {
    const traceId = result?.interpretation?.traceId
    if (!traceId) return
    setFeedback(rating)
    try {
      await apiRequest('/api/team/assistant/feedback', { method: 'POST', body: JSON.stringify({ traceId, rating, field }) }, 10000)
      if (rating === 'up' || field) setFeedback('sent')
    } catch { setFeedback(null) }
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submit(question)
  }

  // Enter는 질문, Shift+Enter는 줄바꿈. 한글 조합 중인 Enter는 무시한다.
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit(question)
    }
  }

  const Container = onClose ? 'div' : 'main'
  function closeForLink(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) onClose?.()
  }
  const answerTitle = result?.kind ? answerTitles[result.kind] : '답변'
  const needsConfirmation = !!result?.clarification || result?.interpretation?.decision === 'confirm'
  // 신뢰 표시는 문제가 있을 때만 쉬운 말로 보여 준다(정상 조회의 내부 검산 단계는 사용자에게 의미가 없어 숨긴다). 되묻는 답은 답 자체가 안내다.
  const trust = result && !needsConfirmation && result.kind !== 'clarification' && result.agent?.status !== 'CLARIFY' && (
    result.unavailable || result.agent?.status === 'ERROR' || result.agent?.status === 'DENIED' || result.agent?.status === 'UNSUPPORTED' ? '이 질문은 확인할 수 없었어요.'
    : result.coverage?.status === 'unmet' ? '요청하신 내용 중 일부는 처리하지 못했어요.'
    : result.verification?.status === 'mismatch' ? '조회 결과를 다시 확인하지 못했어요. 숫자가 정확하지 않을 수 있어요.' : null)
  const workAnswer = Boolean(result?.workSummary || result?.plan)
  const followups = result ? (needsConfirmation ? result.followups ?? [] : followupQuestions(result)) : []
  function toggleRecovery() {
    if (!inlineOpen && result) setInlineDraft(recoveryDraft(result))
    setShowFeatures(false)
    setInlineOpen(!inlineOpen)
  }

  return <Container className="sw-system sw-assistant">
    {!onClose && <a className="sw-secondary sw-assistant-home" href="#portal"><ArrowLeft size={16} /> 홈</a>}
    <section className="sw-assistant-shell" aria-labelledby="assistant-title">
      <header className="sw-assistant-header">
        <span className="sw-assistant-mark" aria-hidden="true"><Bot size={20} /></span>
        <div>
          <h1 id="assistant-title">테크</h1>
          <p>업무·회의 기록에서 찾아 원문과 함께 답합니다</p>
        </div>
        <button type="button" className="sw-secondary sw-assistant-feature-toggle" aria-expanded={showFeatures} disabled={pending} onClick={() => {
          setInlineOpen(false)
          setShowFeatures(!showFeatures)
        }}><LayoutGrid size={15} aria-hidden="true" /> 기능 선택</button>
        {asked && <button type="button" className="sw-secondary" disabled={pending || loadingMore} onClick={() => {
          setQuestion('')
          setAsked('')
          setResult(undefined)
          setContext(undefined)
          turnV2.current = undefined
          setLastRun(undefined)
          setShowFeatures(false)
          setInlineOpen(false)
          setInlineDraft(undefined)
          setError('')
          clarification.current = undefined
          agentState.current = undefined
          setTurns([])
          references.current = []
          // 끝낸 대화의 결과 집합은 서버에서 지운다(실패해도 24시간 뒤 만료).
          void apiRequest('/api/team/assistant/conversation-end', { method: 'POST', body: JSON.stringify({ conversation: conversation.current }) }, 10000).catch(() => {})
          conversation.current = crypto.randomUUID()
          replay.current = null
        }}>새로 시작</button>}
        {onClose && <button type="button" className="sw-icon-button" onClick={onClose} aria-label="테크 닫기"><X size={20} /></button>}
      </header>

      <div className="sw-assistant-log" ref={log}>
        {showFeatures && !inlineOpen && <FeatureRunner key={lastRun ? lastRun.feature + JSON.stringify(lastRun.params) : 'new'} pending={pending} initial={lastRun} admin={admin} onRun={runFeature} />}
        {!asked && <div className="sw-assistant-intro">
          <h2>무엇을 확인할까요?</h2>
          <ul aria-label="질문 예시">{examples.map(example => <li key={example}>
            <button type="button" onClick={() => void submit(example)} disabled={pending}>
              <span>{example}</span><ArrowRight size={16} aria-hidden="true" />
            </button>
          </li>)}</ul>
        </div>}

        {turns.length > 0 && <ol className="sw-assistant-history" aria-label="이전 대화">{turns.map((turn, index) => <li key={index}>
          <p className="sw-assistant-question"><span>{turn.asked.startsWith('[기능] ') ? '실행' : '질문'}</span>{turn.asked.replace(/^\[기능\] /, '')}</p>
          <div className="sw-assistant-history-answer"><strong>{turn.title}</strong><AnswerText text={turn.answer} /></div>
        </li>)}</ol>}
        {asked && <p className="sw-assistant-question" ref={latestQuestion}><span>{asked.startsWith('[기능] ') ? '실행' : '질문'}</span>{asked.replace(/^\[기능\] /, '')}</p>}
        {pending && <p className="sw-assistant-pending" role="status">
          <LoaderCircle size={18} aria-hidden="true" /> {asked.startsWith('[기능] ') ? '선택한 조건으로 조회하고 있어요.'
            : elapsed < 20 ? '질문을 이해하고 있어요.' : elapsed < 45 ? '조건을 확인하고 업무를 조회하고 있어요.' : '답을 정리하고 있어요.'}
          <span className="sw-assistant-elapsed">{elapsed}초{assistantTimeoutMs > 45000 && elapsed >= 10 ? ' · 시험 환경이라 1~3분 걸릴 수 있어요' : ''}</span></p>}
        {error && <p className="sw-error" role="alert">{error}</p>}

        <AssistantErrorBoundary key={asked + (result ? '1' : '0')} onReset={() => setResult(undefined)}>
        {result && <>
          {result.unavailable && <p className="sw-assistant-notice" role="status">
            <AlertTriangle size={18} aria-hidden="true" /> 지금은 AI 답변을 만들 수 없습니다. 아래 관련 원문에서 확인해 주세요.</p>}

          {result.answer && <article className={'sw-assistant-answer' + (needsConfirmation ? ' sw-assistant-answer-confirm' : '')} aria-labelledby="assistant-answer">
            <h2 id="assistant-answer"><Sparkles size={16} aria-hidden="true" /> {answerTitle}</h2>
            <AnswerText text={result.display?.summary ?? result.answer} />
            {result.display?.table && <table className="sw-assistant-result-table">
              <caption>{result.display.table.title}</caption>
              <thead><tr>{result.display.table.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
              <tbody>{result.display.table.rows.map((row, i) => <tr key={i}>
                {row.map((cell, j) => j === 0 ? <th key={j} scope="row">{cell}</th> : <td key={j}>{cell}</td>)}
              </tr>)}</tbody>
            </table>}
            {!!result.workSummary?.total && !result.presentation && <dl className="sw-assistant-counts" aria-label="상태별 업무 건수">
              {Object.entries({ 전체: result.workSummary.total, 완료: result.workSummary.byStatus.done, '진행 중': result.workSummary.byStatus.progress, 대기: result.workSummary.byStatus.waiting })
                .filter(([label, value]) => label === '전체' || value > 0)
                .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}건</dd></div>)}
            </dl>}
            {result.choices.length > 0 && <div className="sw-assistant-choices" role="group" aria-label="선택지">
              {result.choices.map(choice => <button key={choice.text} type="button" disabled={pending} onClick={() => choose(choice)}>{choice.text}</button>)}
            </div>}
            {!!result.warnings?.length && <div className="sw-assistant-warning" role="alert">
              <p><AlertTriangle size={16} aria-hidden="true" /> <strong>이 답은 확인이 필요해요</strong></p>
              <ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
              {result.conditions && result.plan && <button type="button" className="sw-secondary" disabled={pending} onClick={() => setAdvanced(true)}>조건 확인·바꾸기</button>}
            </div>}
            {trust && <p className="sw-assistant-verify" role="status">{trust}</p>}
            {workAnswer && <p className="sw-assistant-disclaimer">AI 답은 틀릴 수 있어요. 아래 조건이 질문과 맞는지 확인해 주세요.</p>}
            {!!result.criteria?.length && <ul className="sw-assistant-criteria" aria-label="조회 기준">
              {result.criteria.map(item => <li key={item}>{item}</li>)}</ul>}
            {result.evidence && <details className="sw-assistant-evidence"><summary>답변 근거</summary>{result.evidence.map(group => <section key={group.title}>
              <h3>{group.title}</h3>
              {group.message && <p className="sw-assistant-muted">{group.message}</p>}
              {group.quotes.length > 0 && <ul>{group.quotes.map(quote => <li key={quote.route + ':' + quote.text}>
                <blockquote className="sw-assistant-text">{quote.text}</blockquote>
                <a href={'#' + quote.route} onClick={closeForLink}>{quote.title}
                  {quote.approvalStatus && ` · ${approvalLabels[quote.approvalStatus]}`} <ArrowRight size={14} aria-hidden="true" /></a>
              </li>)}</ul>}
            </section>)}</details>}
            {followups.length > 0 && <div className="sw-assistant-choices" role="group" aria-label="후속 질문">
              {followups.map(question => <button key={question} type="button" disabled={pending} onClick={() => submit(question)}>{question}</button>)}
            </div>}
          </article>}

          {!result.answer && result.choices.length > 0 && <div className="sw-assistant-choices" role="group" aria-label="선택지">
            {result.choices.map(choice => <button key={choice.text} type="button" disabled={pending} onClick={() => choose(choice)}>{choice.text}</button>)}
          </div>}

          {/* 보조 기능: 실행 기능·조건 직접 수정과 해석 상세는 접어 두고, 필요할 때 연다. */}
          {(result.run || result.plan || result.criteria?.length || result.sources.length) ? <details className="sw-assistant-advanced" open={advanced || inlineOpen} onToggle={event => setAdvanced(event.currentTarget.open)}>
          <summary>조회 상세</summary>
          {result.verification?.note && <p className="sw-assistant-muted">{result.verification.note}</p>}
          <div className="sw-assistant-answer-actions">
            <button type="button" className="sw-secondary" aria-expanded={inlineOpen} disabled={pending || loadingMore} onClick={toggleRecovery}>
              {result.run ? `${result.run.executed === false ? '선택한 기능' : '실행 기능'} · ${result.run.title}`
                : result.workSummary ? '실행 기능 · 업무 조회' : result.kind === 'stats' ? '실행 기능 · 업무 통계' : '기능·조건 직접 선택'}
            </button>
            {result.run && <button type="button" className="sw-assistant-edit-link" disabled={pending || loadingMore} onClick={toggleRecovery}>조건 바꿔서 다시 실행</button>}
          </div>
          {inlineOpen && <FeatureRunner inline pending={pending} initial={inlineDraft} admin={admin} onRun={runFeature} />}
          {result.conditions && result.plan && <section className="sw-assistant-conditions" aria-label="조회 조건">
            <h3>조회 조건 <span className="sw-assistant-muted">눌러서 바꾸거나 ✕로 뺄 수 있습니다</span></h3>
            <ul>{result.conditions.items.map(item => {
              const key = `${item.field}:${item.value ?? ''}`
              const open = editing === key
              return <li key={key} className={open ? 'is-open' : undefined}>
                <button type="button" className="sw-assistant-chip" disabled={pending || (!item.options.length && !item.input)} aria-expanded={open}
                  onClick={() => { setEditing(open ? null : key); setDraft('') }}>
                  <span className="sw-assistant-chip-label">{item.label}</span> <strong>{item.text}</strong>
                  <small className={'sw-assistant-source sw-assistant-source-' + item.source}>{sourceText[item.source]}</small>
                </button>
                {item.removable && <button type="button" className="sw-assistant-chip-remove" disabled={pending} aria-label={`${item.label} 조건 빼기`}
                  onClick={() => editPlan([{ field: item.field, op: 'remove', value: item.value }])}><X size={13} aria-hidden="true" /></button>}
                {open && <div className="sw-assistant-editor">
                  {item.options.filter(option => option.value !== item.value).map(option => <button key={option.value} type="button" disabled={pending}
                    onClick={() => editPlan([{ field: item.field, op: 'set', value: option.value }])}>{option.text}</button>)}
                  {item.input && <form onSubmit={event => { event.preventDefault(); if (draft.trim()) editPlan([{ field: item.field, op: 'set', value: draft.trim() }]) }}>
                    <input aria-label={item.input} placeholder={item.input} value={draft} maxLength={80} onChange={event => setDraft(event.target.value)} />
                    <button type="submit" disabled={pending || !draft.trim()}>적용</button>
                  </form>}
                </div>}
              </li>
            })}
            {result.conditions.addable.length > 0 && <li className={editing === 'add' ? 'is-open' : undefined}>
              <button type="button" className="sw-assistant-chip sw-assistant-chip-add" disabled={pending} aria-expanded={editing === 'add' || editing?.startsWith('add:')}
                onClick={() => { setEditing(editing === 'add' ? null : 'add'); setDraft('') }}><Plus size={13} aria-hidden="true" /> 조건 추가</button>
              {(editing === 'add' || editing?.startsWith('add:')) && <div className="sw-assistant-editor">
                {result.conditions.addable.map(add => editing === 'add:' + add.field ? <form key={add.field} onSubmit={event => { event.preventDefault(); if (draft.trim()) editPlan([{ field: add.field, op: 'add', value: draft.trim() }]) }}>
                  {add.options.length > 0 ? add.options.map(option => <button key={option.value} type="button" disabled={pending}
                    onClick={() => editPlan([{ field: add.field, op: 'add', value: option.value }])}>{option.text}</button>)
                    : <><input aria-label={add.input} placeholder={add.input} value={draft} maxLength={80} autoFocus onChange={event => setDraft(event.target.value)} />
                      <button type="submit" disabled={pending || !draft.trim()}>추가</button></>}
                </form> : editing === 'add' && <button key={add.field} type="button" disabled={pending}
                  onClick={() => add.value ? editPlan([{ field: add.field, op: 'add', value: add.value }]) : (setEditing('add:' + add.field), setDraft(''))}>{add.label}</button>)}
              </div>}
            </li>}
            </ul>
          </section>}

          {result.interpretation && <details className="sw-assistant-interpretation" aria-label="질문 해석">
            <summary>질문 해석 상세</summary>
            <ul>{result.interpretation.items.map(item => <li key={item.field}>
              <span className="sw-assistant-chip-label">{item.label}</span> <strong>{item.text}</strong>
              {!!item.alternatives?.length && <span className="sw-assistant-alternatives">{item.alternatives.map(alt =>
                <button key={String(alt.value)} type="button" disabled={pending} onClick={() => correct(item, alt.value)}>{alt.text}</button>)}</span>}
            </li>)}</ul>
            {result.interpretation.unexplained.length > 0 && <p className="sw-assistant-muted">해석에 반영하지 못한 표현: {result.interpretation.unexplained.join(', ')}</p>}
            {result.interpretation.notes.map(note => <p key={note} className="sw-assistant-muted">{note}</p>)}
            {result.interpretation.suggestions.length > 0 && <div className="sw-assistant-choices" role="group" aria-label="비슷한 확정 질문">
              {result.interpretation.suggestions.map(suggestion => <button key={suggestion.text} type="button" disabled={pending} onClick={() => submit(asked, suggestion.override)}>{suggestion.text}</button>)}
            </div>}
            <div className="sw-assistant-feedback" aria-label="답변 평가">
              {feedback === 'sent' ? <span className="sw-assistant-muted">의견을 받았습니다. 검토 후 개선에 반영합니다.</span> : <>
                <button type="button" aria-label="정확함" aria-pressed={feedback === 'up'} onClick={() => void sendFeedback('up')}><ThumbsUp size={15} /></button>
                <button type="button" aria-label="틀림" aria-pressed={feedback === 'down'} onClick={() => void sendFeedback('down')}><ThumbsDown size={15} /></button>
                {feedback === 'down' && <span className="sw-assistant-alternatives">어디가 틀렸나요? {[['domain', '대상'], ['status', '상태'], ['scope', '범위'], ['period', '기간'], ['keyword', '검색 대상'], ['answer', '답변 내용']].map(([field, text]) =>
                  <button key={field} type="button" onClick={() => void sendFeedback('down', field)}>{text}</button>)}</span>}
              </>}
            </div>
          </details>}
          </details> : null}

          {result.sources.length > 0 ? <details className="sw-assistant-sources" open={result.presentation === 'list' || result.presentation === 'count' || undefined}>
            <summary>{result.presentation === 'list' || result.workSummary ? '업무 목록' : '관련 원문'} <span>{Math.min(shown, result.sources.length)}{` / ${result.workSummary?.total ?? result.sources.length}건`}</span></summary>
            <ul>{result.sources.slice(0, shown).map(source => <li key={source.route}>
              <a href={'#' + source.route} onClick={closeForLink}>
                <FileText size={16} aria-hidden="true" />
                <div className="sw-assistant-source-content">
                  <span className="sw-assistant-source-title">{source.title}</span>
                  <small>{source.context}{source.date && ` · ${source.date}`}
                    {source.approvalStatus && <b className={'sw-assistant-status-' + source.approvalStatus.toLowerCase()}>{approvalLabels[source.approvalStatus]}</b>}</small>
                  {source.excerpt && result.presentation !== 'list' && <p className="sw-assistant-excerpt">{source.excerpt}</p>}
                </div>
                <ArrowRight size={14} aria-hidden="true" />
              </a>
            </li>)}</ul>
            {shown < result.sources.length ? <button type="button" className="sw-secondary" onClick={() => setShown(n => n + listStep)}>
              더 보기 ({Math.min(listStep, result.sources.length - shown)}건)
            </button> : result.workSummary?.nextCursor && <button type="button" className="sw-secondary" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? '불러오는 중…' : '더 보기'}
            </button>}
          </details> : !result.answer && <p className="sw-assistant-notice" role="status">
            관련 업무나 회의를 찾지 못했습니다. 예: “이번 주 내 업무”, “우리 팀 오늘 마감인 업무”, “어제 일일회의 내용”처럼 기간·팀·업체명을 넣어 물어보세요.</p>}
        </>}
        </AssistantErrorBoundary>
      </div>

      <form className="sw-assistant-composer" onSubmit={ask}>
        <label htmlFor="assistant-question" className="sw-assistant-sr">업무나 회의에 대해 물어보세요</label>
        <textarea id="assistant-question" rows={2} maxLength={500} value={question} disabled={pending}
          placeholder="업무나 회의에 대해 물어보세요" title="Enter 전송 · Shift+Enter 줄바꿈"
          onChange={event => setQuestion(event.target.value)} onKeyDown={onKeyDown} />
        <button className="sw-primary" disabled={pending || loadingMore || !question.trim()}><Send size={16} aria-hidden="true" /> 질문하기</button>
      </form>
    </section>
  </Container>
}
