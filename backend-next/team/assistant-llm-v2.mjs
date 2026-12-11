// 질문 이해 스키마 v2(2026-12-04, docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md §3·§4·§9·§10).
// v1(assistant-llm-path.mjs)은 그대로 운영하고, v2는 재학습 뒤 켠다. 이 파일은 스키마·프롬프트와 action별 어댑터(요청 → 기존 도구 호출)만 둔다.
// 원칙: 평평한 스키마, 모든 항목 필수, 근거 말(*_text)을 먼저 옮겨 적고 값을 고른다. 날짜·이름 확인·권한·SQL은 서버.
// 어댑터는 질문 원문을 다시 해석하지 않는다(기간 말 해석은 v1과 같은 periodOf만 쓴다).
import { assistOn } from './assistant-server-assists.mjs'
import { LlmRequestError, PERIODS, companiesInQuestion, periodOf, workPlanFromRequest } from './assistant-llm-path.mjs'
import { canonicalPeriod, canonicalWork } from './assistant-canonical.mjs'
// 기간: v3 구조 스위치(ctx.arch)면 확정 실행 계획의 날짜 정책(질문 원문을 다시 읽지 않음), 아니면 기존 periodOf
const periodFor = (r, { today, context, question, arch }) => arch ? canonicalPeriod(r, { today, context, question }).range : periodOf(r, { today, context, question })

export const ACTIONS_V2 = ['work', 'meeting', 'report', 'org', 'ask', 'unsupported']
const fields = ['action', 'scope', 'team', 'person', 'status_text', 'status', 'overdue', 'period_text', 'period', 'days', 'date_field', 'output', 'group_by', 'sort',
  'include_companies', 'exclude_companies', 'keyword', 'meeting_kind', 'approval', 'report_target', 'org_target', 'clarify']
const requestSchemaV2 = {
  type: 'object', additionalProperties: false, required: fields,
  properties: {
    action: { type: 'string', enum: ACTIONS_V2 },
    scope: { type: 'string', enum: ['my_team', 'self', 'company'] },
    team: { type: 'string' },
    person: { type: 'string' },
    status_text: { type: 'string' },
    status: { type: 'string', enum: ['all', 'open', 'done', 'progress', 'waiting'] },
    overdue: { type: 'boolean' },
    period_text: { type: 'string' },
    period: { type: 'string', enum: PERIODS },
    days: { type: 'integer' },
    date_field: { type: 'string', enum: ['due', 'overlap', 'completed'] },
    output: { type: 'string', enum: ['count', 'list', 'detail', 'group_count'] },
    group_by: { type: 'string', enum: ['none', 'person', 'company', 'status', 'team'] },
    sort: { type: 'string', enum: ['none', 'due_asc', 'due_desc', 'recent'] },
    include_companies: { type: 'array', items: { type: 'string' } },
    exclude_companies: { type: 'array', items: { type: 'string' } },
    keyword: { type: 'string' },
    meeting_kind: { type: 'string', enum: ['any', 'daily', 'weekly'] },
    approval: { type: 'string', enum: ['any', 'PENDING', 'DRAFT', 'APPROVED', 'MINE'] },
    report_target: { type: 'string', enum: ['none', 'missing', 'submitted', 'content'] },
    org_target: { type: 'string', enum: ['none', 'members', 'teams'] },
    clarify: { type: 'string' },
  },
}
// 넓힌 형식(e4, 2026-12-11, ASSISTANT_V2_WIDE=1일 때만): ① 후속에서도 요청 둘(비교) ② include_zero 칸 ③ previous + period_text로 앞 기간 경계만 바꾸기.
// e4로 학습한 모델에서만 켠다(e3는 이 형식을 배우지 않았다).
export const wideContract = () => process.env.ASSISTANT_V2_WIDE === '1'
const wideItems = { ...requestSchemaV2, required: [...requestSchemaV2.required, 'include_zero'], properties: { ...requestSchemaV2.properties, include_zero: { type: 'boolean' } } }
export function planSchemaV2({ hasContext, wide = false }) {
  const base = wide ? wideItems : requestSchemaV2
  const items = hasContext ? base : { ...base, properties: { ...base.properties, period: { type: 'string', enum: PERIODS.filter(p => p !== 'previous') } } }
  return { type: 'object', additionalProperties: false, required: ['requests'], properties: { requests: { type: 'array', minItems: 1, maxItems: hasContext && !wide ? 1 : 2, items } } }
}

