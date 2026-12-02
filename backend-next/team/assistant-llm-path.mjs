// LLM 중심 경로 실험(2026-12-02, 4단계 착수 전 비교용). 기본 경로는 바꾸지 않는다.
// 개발 서버(NODE_ENV=development|test)에서 헤더 X-Assistant-Eval-Engine: llm:<모델>일 때만 쓰인다(운영 빌드에서는 무시).
// 구조: ① LLM이 질문을 읽고 도구 호출 목록을 JSON 스키마로 낸다(온도 0) → ② 인자를 Query Plan으로 옮겨 기존 검증기(Query Plan 검증·실행 전 검증기)를
// 통과시킨 뒤 기존 실행기로 실행 → ③ LLM이 확인된 사실로 답 문장을 쓴다. 숫자·권한·SQL은 LLM이 정하지 않는다.
import { STATUS_SETS, calendarRange, relativeWindow } from './assistant-work-definitions.mjs'

const MODELS = new Set(['qwen2.5:1.5b', 'qwen2.5:3b', 'qwen2.5:7b'])
export function llmEngineOf(request) {
  if (!['development', 'test'].includes(process.env.NODE_ENV)) return null
  const raw = request?.headers?.get?.('x-assistant-eval-engine') ?? ''
  const model = raw.startsWith('llm:') ? raw.slice(4) : null
  return MODELS.has(model) ? model : null
}

const statusEnum = ['all', 'open', 'done', 'progress', 'waiting', 'done+progress', 'done+waiting']
const planSchema = {
  type: 'object', required: ['calls'], additionalProperties: false,
  properties: {
    calls: { type: 'array', minItems: 1, maxItems: 3, items: {
      type: 'object', required: ['tool', 'args'], additionalProperties: false,
      properties: {
        tool: { type: 'string', enum: ['work', 'meeting_count', 'ask'] },
        args: { type: 'object', additionalProperties: false, properties: {
          scope: { type: 'string', enum: ['my_team', 'self', 'company'] },
          status: { type: 'string', enum: statusEnum },
          overdue: { type: 'boolean' },
          companies: { type: 'array', items: { type: 'string' } },
          exclude_companies: { type: 'array', items: { type: 'string' } },
          keyword: { type: 'string' },
          exclude_keywords: { type: 'array', items: { type: 'string' } },
          period_start: { type: 'string' }, period_end: { type: 'string' },
          date_field: { type: 'string', enum: ['due', 'overlap', 'completed'] },
          intent: { type: 'string', enum: ['list', 'count'] },
          approval: { type: 'string', enum: ['APPROVED', 'PENDING', 'DRAFT', 'any'] },
          question: { type: 'string' },
        } },
      } } },
  },
}
const answerSchema = { type: 'object', required: ['answer'], additionalProperties: false, properties: { answer: { type: 'string' } } }

function systemPrompt({ today, teamName, companies }) {
  const week = calendarRange('thisWeek', today), last = calendarRange('lastWeek', today), next = calendarRange('nextWeek', today)
  const month = calendarRange('thisMonth', today), lastMonth = calendarRange('lastMonth', today)
  return [
    '너는 사내 업무 조회 도구를 호출하는 계획기다. 사용자의 한국어 질문을 읽고 필요한 도구 호출만 JSON으로 낸다. 숫자는 만들지 않는다.',
    `오늘은 ${today}. 이번 주 ${week.start}~${week.end}, 지난주 ${last.start}~${last.end}, 다음 주 ${next.start}~${next.end}, 이번 달 ${month.start}~${month.end}, 지난달 ${lastMonth.start}~${lastMonth.end}.`,
    `‘N일 이내’·‘앞으로 N일’은 ${today}부터 N일 뒤까지(양 끝 포함, 예: 7일 이내 = ${relativeWindow(today, 7).start}~${relativeWindow(today, 7).end}).`,
    `사용자 소속 팀: ${teamName ?? '없음'}. ‘우리 팀’은 scope=my_team, ‘내 업무’는 scope=self, ‘회사 전체·전사’는 scope=company.`,
    `업무 상태: done(완료), progress(진행 중), waiting(대기·시작 안 함). open(미완료) = progress+waiting. 상태를 말하지 않으면 all. ${Object.keys(STATUS_SETS).join(', ')} 중 하나.`,
    '기한 초과(기한 넘긴·지난·지연된)는 overdue=true이고 상태는 open이다. ‘마감’ 기간은 date_field=due.',
    `등록 업체: ${companies.join(', ')}. 업체 이름은 companies(포함) 또는 exclude_companies(빼고·말고·제외)에 넣는다. 등록 업체가 아닌 낱말은 keyword 또는 exclude_keywords.`,
    '‘몇 건’이면 intent=count, 목록이면 list. 회의록·결재 건수는 tool=meeting_count(approval: 승인=APPROVED, 결재 대기=PENDING, 초안=DRAFT, 말하지 않으면 any).',
    '한 질문에 서로 다른 요청이 여러 개면 calls를 여러 개 낸다(예: 업무 건수 + 회의록 건수). 각 호출은 자기 조건만 갖는다.',
    '이전 대화 조건이 주어지면, 짧은 후속 질문(“네이버는?”, “그중 대기는?”)은 이전 조건을 이어받아 바뀐 부분만 바꾼다.',
    '무엇을 원하는지 정할 수 없으면 tool=ask, args.question에 한 가지 확인 질문을 쓴다.',
  ].join('\n')
}