export const BASE_V2 = { action: 'work', scope: 'my_team', team: '', person: '', status_text: '', status: 'all', overdue: false, period_text: '', period: 'none', days: 0, date_field: 'overlap',
  output: 'list', group_by: 'none', sort: 'none', include_companies: [], exclude_companies: [], keyword: '', meeting_kind: 'any', approval: 'any', report_target: 'none', org_target: 'none', clarify: '' }
// 넓힌 형식(e4)의 학습 목표 모양: include_zero가 늘 있다
export const BASE_V2_WIDE = { ...BASE_V2, include_zero: false }

export const SYSTEM_V2 = [
  '너는 사내 업무 비서에게 온 질문을 조회 요청 JSON으로 바꾸는 변환기다. 답하지 말고 JSON만 낸다. 모든 항목을 반드시 채운다.',
  'action: work(업무 목록·건수·집계) | meeting(회의록 목록·건수·내용, 회의록 결재) | report(주간 업무보고 제출 현황·미제출자·내용) | org(팀원 명단·인원·부서 목록) | ask(무엇을 원하는지 정할 수 없을 때. clarify에 확인 질문) | unsupported(조회로 답할 수 없는 요청: 등록·수정·삭제·승인 처리, 개인 평가, 예측·전망, 잡담. clarify에 이유)',
  '결재는 회의록 결재다: “결재 대기·결재할 문서·사인 기다리는 것”은 meeting. 업무보고·주간보고·보고 제출은 report. 업무 이름에 ‘보고서’·‘회의’ 같은 말이 있으면 keyword이고 action은 work.',
  'scope: my_team(우리 팀) | self(내·나의·제) | company(회사 전체·전사). team: 질문에 나온 다른 팀 이름 그대로, 우리 팀이면 "".',
  'person: 질문에 나온 직원 이름(“질문에 나온 직원” 목록에 있는 이름)만. 없으면 "". 직원 이름은 업체 칸에 넣지 않는다.',
  'status_text: 업무 상태를 가리키는 말을 그대로 옮겨 적는다. status: done | progress | waiting | open(미완료=진행+대기) | all(상태 말이 없을 때만). overdue: 기한 지난·밀린이면 true.',
  'period_text: 기간을 가리키는 말을 그대로. period: 토큰. “N일 안에”는 next_days + days=N. 없으면 none. 이전 조건의 기간을 그대로 쓰면 previous.',
  'date_field(work만): 완료한 기간이면 completed. 미완료(안 끝난·남은·해야 할)는 기간에 ‘잡힌·걸린·일정·~에 있는’이 붙을 때만 overlap, 그 외 due. 상태 말이 없으면 마감이면 due, 그 외 overlap.',
  'output: 몇 건·몇 명·있어?면 count, 보여줘·목록·누구면 list, 회의록·업무보고의 내용·결정·이슈·원문을 읽고 싶으면 detail, 사람별·업체별·상태별·팀별로 나눈 건수면 group_count(그때 group_by).',
  'sort: “마감 먼저·빠른 순”이면 due_asc, “먼 순”이면 due_desc, “최신 거부터”면 recent. 두 대상을 비교(“A랑 B 중”)하면 대상마다 요청을 하나씩 만든다.',
  'include_companies / exclude_companies: “질문에 나온 업체”에 있는 이름만. keyword: 업체·상태·기간이 아닌 주제어(회의록이면 안건·내용에서 찾을 말).',
  'meeting_kind: 일일회의 daily, 주간회의 weekly, 말 없음 any. approval: 결재 대기 PENDING, 초안·임시저장 DRAFT, 승인 완료 APPROVED, 내가 결재해야 할 것 MINE, 말 없음 any.',
  'report_target: 낸 사람·제출 현황 submitted, 안 낸 사람 missing, 보고 내용·이슈 content. “누가 냈어”는 submitted, “업무보고 보여줘”처럼 보여 달라고만 하면 content. org_target: 명단·인원 members(인원수면 output=count), 부서 목록 teams.',
  '서로 다른 요청 두 개면 requests에 두 개. “이전 조건”이 있으면 바뀐 부분만 바꾸고 나머지는 이어받는다(이전 action도 이어받는다).',
  '이전 조건이 목록(여러 요청)이면 같은 수의 요청을 같은 순서로 만들고, 각각 바뀐 부분만 바꾼다. 질문이 대상을 하나로 좁히면 그 요청 하나만.',
  '업체처럼 보여도 “질문에 나온 업체”에 없는 이름은 include_companies에 넣지 말고 keyword에 넣는다.',
  '회의록의 작성자·결재자·결재가 어디까지 갔는지를 물어도 meeting output=detail. 업무보고 제출률·전체 인원은 report 요청 하나(답에 전체 인원이 함께 나온다).',
  'org: 직원 이름이 있으면 그 사람의 소속·직책 조회(person에 이름, org_target=members). 부서 이름 일부로 부서를 거르면(“기술영업으로 시작하는 부서”·“서울지사”) org_target=teams + keyword.',
  '“제일 급한 것 하나”·“가장 최근 것”은 sort로 나타낸다(개수 제한 칸은 없다). 묶음 건수(group_count)는 늘 많은 순으로 나온다.',
].join('\n')
export const SYSTEM_V2_WIDE = [SYSTEM_V2,
  'include_zero: 업체별·상태별처럼 나눈 건수에서 0건인 업체·상태도 줄로 보여 달라면 true(“0건도 넣어서”·“없는 거래처도”). 그 외 false.',
  '이전 조건이 있어도 두 대상을 비교하면(“그 전날 건이랑 비교”) 요청 두 개: 앞 기간은 period=previous, 새 기간은 그 말을 period_text에(“그 전날”).',
  '이전 기간의 끝이나 시작만 바꾸면(“9일까지로 줄여”·“15일부터로 바꿔”) period=previous에 바꾼 경계를 period_text로 함께 적는다(“9일까지”).',
].join('\n')

// 별칭(‘케이티’·‘도윤씨’)으로 물어도 ‘질문에 나온 업체·직원’에는 정식 이름을 보여 준다. LLM은 이 정식 이름을 칸에 쓴다.
const userTextV2 = (question, companies, context, people = [], { companyAliases = null, personAliases = null } = {}) =>
  `${context ? `이전 조건: ${JSON.stringify(context)}\n` : ''}질문에 나온 업체: ${companiesInQuestion(question, companies, companyAliases).join(', ') || '없음'}\n질문에 나온 직원: ${companiesInQuestion(question, people, personAliases).join(', ') || '없음'}\n질문: ${question}`

// 파인튜닝 모델용(예시 없음). 학습 데이터도 이 형식으로 만든다.
export function planMessagesV2(question, { companies, context, people = [], companyAliases = null, personAliases = null, wide = false }) {
  return [{ role: 'system', content: wide ? SYSTEM_V2_WIDE : SYSTEM_V2 }, { role: 'user', content: userTextV2(question, companies, context, people, { companyAliases, personAliases }) }]
}

// ── meeting 어댑터: 요청 → assistant-meeting-tools.mjs 도구 호출 ──
// 목록·건수(검색어 없음) → 도구 { name, plan }. 내용(detail)·검색어 → { content }(runMeetingContent). 내가 결재할 것(MINE) → { mine }(runMyApprovals).
// 묶음 건수는 아직 { unsupported }.
export function meetingToolCall(request, { today, context = null, question = '', arch = false }) {
  const r = { ...BASE_V2, ...request }
  if (r.action !== 'meeting') throw new TypeError('meeting 요청이 아닙니다.')
  if (r.output === 'group_count') return { unsupported: '회의록 묶음 건수는 아직 지원하지 않는다.' }
  const range = periodFor(r, { today, context, question, arch })
  const period = range ? { ...(range.start && { start: range.start }), ...(range.end && { end: range.end }) } : null
  const meetingKind = r.meeting_kind === 'any' ? null : r.meeting_kind
  const team = r.team.trim()
  // 회의록에는 업체 칸이 없다(2026-12-11, persona P4-06 ‘셀트리온 쪽 회의한 거’): 업체 하나를 적고 검색어가 없으면 본문에서 그 업체 이름을 찾는다.
  // 예전에는 말없이 버려 업체와 무관한 회의록을 냈다.
  const companies = r.include_companies ?? []
  const keyword = r.keyword.trim() || (companies.length === 1 ? String(companies[0]).trim() : '')
  if (r.approval === 'MINE') return { mine: { period, meetingKind, output: r.output === 'count' ? 'count' : 'list' } }
  if (r.output === 'detail' || keyword) {
    return { content: { scope: r.scope === 'company' && !team ? 'company' : 'team', team: team || '우리팀', period, meetingKind,
      approval: r.approval === 'any' ? null : r.approval, keyword, output: r.output, order: r.sort === 'due_asc' ? 'asc' : 'desc' } }
  }
  const toolPeriod = period && { ...period, field: 'meeting' }
  const approval = r.approval === 'any' ? null : r.approval.toLowerCase()
  // 결재 도구는 상태가 필수다(대기·초안). 승인 완료는 회의록 도구에 결재 상태 조건으로 건다.
  const domain = approval === 'pending' || approval === 'draft' ? 'approval' : 'meeting'
  const intent = r.output === 'count' ? 'count' : 'list'
  const scope = r.scope === 'company' && !team ? 'company' : 'team'
  const plan = { version: 1, domain, intent, scope,
    filters: { team: scope === 'team' ? team || '우리팀' : null, period: toolPeriod, meetingKind, approvalStatus: approval },
    ...(intent === 'list' && r.sort === 'recent' ? { sort: { field: 'meeting', direction: 'desc' } } : {}) }
  const name = `${intent === 'count' ? 'count' : 'get'}_${domain === 'approval' ? 'approvals' : 'meetings'}`
  return { name, plan }
}