async function chat(model, messages, format) {
  const started = performance.now()
  const response = await fetch(`${process.env.OLLAMA_URL ?? 'http://ollama:11434'}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false, format, options: { temperature: 0, seed: 1 }, keep_alive: '10m' }), signal: AbortSignal.timeout(180000) })
  const data = await response.json()
  const ms = Math.round(performance.now() - started)
  try { return { value: JSON.parse(data.message?.content ?? ''), ms } } catch { return { value: null, ms, formatError: true } }
}

// 도구 호출 목록을 얻는다. 형식 위반(스키마 밖, JSON 아님)은 세어 두고 확인 질문으로 처리한다.
export async function llmPlanCalls(model, question, { today, teamName, companies, context }) {
  const messages = [{ role: 'system', content: systemPrompt({ today, teamName, companies }) },
    { role: 'user', content: context ? `이전 대화 조건: ${JSON.stringify(context)}\n질문: ${question}` : `질문: ${question}` }]
  const out = await chat(model, messages, planSchema)
  const calls = Array.isArray(out.value?.calls) ? out.value.calls.filter(c => ['work', 'meeting_count', 'ask'].includes(c?.tool)) : []
  return { calls, ms: out.ms, formatError: out.formatError || !calls.length }
}

// LLM 인자 → 업무 Query Plan 원형(검증 전). 검증은 호출하는 쪽이 validateQueryPlan으로 한다.
export function workPlanFromArgs(args, { today, viewerName }) {
  const status = args.status && args.status.includes('+') ? { include: args.status.split('+') } : args.status ?? 'all'
  const period = args.period_start || args.period_end
    ? { ...(args.period_start && { start: args.period_start }), ...(args.period_end && { end: args.period_end }), field: args.date_field ?? 'overlap' } : null
  const scope = args.scope === 'company' ? 'company' : args.scope === 'my_team' ? 'team' : 'authorized'
  return { version: 1, domain: 'work', intent: args.intent === 'count' ? 'count' : 'list', scope,
    filters: { team: scope === 'team' ? '우리팀' : null, person: args.scope === 'self' ? viewerName : null, keyword: args.keyword || null,
      ...(args.companies?.length && { companies: args.companies }), ...(args.exclude_companies?.length && { excludeCompanies: args.exclude_companies }),
      excludeKeywords: args.exclude_keywords ?? [], status: args.overdue ? (status === 'all' || status === 'done' ? 'open' : status) : status,
      overdue: Boolean(args.overdue), period },
    groupBy: null, sort: null, ...(today && {}) }
}

export function meetingPlanFromArgs(args) {
  const period = args.period_start || args.period_end ? { start: args.period_start ?? args.period_end, end: args.period_end ?? args.period_start, field: 'meeting' } : null
  return { version: 1, domain: 'meeting', intent: 'count', scope: args.scope === 'company' ? 'company' : args.scope === 'my_team' ? 'team' : 'authorized',
    filters: { team: args.scope === 'my_team' ? '우리팀' : null, period, meetingKind: null, approvalStatus: args.approval && args.approval !== 'any' ? args.approval : null } }
}

// 답 문장의 숫자가 모두 확인된 사실(JSON) 안의 숫자인가. 하나라도 지어낸 숫자가 있으면 false(호출 쪽이 규칙 문장으로 바꾼다).
export function answerNumbersFit(answer, facts) {
  const known = new Set(JSON.stringify(facts ?? []).match(/\d+/gu) ?? [])
  return (String(answer ?? '').match(/\d+/gu) ?? []).every(n => known.has(n))
}

export async function llmAnswer(model, question, facts) {
  const out = await chat(model, [
    { role: 'system', content: '너는 사내 업무 비서다. 주어진 사실(JSON)만 써서 질문에 한국어 1~3문장으로 답한다. 사실에 없는 숫자·원인·이름을 만들지 않는다.' },
    { role: 'user', content: `질문: ${question}\n사실: ${JSON.stringify(facts)}` }], answerSchema)
  return { answer: typeof out.value?.answer === 'string' ? out.value.answer : null, ms: out.ms, formatError: out.formatError || typeof out.value?.answer !== 'string' }
}