// ── org 어댑터: 요청 → 조직 조회 대상(실행은 assistant-llm-v2-exec.mjs) ──
// members: 명단(팀 없음 = 우리 팀, scope company = 전사 명단). 인원수는 members + output=count. teams: 부서 목록(항상 회사 전체, scope 무시).
// 팀장·대표 같은 직책 질문은 v2 초안에 칸이 없다(조사서 org 절): 지금은 명단으로 답하고 직책을 함께 보인다.
// 부서별 인원(‘부서별 인원’·‘팀별로 몇 명’): 학습 데이터에 없던 표현이라 모델이 우리 팀 인원수로 읽었다(2026-12-04 브라우저). 팀 이름·사람이 없으면 부서 목록(부서마다 인원)으로 답한다.
const perTeamCue = /(?:부서|팀)\s*(?:별|마다)|각\s*(?:부서|팀)/u
export function orgCall(request, question = '') {
  const r = { ...BASE_V2, ...request }
  if (r.action !== 'org') throw new TypeError('org 요청이 아닙니다.')
  // 부서별 인원(2026-12-11): 모델이 명단·인원을 부서별로 묶으라고 하면(group_by=team) 부서 목록(부서마다 인원)으로 답한다. 모델이 정한 칸을 따른다.
  if (r.org_target === 'members' && !r.person.trim() && !r.team.trim() && r.group_by === 'team') return { op: 'teams' }
  if (r.org_target === 'members' && !r.person.trim() && !r.team.trim() && assistOn('per-team') && perTeamCue.test(question)) return { op: 'teams' }
  // R1(2026-12-04): 부서 이름 일부로 거르기(‘기술영업으로 시작하는’·‘서울지사’) = teams + keyword. 사람 이름이 있으면 그 사람의 소속 조회(범위 무시).
  if (r.org_target === 'teams') return { op: 'teams', ...(r.keyword.trim() ? { keyword: r.keyword.trim() } : {}) }
  if (r.person.trim()) return { op: 'whois', person: r.person.trim() }
  const team = r.team.trim()
  const company = r.scope === 'company' && !team
  return { op: r.output === 'count' ? 'headcount' : 'members', team: company ? null : team || '우리팀', company }
}

// ── work 집계 어댑터: output=group_count → 기존 통계(/api/assistant/run feature=stats와 같은 입력, team-assistant.mjs assistantStats) ──
// 권한·팀 확인·열람 조건은 통계 쪽(prepareWork·workFilter)이 맡는다. 목록·건수(group_count 아님)는 v1 workPlanFromRequest 경로를 그대로 쓴다.
export function workGroupCall(request, ctx) {
  const { today, context = null, question = '', arch = false } = ctx
  const r = { ...BASE_V2, ...request }
  if (r.action !== 'work' || r.output !== 'group_count') throw new TypeError('work 집계 요청이 아닙니다.')
  if (r.group_by === 'none') return { unsupported: '무엇별로 나눌지(담당자·업체·상태·팀)가 없습니다.' }
  const team = r.team.trim()
  const scope = r.scope === 'self' ? 'self' : team ? 'team' : r.scope === 'company' ? 'company' : 'my_team'
  if (arch) {
    const { plan } = canonicalWork({ ...r, output: 'list' }, ctx)
    const f = plan.filters
    if (r.scope === 'self' && f.person && ctx.viewerName && f.person !== ctx.viewerName && !String(ctx.viewerName).startsWith(f.person))
      throw new LlmRequestError('person', `내 업무와 ‘${f.person}’ 담당 업무를 함께 받았습니다. 누구의 업무를 셀지 말씀해 주세요.`)
    const archScope = r.scope === 'self' ? 'self' : f.team && f.team !== '우리팀' ? 'team' : plan.scope === 'company' ? 'company' : 'my_team'
    return { feature: 'stats', plan, params: { scope: archScope, ...(archScope === 'team' ? { team: f.team } : {}), groupBy: r.group_by, status: f.status,
      ...(f.period ? { period: `${f.period.start ?? ''}~${f.period.end ?? ''}`, dateField: f.period.field } : {}), ...(f.overdue ? { overdue: 'yes' } : {}),
      ...(f.companies?.length ? { company: f.companies.join('\n') } : {}), ...(f.excludeCompanies?.length ? { excludeCompany: f.excludeCompanies.join('\n') } : {}),
      ...(f.person && archScope !== 'self' ? { person: f.person } : {}), ...(f.keyword ? { keyword: f.keyword } : {}) } }
  }
  const range = periodFor(r, { today, context, question, arch })
  const params = { scope, ...(scope === 'team' ? { team } : {}), groupBy: r.group_by, status: r.overdue && ['all', 'done'].includes(r.status) ? 'open' : r.status,
    ...(range ? { period: `${range.start ?? ''}~${range.end ?? ''}`, dateField: r.date_field } : {}),
    ...(r.overdue ? { overdue: 'yes' } : {}),
    ...(r.include_companies.length ? { company: r.include_companies.join('\n') } : {}),
    ...(r.exclude_companies.length ? { excludeCompany: r.exclude_companies.join('\n') } : {}),
    ...(r.person.trim() ? { person: r.person.trim() } : {}), ...(r.keyword.trim() ? { keyword: r.keyword.trim() } : {}) }
  return { feature: 'stats', params }
}

// ── report 어댑터: 요청 → 업무보고 조회(실행은 assistant-llm-v2-exec.mjs runReport) ──
// 업무보고는 주(월요일 시작) 단위다. 기간이 없으면 이번 주, 기간이 두 주 이상에 걸치면 한 주를 정해 달라고 한다.
// status(submitted·missing): 전 직원 조회(§10). 팀 없음 = 우리 팀, scope company = 전 부서.
// content: 기존 화면 권한(본인 개인 보고, 팀장·관리자는 팀원 제출본, 팀 보고는 게시본). person=self는 본인 보고.
const mondayOf = day => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10) }
export function reportCall(request, { today, context = null, question = '', arch = false }) {
  const r = { ...BASE_V2, ...request }
  if (r.action !== 'report') throw new TypeError('report 요청이 아닙니다.')
  // 업무보고 종류를 비워 두면(2026-12-11, 용어집 report-show): 몇 명인지 묻는 건수는 제출 현황, 그 밖에는 내용
  const target = r.report_target === 'none' ? r.output === 'count' ? 'submitted' : 'content' : r.report_target
  const range = periodFor(r, { today, context, question, arch })
  if (range && (!range.start || !range.end || mondayOf(range.start) !== mondayOf(range.end))) {
    return { unsupported: '업무보고는 한 주씩 조회할 수 있어요. 어느 주인지 정해 주세요.' }
  }
  const week = mondayOf(range?.start ?? today)
  const team = r.team.trim(), person = r.person.trim()
  if (target === 'content') return { op: 'content', week, team: team || '우리팀', person: person || (r.scope === 'self' ? 'self' : '') }
  return { op: 'status', target, week, team: team || (r.scope === 'company' ? null : '우리팀'), count: r.output === 'count', person }
}

// ── work 목록·건수 어댑터: v1 workPlanFromRequest(상태·기간 정의, ‘내/제가’ 고정, 이름 확인)를 그대로 쓰고 정렬만 더한다 ──
// sort: due_asc·due_desc → 마감일 정렬(목록일 때만). recent는 업무에 등록일이 없어 정렬하지 않는다(기본 순서 = 마감일 빠른 순).
// ctx: { question, today, viewerName, companies, context, people } — v1과 같다.
export function workListCall(request, ctx) {
  const r = { ...BASE_V2, ...request }
  if (r.action !== 'work' || r.output === 'group_count') throw new TypeError('work 목록·건수 요청이 아닙니다.')
  if (ctx.arch) return canonicalWork(r, ctx).plan
  const plan = workPlanFromRequest({ ...r, output: r.output === 'count' ? 'count' : 'list' }, ctx)
  const direction = { due_asc: 'asc', due_desc: 'desc' }[r.sort]
  return direction && plan.intent === 'list' ? { ...plan, sort: { field: 'due', direction } } : plan
}

// ── 두 대상 비교(§9): “A랑 B 중 …”은 대상마다 work 요청 하나. 대상(사람·업체·팀)만 다르고 나머지 조건이 같으면 비교로 묶는다 ──
// 2~3개만. 조건이 서로 다르면 비교가 아니라 따로 묻는 질문이므로 null(각각 실행).
const targetKeys = ['person', 'include_companies', 'team', 'scope', 'keyword']
// ctx: 객체 하나 또는 (i) => ctx. 후속 비교면 요청 i는 이전 요청 i의 조건(serverContextV2(record, i))을 받아야 한다.
export function workCompareCall(requests, ctx) {
  const ctxOf = typeof ctx === 'function' ? ctx : () => ctx
  const works = requests.map(r => ({ ...BASE_V2, ...r }))
  if (works.length < 2 || works.length > 3 || works.some(r => r.action !== 'work' || r.output === 'group_count')) return null
  const rest = r => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !targetKeys.includes(k) && !k.endsWith('_text'))))
  if (new Set(works.map(rest)).size !== 1) return null
  const target = r => JSON.stringify(targetKeys.map(k => r[k]))
  if (new Set(works.map(target)).size !== works.length) return null
  const sort = works[0].sort
  const plans = works.map((r, i) => workListCall({ ...r, output: 'list', sort: 'due_asc' }, ctxOf(i)))
  const label = r => r.person.trim() || r.include_companies.join('·') || r.team.trim() || (r.keyword.trim() && `‘${r.keyword.trim()}’`) || { self: '나', my_team: '우리 팀', company: '회사 전체' }[r.scope]
  return { plans, labels: works.map(label), measure: sort === 'due_asc' || sort === 'due_desc' ? 'due' : 'count', direction: sort === 'due_desc' ? 'desc' : 'asc' }
}

// ── 후속 질문: 이전 턴 기록(turn record) ──
// 서버가 실제로 실행한 v2 요청(근거 말·clarify 제외)과 그 기간의 실제 날짜 범위(period_range)를 남긴다. 화면이 다음 질문에 그대로 돌려보낸다.
// 돌아온 기록은 사용자 입력이므로 readTurnRecordV2로 스키마 값만 받아들인다(아니면 이전 조건 없이 처리).
// LLM에는 shownContextV2(요청 하나면 객체, 비교처럼 여러 개면 배열)를 보여 주고, 어댑터에는 serverContextV2(v1 context 모양)를 넘긴다.
const carried = fields.filter(key => !key.endsWith('_text') && key !== 'clarify')
const rangeOf = range => range ? `${range.start ?? ''}~${range.end ?? ''}` : ''
// canonical(v3 A2, 스위치 켰을 때만): (요청, i) => { request, range } — 실행한 확정 값으로 기록하고 state: 'executed'를 단다.
export function turnRecordV2(requests, { today, contexts = [], question = '', canonical = null }) {
  const kept = requests.map(r => ({ ...BASE_V2, ...r })).filter(r => !['ask', 'unsupported'].includes(r.action)).slice(0, 3)
  if (!kept.length) return null
  // 확정 값을 만들지 못하면(보통 없음) 원래 요청을 성공 기록으로 남기지 않고 null(→ 이전 실행 계획 유지)
  if (canonical) {
    try {
      return { v: 2, state: 'executed', requests: kept.map((r, i) => { const entry = canonical(r, i)
        return { ...Object.fromEntries(carried.map(key => [key, entry.request[key]])), period_range: rangeOf(entry.range) } }) }
    } catch { return null }
  }
  const entries = kept.map((r, i) => {
    let range = null
    try { range = periodOf(r, { today, context: contexts[i] ?? contexts[0] ?? null, question }) } catch { range = null }
    return { ...Object.fromEntries(carried.map(key => [key, r[key]])), period_range: rangeOf(range) }
  })
  return { v: 2, requests: entries }
}

// 형식과 실제 달력 날짜(13월·99일 같은 값은 버림)를 함께 확인한다
const isDay = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
}
function readCarried(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const key of carried) {
    const spec = requestSchemaV2.properties[key], value = raw[key]
    if (spec.enum) { if (!spec.enum.includes(value)) return null }
    else if (spec.type === 'boolean') { if (typeof value !== 'boolean') return null }
    else if (spec.type === 'integer') { if (!Number.isInteger(value) || value < 0 || value > 366) return null }
    else if (spec.type === 'array') { if (!Array.isArray(value) || value.length > 5 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 40)) return null }
    else if (typeof value !== 'string' || value.length > 40) return null
    out[key] = value
  }
  if (['ask', 'unsupported'].includes(out.action)) return null
  const range = raw.period_range ?? ''
  if (typeof range !== 'string' || (range && !/^(?:\d{4}-\d{2}-\d{2})?~(?:\d{4}-\d{2}-\d{2})?$/u.test(range)) || range === '~') return null
  if (range && range.split('~').filter(Boolean).some(day => !isDay(day))) return null
  return { ...out, period_range: range }
}
// state(v3 A2): executed(실행 성공) · pending(확인 질문 대기) · failed(실행 실패·거절). 없으면 예전 기록(= executed).
// pending·failed는 마지막으로 실행한 계획(requests, 없으면 빈 배열)을 그대로 들고 간다.
const TURN_STATES = ['executed', 'pending', 'failed']
// 스위치를 끄면(arch false) 예전 계약 그대로: state는 무시하고, 빈 기록은 버린다(Codex A2 검토).
export function readTurnRecordV2(raw, { arch = false } = {}) {
  if (!raw || typeof raw !== 'object' || raw.v !== 2 || !Array.isArray(raw.requests) || raw.requests.length > 3) return null
  if (!arch) { if (!raw.requests.length) return null; const requests = raw.requests.map(readCarried); return requests.every(Boolean) ? { v: 2, requests } : null }
  if (raw.state !== undefined && !TURN_STATES.includes(raw.state)) return null
  if (!raw.requests.length && !['pending', 'failed'].includes(raw.state)) return null
  const requests = raw.requests.map(readCarried)
  if (!requests.every(Boolean)) return null
  if (raw.state === 'pending' && raw.periodChoices !== undefined) {
    const choices = raw.periodChoices
    if (!Array.isArray(choices) || !choices.length || choices.length > requests.length || !choices.every(choice =>
      choice && Number.isInteger(choice.index) && choice.index >= 0 && choice.index < requests.length
      && ['start', 'end'].includes(choice.field) && Array.isArray(choice.dates) && choice.dates.length === 2
      && choice.dates.every(day => typeof day === 'string' && isDay(day)) && choice.dates[0] < choice.dates[1])) return null
    if (new Set(choices.map(choice => choice.index)).size !== choices.length) return null
    return { v: 2, state: 'pending', requests, periodChoices: choices.map(({ index, field, dates }) => ({ index, field, dates })) }
  }
  // 후보 중 고르기(2026-12-09): 결과가 다른 두 해석이나 여러 부서 후보를 보여 주고 되물었을 때, 후보 요청(2~5개)을 들고 간다(요청 하나일 때만)
  if (raw.state === 'pending' && raw.readingChoices !== undefined) {
    if (!Array.isArray(raw.readingChoices) || raw.readingChoices.length < 2 || raw.readingChoices.length > 5 || requests.length !== 1) return null
    const choices = raw.readingChoices.map(readCarried)
    return choices.every(Boolean) ? { v: 2, state: 'pending', requests, readingChoices: choices } : null
  }
  // 다른 해석 버튼(2026-12-11): 답한 턴이 두 번째 해석을 버튼 이름과 함께 들고 간다. 다음 말이 그 버튼 이름이면 모델 없이 그 요청으로 조회한다.
  const alt = raw.alternative, altRequest = alt && typeof alt.label === 'string' && alt.label.trim() && alt.label.length <= 40 ? readCarried(alt.request) : null
  const extra = altRequest && raw.state !== 'pending' ? { alternative: { label: alt.label, request: altRequest } } : {}
  return raw.state ? { v: 2, state: raw.state, requests, ...extra } : { v: 2, requests, ...extra }
}

// LLM에 보여 줄 이전 조건: 기간은 토큰 그대로(이어받으려면 previous를 쓴다). 실제 날짜는 서버만 안다.
// v3(arch): 토큰으로 나타낼 수 없는 기간(근거 말로 계산한 날짜, 이어받은 날짜)은 실제 날짜(period_range)를 함께 보인다(Codex A2 검토).
export function shownContextV2(record, { arch = false } = {}) {
  if (!record?.requests.length) return null
  const shown = record.requests.map(({ period_range: range, ...request }) => arch && range && ['none', 'previous'].includes(request.period) ? { ...request, period_range: range } : request)
  return shown.length === 1 ? shown[0] : shown
}

// 어댑터(v1 workPlanFromRequest·periodOf)용 이전 조건. 요청 i는 이전 요청 i(없으면 마지막)를 이어받는다.
export function serverContextV2(record, index = 0) {
  if (!record?.requests.length) return null
  const r = record.requests[Math.min(index, record.requests.length - 1)]
  return { team: r.team || (r.scope === 'company' ? '회사 전체' : '우리팀'), name: r.person || null, status: r.status, overdue: r.overdue,
    companies: r.include_companies, excludeCompanies: r.exclude_companies, keyword: r.keyword || null, period: r.period_range || null, dateField: r.date_field, action: r.action }
}

// 다음 턴에 넘길 기록(사용자 결정 2026-12-04): 이번 턴이 확인 질문(ask)·지원 밖(unsupported)·실행 실패라 기록이 없으면 이전 기록을 그대로 넘긴다.
// 예: “KT 업무” → “날씨 어때?” → “그 중에 진행 중인 거”는 KT 조건을 이어받는다. previous는 readTurnRecordV2로 읽은 값.
// state(v3 A2, 스위치 켰을 때만): executed면 이번 실행 계획, pending·failed면 이전 실행 계획을 그 상태로 넘긴다.
export function nextTurnRecordV2(previous, requests, ctx, state = null) {
  if (!state) return (requests?.length ? turnRecordV2(requests, ctx) : null) ?? previous ?? null
  if (state === 'executed') { const made = requests?.length ? turnRecordV2(requests, ctx) : null; if (made) return made }
  // 확인 질문(pending, 2026-12-07): 되물은 질문의 조건(아직 실행 안 함)을 들고 가야 사용자의 답(“서울지사 김지우요”)을 그 조건에 반영해 다시 조회한다.
  // 확정 값을 만들지 못하면(이름을 못 찾아 되물은 경우 등) 원래 요청 그대로 둔다. 되물을 조건이 없으면(ask) 이전 계획을 들고 간다.
  if (state === 'pending' && requests?.length) {
    let made = null
    try { made = turnRecordV2(requests, ctx) ?? turnRecordV2(requests, { ...ctx, canonical: null }) } catch { made = null }
    if (made) return { ...made, state: 'pending' }
  }
  // 이번 실행을 기록하지 못했으면 이전 계획을 들고 가되, 계획이 하나도 없으면 실패로 둔다(빈 성공 기록 없음)
  const kept = previous?.requests ?? []
  return { v: 2, state: state === 'executed' ? (kept.length ? previous?.state ?? 'executed' : 'failed') : state, requests: kept }
}
