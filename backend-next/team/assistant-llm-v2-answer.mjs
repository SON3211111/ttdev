// 스키마 v2 경로(2026-12-04, 개발 서버 전용 플래그): 질문 → v2 요청(LLM) → 어댑터 → 기존 조회 코드 → 답.
// 켜는 조건: 개발 서버에서 LLM 경로 모델이 정해져 있고(ASSISTANT_BASIC_LLM_MODEL 또는 평가 헤더) ASSISTANT_LLM_V2=true. 기본은 꺼짐.
// 검증·경고(사용자 결정: 항상 유지): 서버 거절 규칙(예측·등록 요청), 원문 근거 대조(planDoubts), 두 번째 해석이 다르면 경고, 실행 뒤 독립 검산.
// v3(A4, ASSISTANT_V2_ARCH 켰을 때): planDoubts 대신 근거 확인(이름·검색어·기간) + 확정 값 기준 두 번째 해석 비교. 독립 검산·거절 규칙은 그대로.
// 후속 질문: 화면이 직전 응답의 turnV2를 돌려보낸다. 기록은 readTurnRecordV2로 스키마 값만 받아들이고, 후속 질문(followsUp)일 때만 LLM에 보인다.
// 실패 기록(시범 운영 학습용): ASSISTANT_V2_LOG에 파일 경로가 있으면 되묻기·지원 안 함·경고·확인 실패 턴을 JSONL로 남긴다(사용자 이름·ID는 남기지 않음).
import { appendFile } from 'node:fs/promises'
import { ACTIONS_V2, BASE_V2, wideContract, meetingToolCall, nextTurnRecordV2, orgCall, planMessagesV2, planSchemaV2, readTurnRecordV2, reportCall, serverContextV2,
  shownContextV2, workCompareCall, workGroupCall, workListCall } from './assistant-llm-v2.mjs'
import { runMeetingContent, runMyApprovals, runOrg, runReport, runWorkCompare, runWorkGroup, runWorkList } from './assistant-llm-v2-exec.mjs'
import { LlmRequestError, actionRequest, answerProblems, followsUp, forecastRequest, koreanDates, llmWriteAnswer, ollamaChat, planDoubts } from './assistant-llm-path.mjs'
import { companyAliasesFor, personAliasesFor } from './assistant-aliases.mjs'
import { anchoredShift, canonicalPeriod, canonicalRecordEntry, canonicalWork, periodEvidenceDoubts, PeriodChoiceError } from './assistant-canonical.mjs'
import { compareText, conditionText, rangeText, recordScopeFacts, workFacts, workHead } from './assistant-facts.mjs'
import { canViewAll } from './team-auth.mjs'
// A6.1 자리표 방식(assistant-answer-slots.mjs)은 채택률 급락(e2 24/103)으로 중단(사용자 결정 2026-12-07). A6 자유 문장 유지.
import { writeFactAnswer } from './assistant-answer-write.mjs'
import { directionDoubts, omissionDoubts } from './assistant-signals.mjs'
import { QueryPlanError, validateQueryPlan } from './assistant-query-plan.mjs'
import { MeetingToolError } from './assistant-meeting-tools.mjs'
import { glossarySwitchEdits, glossarySwitches } from './assistant-glossary.mjs'
import { assistOn } from './assistant-server-assists.mjs'
import { readingLabel } from './assistant-reading-choice.mjs'
const SOON_DUE = /곧\s*마감|마감\s*(?:임박|이\s*임박|이\s*다가|이\s*가까|가까운|앞둔|을\s*앞둔)|마감\s*직전/u
const WORK_KEYWORD_SWITCH = '검색어 빼고 다시 보기'
const GLOSSARY_SWITCH_LABELS = new Set(glossarySwitchEdits().map(([label]) => label))

// 평가 스크립트는 개발 서버에서 헤더 X-Assistant-Eval-Schema: v2로 켤 수 있다(화면 설정은 그대로).
export const llmV2Enabled = (request = null) => ['development', 'test'].includes(process.env.NODE_ENV)
  && (process.env.ASSISTANT_LLM_V2 === 'true' || request?.headers?.get?.('x-assistant-eval-schema') === 'v2')

const SCOPE_TEXT = '업무·회의록·업무보고·조직 정보 조회'
const meetingKindLabel = { daily: '일일회의', weekly: '주간회의' }
const approvalLabel = { APPROVED: '승인', PENDING: '결재 대기', DRAFT: '초안' }
const GROUP_WORD = { person: '담당자', company: '업체', status: '상태', team: '팀' }

// 두 해석이 같은지: 근거 말(*_text)·clarify는 비교하지 않는다
// 화면이 제안한 후속 질문 버튼(WorkAssistant.tsx followupQuestions): 직전 요청 하나를 정해진 대로 바꾼다. LLM을 부르지 않는다(2026-12-07 시연 점검: ‘기간 제한을 빼고’에 틀린 경고).
const chipEdits = new Map([
  ['그중 기간 제한을 빼고 다시 찾아줘', r => ({ ...r, period_text: '', period: 'none', days: 0 })],
  ['그중 기한이 지난 업무 알려줘', r => ({ ...r, overdue: true, status: ['all', 'done'].includes(r.status) ? 'open' : r.status })],
  ['그중 담당자별로 업무를 정리해 줘', r => ({ ...r, output: 'group_count', group_by: 'person' })],
  // 애매한 표현 목록의 ‘다른 기준으로 다시 보기’ 버튼(후속 5, assistant-glossary.mjs)
  ...glossarySwitchEdits(),
])
// v3(arch): 기간을 바꾸지 않는 버튼은 실행한 날짜를 그대로 잇는다(토큰이 none이어도 날짜가 있으면 previous). 기간을 빼는 버튼만 비운다.
export function chipRequests(question, previous, { arch = false } = {}) {
  const edit = chipEdits.get(question.trim())
  if (!edit || previous?.requests?.length !== 1 || previous.requests[0].action !== 'work') return null
  const { period_range: range, ...request } = previous.requests[0]
  const kept = arch && range ? { ...request, period: 'previous', period_text: '', days: 0 } : request
  return [edit({ ...BASE_V2, ...kept })]
}
const sameRoutes = (a, b) => JSON.stringify((a ?? []).map(s => s.route).sort()) === JSON.stringify((b ?? []).map(s => s.route).sort())
const meaning = requests => JSON.stringify(requests.map(r => Object.fromEntries(Object.entries({ ...BASE_V2, ...r }).filter(([key]) => !key.endsWith('_text') && key !== 'clarify'))))

// 후보 고르기 답: 순서(첫 번째·2번·뒤에 거) 또는 후보 부서 이름의 일부(‘서울지사’)가 한 후보에만 맞을 때
const ORDINALS = [/^(?:첫\s*번째|첫째|앞(?:에|의)?\s*(?:거|것)|1\s*번|①|1)$/u, /^(?:두\s*번째|둘째|2\s*번|②|2)$/u, /^(?:세\s*번째|셋째|3\s*번|③|3)$/u,
  /^(?:네\s*번째|넷째|4\s*번|④|4)$/u, /^(?:다섯\s*번째|다섯째|5\s*번|⑤|5)$/u]
function choicePick(text, choices) {
  const answer = text.trim().replace(/[.!?。]+$/u, '').replace(/\s*(?:으로|로)?\s*(?:볼게요|봐\s*줘|보여\s*줘|해\s*줘|할게요|요)$/u, '').trim()
  const n = ORDINALS.slice(0, choices.length).findIndex(re => re.test(answer))
  if (n >= 0) return n
  if (/^뒤(?:에|의)?\s*(?:거|것)$/u.test(answer) && choices.length === 2) return 1
  const k = value => String(value ?? '').replace(/\s+/gu, '')
  if (k(answer).length < 2) return null
  const hits = choices.map((c, i) => k(c.team).includes(k(answer)) ? i : -1).filter(i => i >= 0)
  return hits.length === 1 ? hits[0] : null
}
function dateChoice(text, dates) {
  const answer = text.trim().replace(/[.!?。]+$/u, '')
  if (/^(?:첫\s*번째|앞(?:에|의)?\s*거)(?:요)?$/u.test(answer)) return dates[0]
  if (/^(?:두\s*번째|뒤(?:에|의)?\s*거)(?:요)?$/u.test(answer)) return dates[1]
  const match = /^(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?(?:\s*(?:이후|부터|이전|전까지|까지))?(?:이?요)?$/u.exec(answer)
  if (!match) return null
  const [, year, month, day] = match
  const matches = dates.filter(date => (!year || date.slice(0, 4) === year)
    && Number(date.slice(5, 7)) === Number(month) && (!day || Number(date.slice(8)) === Number(day)))
  return matches.length === 1 ? matches[0] : null
}

export async function llmPlanV2(model, question, { companies, people, context, companyAliases, personAliases, second = false }) {
  const wide = wideContract()
  const out = await ollamaChat(model, planMessagesV2(question, { companies, context, people, companyAliases, personAliases, wide }), planSchemaV2({ hasContext: Boolean(context), wide }),
    second ? { temperature: 0.7, seed: 7 } : undefined)
  const raw = Array.isArray(out.value?.requests) ? out.value.requests : []
  const requests = raw.filter(item => item && typeof item === 'object' && ACTIONS_V2.includes(item.action)).map(item => ({ ...BASE_V2, ...item }))
  return { requests, ms: out.ms, formatError: Boolean(out.formatError) || !requests.length || requests.length !== raw.length, unavailable: Boolean(out.unavailable) }
}

// helpers: team-assistant.mjs가 넘긴다(순환 import 방지) — { knownCompanies, knownPeople, clarificationReply, workPage, planView, unconfirmedResult }
// 답 문장 다듬기(측정용 스위치). 서버 답을 기본 답으로 주고 말만 다듬게 한 뒤 answerProblems로 대조한다.
// 추가 대조(v1 사례: 조회에 없던 ‘오늘 마감’을 3B가 썼다): 기간 조건이 없는데 기간 말을 쓰거나, 조건·결과에 없는 등록 업체를 말하면 탈락.
const periodWords = /오늘|내일|어제|이번s*주|지난s*주|다음s*주|이번s*달|지난s*달|다음s*달|d+s*월s*d+s*일/u
export function phraseProblems(text, facts, companies = []) {
  const problems = answerProblems(text, facts)
  if (!facts.period && periodWords.test(text)) problems.push('조회하지 않은 기간을 말함')
  const known = new Set([...(facts.companies ?? []), ...(facts.excludeCompanies ?? []), ...(facts.items ?? []).map(i => i.company)].filter(Boolean))
  for (const name of companies) if (!known.has(name) && String(text).includes(name)) problems.push(`조건·결과에 없는 업체(${name})를 말함`)
  if (/[一-鿿]/u.test(text)) problems.push('한자·중국어 섞임')
  return [...new Set(problems)]
}
async function phraseAnswer(model, question, base, facts, companies) {
  try {
    const shown = { 질문: question, 기본_답: base, 업무: facts.items.slice(0, 3).map(i => ({ 이름: i.title, 업체: i.company, 마감: i.due, 상태: i.status })) }
    const wrote = await llmWriteAnswer(model, shown)
    const problems = phraseProblems(wrote.text, facts, companies)
    return problems.length ? { answer: base, by: 'template', problems, text: wrote.text, ms: wrote.ms } : { answer: wrote.text, by: 'llm', ms: wrote.ms }
  } catch { return { answer: base, by: 'template', problems: ['답 쓰기 실패'], text: '', ms: 0 } }
}
// 질문에 적힌 등록 부서 이름(공백 무시, 질문 순서). 긴 이름부터 찾고 이미 찾은 자리와 겹치는 짧은 이름은 버린다.
export function mentionedTeams(names, question) {
  const said = String(question).replace(/\s+/gu, '')
  const taken = [], found = []
  for (const name of [...names].sort((a, b) => b.replace(/\s+/gu, '').length - a.replace(/\s+/gu, '').length)) {
    const key = name.replace(/\s+/gu, '')
    if (key.length < 3) continue
    const at = said.indexOf(key)
    if (at < 0 || taken.some(([s, e]) => at < e && s < at + key.length)) continue
    taken.push([at, at + key.length]); found.push({ name, at })
  }
  return found.sort((a, b) => a.at - b.at).map(x => x.name)
}

// 부서 근거(2026-12-10, R1-045·047·049·055·062): 질문에 등록 부서 이름이 그대로 있는데 모델이 부서를 비웠으면(검색어에 넣은 경우 포함)
// 그 부서로 조회한다. 부서가 하나면 빈 요청 모두, 여럿이면 빈 요청 수와 같을 때만 질문 순서대로 나눈다. 우리 팀 이름이면 그대로 둔다.
export function groundTeams(list, names, question, ownTeam) {
  const mentioned = mentionedTeams(names, question).filter(name => name !== ownTeam)
  if (!mentioned.length) return list
  const key = v => String(v ?? '').replace(/\s+/gu, '')
  const open = list.map((r, i) => ['work', 'meeting', 'report', 'org'].includes(r.action) && !key(r.team) ? i : -1).filter(i => i >= 0)
  const used = new Set(list.map(r => key(r.team)).filter(Boolean))
  const left = mentioned.filter(name => !used.has(key(name)))
  if (!open.length || !left.length || (left.length > 1 && left.length !== open.length)) return list
  return list.map((r, i) => {
    const n = open.indexOf(i)
    if (n < 0) return r
    const team = left.length === 1 ? left[0] : left[n]
    return { ...r, team, ...(key(r.keyword) === key(team) ? { keyword: '' } : {}) }
  })
}

export async function llmV2Answer(db, user, input, asked, today, model, helpers) {
  // 영어·빗금 날짜는 한국어 날짜로 바꾼 문장을 모델·근거 확인·날짜 계산에 쓴다(실사용 기록에는 원문).
  const question = koreanDates(asked)
  const started = performance.now()
  const { knownCompanies, knownPeople, clarificationReply, workPage, planView, unconfirmedResult, workAnswerFacts, phrase, arch = false } = helpers
  const companies = await knownCompanies(db), people = await knownPeople(db)
  const companyAliases = companyAliasesFor(companies), personAliases = personAliasesFor(people)
  const stored = readTurnRecordV2(input.turnV2, { arch })
  const pendingChoice = stored?.periodChoices?.[0]
  const selectedDate = pendingChoice ? dateChoice(question, pendingChoice.dates) : null
  // 두 해석 중 고르기: ‘첫 번째/두 번째’로 답하면 모델을 다시 부르지 않고 고른 요청으로 조회한다. 못 정하면 새 질문으로 읽는다.
  const readingPick = stored?.readingChoices ? choicePick(question, stored.readingChoices) : null
  // 다른 해석 버튼을 눌렀으면(버튼 이름 그대로) 들고 온 두 번째 해석으로 조회한다(모델 없음)
  const altPick = arch && stored?.alternative && question.trim() === stored.alternative.label ? stored.alternative.request : null
  let readingPending = null
  let periodPending = readingPick != null ? { v: 2, state: 'pending', requests: [stored.readingChoices[readingPick]], periodChoices: [] }
    : altPick ? { v: 2, state: 'pending', requests: [altPick], periodChoices: [] }
    : pendingChoice && selectedDate ? {
    ...stored,
    requests: stored.requests.map((r, i) => i === pendingChoice.index
      ? { ...r, period: 'previous', period_range: pendingChoice.field === 'start' ? `${selectedDate}~` : `~${selectedDate}` } : r),
    periodChoices: stored.periodChoices.slice(1),
  } : pendingChoice ? stored : null
  // 이전 실행 계획(빈 기록은 없는 것으로). v3(A2): 확인 질문 대기(pending) 다음 말은 그 질문에 대한 답이므로 이전 조건을 LLM에 보인다.
  const previous = stored?.requests.length ? stored : null
  const chip = periodPending ? periodPending.requests.map(r => ({ ...BASE_V2, ...r, period: r.period_range ? 'previous' : 'none' }))
    : chipRequests(question, previous, { arch })
  // v3(arch): 이어지는 질문인지는 서버 정규식(followsUp)이 아니라 LLM이 정한다. 이전 실행 계획이 있으면 늘 보이고,
  // 서버 문맥(‘previous’ 날짜·이름 근거)도 LLM에 보인 것과 같은 계획만 쓴다(Codex A2 검토: 보이지 않은 기간 사용 금지).
  const record = previous && (arch || chip || followsUp(question)) ? previous : null
  const serverRecord = periodPending ?? record
  const shown = shownContextV2(record, { arch })
  const planned = chip ? { requests: chip, ms: 0, formatError: false } : await llmPlanV2(model, question, { companies, people, context: shown, companyAliases, personAliases })
  let calls = chip ? 0 : 1, llmMs = planned.ms, decision = 'answered'
  const formatErrors = planned.formatError ? 1 : 0
  // ‘곧 마감’(2026-12-09, 사용자 결정): 기간이 없는 업무 요청이면 미완료 · 오늘부터 7일 안 마감으로 보고 밝힌다(마감 지난 업무는 버튼으로).
  // 서버 보조 규칙이 모델 요청을 바꾼 기록(assistant-server-assists.mjs). 끈 규칙은 돌지 않는다.
  const assists = new Set()
  const assisted = (id, from, to) => { if (JSON.stringify(from) !== JSON.stringify(to)) assists.add(id); return to }
  const soon = arch && !chip && assistOn('soon-due') && SOON_DUE.test(question)
  const soonSet = new WeakSet()
  const soonApplied = r => { const out = { ...r, status: 'open', overdue: false, date_field: 'due', period: 'next_days', days: 7 }; soonSet.add(out); return out }
  const soonDefault = list => soon ? list.map(r => r.action === 'work' && r.output !== 'group_count' && (!r.period || r.period === 'none') && !String(r.period_text ?? '').trim()
    ? soonApplied(r) : r) : list
  // 같은 질문 안의 앞 날짜에 기댄 말(2026-12-11, R3-040 ‘11월 마지막 금요일하고 그 전날’): 요청 i의 기간 말이 ‘그 전날’·‘그 전 주’ 같은
  // 기댄 말이면 이전 턴이 아니라 같은 질문의 앞 요청(i-1) 기간을 기준으로 옮긴다(날짜 계산이라 서버 몫).
  let siblings = null
  const ctxFor = i => {
    const base = serverContextV2(serverRecord, i), r = siblings?.[i]
    if (!(i > 0 && r && anchoredShift(r.period_text) !== null)) return base
    let range = null
    try { range = canonicalPeriod(siblings[i - 1], { today, context: ctxFor(i - 1), question }).range } catch { /* 앞 요청 기간 오류는 본 흐름이 처리 */ }
    return range?.start && range?.end ? { ...(base ?? {}), period: `${range.start}~${range.end}` } : base
  }
  // 범위 근거(2026-12-10, 기간 근거와 같은 원칙): 질문에 회사·전체·부서별·다른 팀 같은 말이 없고 이전 조건도 회사 전체가 아니면
  // 모델이 고른 ‘회사 전체’는 근거 없는 조건이다 → 기본 범위(우리 팀)로 둔다. 부서 이름을 적었으면(team) 건드리지 않는다.
  const companyCue = /회사|전사|사내|전체|모든\s*(?:팀|부서|직원|사람)|부서별|팀별|부서마다|팀마다|각\s*(?:팀|부서)|다른\s*(?:팀|부서)|타\s*(?:팀|부서)|전\s*직원|본사|지사/u.test(question)
  const scopeDefault = list => arch && !companyCue && assistOn('scope-default') ? list.map((r, i) => r.scope === 'company' && !String(r.team ?? '').trim() && ctxFor(i)?.team !== '회사 전체'
    ? (out => { if (soonSet.has(r)) soonSet.add(out); return out })({ ...r, scope: 'my_team' }) : r) : list
  const teams = arch && !chip && helpers.knownTeams ? await helpers.knownTeams(db) : []
  const teamNames = teams.map(t => t.name), ownTeam = teams.find(t => t.id === user.teamId)?.name ?? null
  const keepSoon = (from, to) => to.map((r, i) => { if (r !== from[i] && soonSet.has(from[i])) soonSet.add(r); return r })
  const teamGround = list => teamNames.length && assistOn('team-ground') ? (from => keepSoon(from, groundTeams(from, teamNames, question, ownTeam)))(list) : list
  const steps = list => { const a = soonDefault(list); assisted('soon-due', list, a); const b = teamGround(a); assisted('team-ground', a, b); const c = scopeDefault(b); assisted('scope-default', b, c); return c }
  const requests = steps(planned.requests)
  siblings = requests
  const workCtx = i => ({ question, today, viewerName: user.name, companies, context: ctxFor(i), people, companyAliases, personAliases, arch })
  // 근거 대조용 이전 조건(요청 i는 이전 요청 i를 잇는다)
  const inheritedAt = i => { if (!serverRecord) return null; const { period_range: _range, ...r } = serverRecord.requests[Math.min(i, serverRecord.requests.length - 1)]; return r }
  const warnings = []
  // 다른 해석 버튼: { label, request } — 답한 뒤 버튼과 다음 턴 기록에 붙인다
  let alternative = null
  // v3(A2): 기록할 확정 값(실행한 요청 i → 등록 이름·상태·날짜)
  const recordEntry = (r, i) => canonicalRecordEntry(r, workCtx(i))
  const altEntry = () => { if (!arch || !alternative) return null; try { return nextTurnRecordV2(stored, [alternative.request], { today, canonical: recordEntry }, 'pending').requests[0] ?? null } catch { return null } }
  const altNote = label => `혹시 다른 뜻이었나요? 아래 ‘${label}’ 버튼으로 볼 수 있어요.`
  // 응답 마무리: 다음 턴 기록·경고·진단 헤더·실패 기록
  const finish = async (payload, { ran = requests, response = null } = {}) => {
    const answered = ['answered', 'answered-with-warning'].includes(decision)
    const altRec = answered && !response ? altEntry() : null
    let turnV2 = arch ? (decision === 'clarify' && readingPending ? readingPending
      : decision === 'clarify' && periodPending?.periodChoices.length ? periodPending
      : nextTurnRecordV2(stored, answered ? ran : decision === 'clarify' ? requests : [], { today, canonical: recordEntry }, answered ? 'executed' : decision === 'clarify' ? 'pending' : 'failed'))
      : answered ? nextTurnRecordV2(previous, ran, { today, contexts: ran.map((_, i) => ctxFor(i)), question }) : previous
    if (altRec && turnV2) {
      turnV2 = { ...turnV2, alternative: { label: alternative.label, request: altRec } }
      payload = { ...payload, ...(payload.answer ? { answer: `${payload.answer}\n${altNote(alternative.label)}` } : {}), followups: [...(payload.followups ?? []), alternative.label] }
    }
    const out = response ?? Response.json({ ...payload, ...(warnings.length ? { warnings: [...new Set([...(payload.warnings ?? []), ...warnings])] } : {}), turnV2 })
    out.headers.set('X-Assistant-Engine', `llm-v2;${model}`)
    out.headers.set('X-Assistant-LLM-Calls', String(calls))
    out.headers.set('X-Assistant-LLM-Format-Errors', String(formatErrors))
    out.headers.set('X-Assistant-LLM-Ms', String(llmMs))
    out.headers.set('X-Assistant-Decision', decision)
    // 후속 기간 잇기·부서별 인원은 실행 단계 안에서 정해지므로 여기서 다시 확인한다(같은 계산, 부작용 없음)
    for (const [i, r] of (ran ?? []).entries()) {
      try { if (['meeting', 'report'].includes(r.action) && canonicalPeriod(r, { today, context: ctxFor(i), question }).from === 'follow-up') assists.add('follow-up-period') } catch { /* 기간 오류는 본 흐름이 처리 */ }
      try { if (r.action === 'org' && orgCall(r, question).op === 'teams' && orgCall(r, '').op !== 'teams') assists.add('per-team') } catch { /* 같은 이유 */ }
    }
    if (assists.size) out.headers.set('X-Assistant-Server-Assists', [...assists].join(','))
    out.headers.set('X-Assistant-Total-Ms', String(Math.round(performance.now() - started)))
    // 실사용 정정(후속 7, 2026-12-09): 기본값 바꾸기 버튼·후보 고르기·‘아니, …’ 정정은 답이 나와도 남긴다(애매한 표현 목록을 늘리는 근거).
    // 정정 직전 조건(previous)을 함께 남겨 ‘무엇을 무엇으로 바꿨는지’를 본다. 사용자 이름·ID는 남기지 않는다.
    const correction = GLOSSARY_SWITCH_LABELS.has(question.trim()) ? 'switch' : readingPick != null || altPick || selectedDate ? 'choice' : /^\s*(?:아니|아뇨|아니요|그게 아니라)/u.test(question) ? 'correction' : null
    // NEXT_RUNTIME은 Next 서버 안에서만 있다: docker exec로 도는 단위 테스트·평가·probe는 같은 컨테이너 환경변수를 물려받아도 실사용 기록에 쓰지 않는다.
    if (process.env.ASSISTANT_V2_LOG && process.env.NEXT_RUNTIME && (decision !== 'answered' || correction)) {
      const short = r => Object.fromEntries(Object.entries(r).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(BASE_V2[k])))
      const line = { at: new Date().toISOString(), decision, question: asked, followup: Boolean(record), requests: requests.map(short), warnings, model,
        ...(correction ? { correction, previous: (stored?.requests ?? []).map(short) } : {}) }
      await appendFile(process.env.ASSISTANT_V2_LOG, `${JSON.stringify(line)}\n`).catch(() => {})
    }
    return out
  }
  // followups: 답 아래 버튼. 후보 고르기 답을 누르면 그 문장이 다음 질문으로 간다(후속 5).
  const ask = (text, followups = null) => { decision = 'clarify'; return finish({ ...clarificationReply(question, 'subject', text), ...(followups?.length ? { followups } : {}) }) }
  const askPeriodChoice = ({ field, dates }) => {
    const labels = dates.map(day => field === 'start' ? rangeText({ start: day, end: day }, today) + '부터' : rangeText({ end: day }, today))
    return ask(`${labels[0]} 볼까요, ${labels[1]} 볼까요?`, labels)
  }
  const help = (text, why = 'unsupported') => { decision = why; return finish({ kind: 'help', unavailable: false, sources: [], answer: text }) }
  const reply = result => finish({ sources: [], unavailable: false, ...result })
  // v3(A5): 업무 목록·건수 답의 첫 줄(적용 조건 + 건수)은 확정 사실(Fact Object)의 조건 표시 하나로 만든다. 나머지 줄(상태별·가장 이른 마감)은 그대로.
  const factHead = (work, answer) => {
    if (!arch || !answer || !work.ran.result.workList) return answer
    const facts = workFacts(work.plan, work.ran.result, { teamName: work.ran.result.teamName, today, viewAll: canViewAll(user) })
    const head = [workHead(facts), ...(facts.result.total ? recordScopeFacts({ overdue: facts.conditions.overdue }) : [])].join('\n')
    const lead = /^.*(?:건을 찾았습니다\.|찾지 못했습니다\.)$/mu
    return lead.test(answer) ? answer.replace(lead, head) : `${head}\n${answer}`
  }
  const writer = process.env.ASSISTANT_V2_WRITER || model
  const factWritten = work => {
    const facts = workFacts(work.plan, work.ran.result, { teamName: work.ran.result.teamName, today, viewAll: canViewAll(user) })
    const notes = facts.result.total ? recordScopeFacts({ overdue: facts.conditions.overdue }) : []
    return writeFactAnswer(writer, question, facts, factHead(work, work.ran.result.answer), { companies, people, viewer: String(user.name ?? '').replace(/\s+\([^)]*\)$/u, '') }, notes)
  }
  const withApplied = (answer, applied = []) => applied.length && answer ? `${answer}\n${applied.map(note => `※ ${note}`).join('\n')}` : answer

  if (periodPending?.periodChoices.length) return askPeriodChoice(periodPending.periodChoices[0])
  if (!requests.length && planned.unavailable) return help('지금 답변 모델이 바빠서 응답을 받지 못했어요. 잠시 후 같은 질문을 다시 보내 주세요.', 'unavailable')
  if (!requests.length) return ask('질문을 조회 조건으로 바꾸지 못했습니다. 무엇을(업무·회의록·업무보고·조직) 어떤 조건으로 볼지 다시 말씀해 주세요.')
  const first = requests[0]
  // 서버 규칙: 예측·전망과 등록·수정·승인 요청은 LLM 판단과 상관없이 지원 안 함(비서는 읽기 전용)
  if (assistOn('forecast-guard') && forecastRequest.test(question) && first.action !== 'unsupported') return (assists.add('forecast-guard'), help(`예측이나 전망은 답할 수 없어요. 지금은 ${SCOPE_TEXT}만 할 수 있습니다.`))
  if (assistOn('action-guard') && actionRequest.test(question) && first.action !== 'unsupported') return (assists.add('action-guard'), help('등록·수정·삭제·승인·결재는 비서가 대신할 수 없어요. 해당 화면에서 직접 해 주세요. 조회는 도와드릴 수 있습니다.'))
  if (first.action === 'ask') return ask(first.clarify || '어떤 정보를 어떤 조건으로 볼까요?')
  if (first.action === 'unsupported') return help(`${first.clarify ? `${first.clarify} ` : ''}지금은 ${SCOPE_TEXT}만 할 수 있습니다.`)
  if (requests.some(r => ['ask', 'unsupported'].includes(r.action))) return ask('조회와 다른 요청이 섞여 있어요. 하나씩 나눠서 말씀해 주세요.')

  if (arch && !chip) {
    const periodChoices = requests.flatMap((r, index) => {
      if (!['work', 'meeting', 'report'].includes(r.action)) return []
      try { canonicalPeriod(r, { today, context: ctxFor(index), question }) } catch (error) {
        if (error instanceof PeriodChoiceError) return [{ index, ...error.choice }]
        if (!(error instanceof LlmRequestError)) throw error
      }
      return []
    })
    if (periodChoices.length) {
      const pendingRequests = requests.map((r, index) => periodChoices.some(choice => choice.index === index)
        ? { ...r, period_text: '', period: 'none' } : r)
      let entries
      try { entries = pendingRequests.map(recordEntry) } catch (error) {
        if (error instanceof LlmRequestError) return ask(error.message)
        throw error
      }
      const pending = nextTurnRecordV2(stored, pendingRequests, { today, canonical: (_, i) => entries[i] }, 'pending')
      periodPending = { ...pending, periodChoices }
      return askPeriodChoice(periodChoices[0])
    }
    // 업무에는 결재가 없다(2026-12-09): 업무 요청에 결재 조건이 붙으면 그 조건을 버리고 답하지 않고, 회의록 결재를 물은 것인지 되묻는다
    if (requests.some(r => r.action === 'work' && r.approval && r.approval !== 'any')) {
      return ask('결재는 회의록에만 있어요. 결재 대기 회의록을 볼까요, 업무를 볼까요?', ['결재 대기 회의록 보여줘', '내 결재 대기 회의록 보여줘'])
    }
  }

  // 두 번째 해석(검증): 표본 추출로 다시 읽어 뜻이 다르면 경고한다(답은 첫 해석으로)
  // 버튼 질문은 정해진 변환이라 다시 읽지 않는다. 두 해석이 다르더라도 업무 조회 결과가 같으면 경고하지 않는다(아래 part).
  const again = chip ? { requests: chip, ms: 0 } : await llmPlanV2(model, question, { companies, people, context: shown, companyAliases, personAliases, second: true })
  if (!chip) again.requests = steps(again.requests)
  if (!chip) { calls++; llmMs += again.ms }
  const DIFFERENT = '질문을 다르게 이해할 수도 있어요. 조건이 맞는지 확인해 주세요.'
  if (arch && !chip) warnings.push(...periodEvidenceDoubts(requests.filter(r => !soonSet.has(r)), question, today, Boolean(ctxFor(0)?.period)), ...omissionDoubts(question, requests, { inherited: i => ctxFor(i)?.period ?? null, today }))
  // v3(A4, 의미 검증): 두 해석을 같은 확정 함수로 바꾼 뒤 비교한다(표기만 다른 같은 조건은 같고, 같은 토큰의 다른 날짜는 다르다).
  const stable = value => Array.isArray(value) ? value.map(stable).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
  const settled = list => list.map((r, i) => {
    try {
      if (r.action === 'work' && r.output === 'group_count') { const call = workGroupCall(r, workCtx(i)); return stable(call.unsupported ? { unsupported: true } : call.params) }
      if (r.action === 'work') { const { plan } = canonicalWork(r, workCtx(i)); return stable({ ...plan.filters, scope: plan.scope, intent: plan.intent, sort: plan.sort }) }
      if (r.action === 'meeting') { const call = meetingToolCall(r, { today, context: ctxFor(i), question, arch }); return stable(call.unsupported ? { unsupported: true } : call) }
      if (r.action === 'report') { const call = reportCall(r, { today, context: ctxFor(i), question, arch }); return stable(call.unsupported ? { unsupported: true } : call) }
      if (r.action === 'org') return stable(orgCall(r, question))
      return stable({ action: r.action })
    } catch (error) { return { unsettled: r.action, field: error?.field ?? error?.name ?? 'error' } }
  })
  const readingsDiffer = !again.requests.length || (arch ? JSON.stringify(settled(again.requests)) !== JSON.stringify(settled(requests)) : meaning(again.requests) !== meaning(requests))
  // 두 해석이 다르면(2026-12-11, 사용자 결정): 뭉뚱그린 경고 대신 두 번째 해석을 ‘○○ 보기’ 버튼으로 보인다. 요청이 하나씩일 때만.
  // 다른 점을 말로 못 하면 아무것도 붙이지 않는다. 예전 경로(arch 아님)는 그대로 경고.
  if (readingsDiffer && arch && !chip && requests.length === 1 && again.requests.length === 1) {
    const periodText = r => { try { const range = canonicalPeriod(r, { today, context: ctxFor(0), question }).range; return range ? rangeText(range, today) : '기간 없이' } catch { return null } }
    const label = readingLabel(requests[0], again.requests[0], { periodText })
    if (label) alternative = { label, request: again.requests[0] }
  } else if (readingsDiffer && !arch) warnings.push(DIFFERENT)
  const warned = () => { if (warnings.length) decision = 'answered-with-warning' }

  // v3(2026-12-09, 후속 3): 부서 이름이 여러 부서에 맞으면(‘영업팀’) 멈추지 않고 후보를 보여 주고 고르게 한다.
  // 후보마다 부서만 바꾼 요청을 pending에 들고 가서, 다음 턴 ‘세 번째’·‘서울지사’는 모델 없이 그 부서로 조회한다. 요청 하나일 때만.
  const teamChoice = (r, i, result) => {
    const names = result?.teamChoices
    if (!arch || chip || requests.length !== 1 || !Array.isArray(names) || names.length < 2 || names.length > 5) return null
    try {
      const choices = names.map(team => nextTurnRecordV2(stored, [{ ...r, team }], { today, canonical: recordEntry }, 'pending').requests[0])
      if (!choices.every(Boolean)) return null
      readingPending = { v: 2, state: 'pending', requests: [choices[0]], readingChoices: choices }
      return { ask: [`‘${r.team}’에 맞는 부서가 ${names.length}곳이에요.`, ...names.map((name, n) => `${'①②③④⑤'[n]} ${name}`), '어느 부서를 볼까요?'].join('\n'), followups: names }
    } catch (error) { if (error instanceof LlmRequestError) return null; throw error }
  }

  // 부서 후보 좁히기(2026-12-10, rep30 R3-049): ‘서울지사 영업팀’처럼 질문에 후보 하나만 가진 구별 말(지사 이름 등)이 있으면
  // 되묻지 않고 그 부서로 조회한다. 구별 말 = 후보 이름의 낱말 중 모델이 적은 부서 이름에 없는 것(두 글자 이상). 둘 이상 맞으면 그대로 되묻는다.
  const said = question.replace(/\s+/gu, '')
  const narrowTeam = (r, result) => {
    const names = result?.teamChoices
    if (!arch || chip || !Array.isArray(names) || names.length < 2) return null
    const asked = String(r.team ?? '').replace(/\s+/gu, '')
    const fits = names.filter(name => name.split(/[\s()]+/u).filter(word => word.length >= 2 && !asked.includes(word) && !word.includes(asked)).some(word => said.includes(word)))
    return fits.length === 1 ? fits[0] : null
  }
  // 요청 하나 실행 → { ask } | { help } | { stop, why } | { unconfirmed } | { work: { plan, ran } } | { result }
  const part = async (asked, i) => {
    // 일반 팀원의 ‘회사 전체’ 업무 목록·건수(2026-12-09): 거절하지 않고 열람할 수 있는 범위(우리 팀)로 찾고 밝힌다(업체별 집계와 같은 방식)
    const narrowed = arch && asked.action === 'work' && asked.output !== 'group_count' && asked.scope === 'company' && !asked.team && !canViewAll(user)
    const r = narrowed ? { ...asked, scope: 'my_team' } : asked
    const scopeNote = [...(narrowed ? ['회사 전체 중 열람할 수 있는 범위(우리 팀)로 찾았어요. 다른 팀 업무는 그 팀 구성원과 조회 권한이 있는 사람만 볼 수 있어요.'] : []),
      ...(soon && r.action === 'work' && r.period === 'next_days' && r.days === 7 && r.date_field === 'due' ? ['‘곧 마감’은 오늘부터 7일 안에 마감인 미완료 업무로 봤어요. 마감이 지난 업무는 아래 버튼으로 볼 수 있어요.'] : [])]
    if (r.action === 'work' && r.output === 'group_count') {
      const call = workGroupCall(r, workCtx(i))
      if (call.unsupported) return { ask: call.unsupported }
      // ‘0으로 넣어서’·‘없는 거래처도’·‘0건도’: 해당 업무가 없는 업체·상태도 0건 줄로 보여 준다(team-assistant.mjs runStats)
      // 넓힌 형식(e4)에서는 모델이 적은 include_zero를 쓴다. 아니면 서버 보조 규칙.
      if (wideContract() && r.include_zero) call.params = { ...call.params, includeZero: true }
      else if (!wideContract() && assistOn('include-zero') && /0\s*(?:으로|건도|건까지|도\s*(?:넣|포함|보여))|(?:없는|안\s*나온|빠진)\s*(?:거래처|업체|고객사|회사|상태)(?:도|까지)|0\s*건\s*(?:포함|도)/u.test(question)) { call.params = { ...call.params, includeZero: true }; assists.add('include-zero') }
      const result = await runWorkGroup(db, user, call, today)
      // v3(정책 4, 사용자 확정 2026-12-07): 집계 답은 무엇을 어떤 조건으로 셌는지를 확정 계획에서 밝힌다(판단·평가 없이 센 사실만).
      if (arch && call.plan && typeof result.answer === 'string') {
        if (!result.kind || result.kind !== 'help') warnings.push(...directionDoubts(question, [call.plan], { companies }))
        const head = `${conditionText(workFacts(call.plan, { sources: [] }, { viewAll: canViewAll(user) }).conditions, today)} 업무를 ${GROUP_WORD[r.group_by]}별로 센 건수입니다.`
        return { result: { ...result, answer: [head, result.answer, ...recordScopeFacts({ byPerson: r.group_by === 'person', overdue: call.plan.filters.overdue })].join('\n') } }
      }
      return { result }
    }
    if (r.action === 'work') {
      const plan = validateQueryPlan(workListCall(r, workCtx(i)))
      // 버튼 질문은 문장이 조건을 담지 않으므로(‘기간 제한을 빼고’) 원문 근거 대조를 하지 않는다.
      // v3(A4): 질문 원문을 다시 읽는 대조(planDoubts)는 쓰지 않는다. 의미 검증 = 근거 확인(이름·검색어·기간) + 확정 값 기준 두 번째 해석 비교.
      if (!chip && !arch) warnings.push(...planDoubts(question, plan, { today, companies, people, inherited: inheritedAt(i) }))
      if (!chip && arch) warnings.push(...directionDoubts(question, [plan], { companies }))
      const ran = await runWorkList(db, user, plan, { question, today, exact: arch })
      if (ran.denied || ran.result.clarification) return { stop: ran.result, why: ran.denied ? 'denied' : 'clarify' }
      // 실행기가 목록이 아닌 답(팀 열람 권한 거부 등)을 정했으면 그 답을 그대로 보인다(v3: 권한·정책 응답을 ‘확인 실패’로 바꾸지 않는다).
      if (arch && !ran.result.workList && ran.result.answer && !ran.result.sources?.length) return { stop: ran.result, why: 'denied' }
      if (!ran.result.workList || ran.verification?.status === 'mismatch') return { unconfirmed: true }
      // 업무 검색어로만 0건(2026-12-09, 회의록과 같은 방식): 다른 조건(기간·상태·업체·담당자)이 함께 있으면 검색어를 뺀 같은 조건의 건수를 밝히고 ‘검색어 빼고 다시 보기’ 버튼을 붙인다
      const fl = (ran.plan ?? plan).filters ?? {}
      let keywordNote = [], keywordSwitch = []
      if (arch && !ran.result.sources?.length && fl.keyword && (fl.period || fl.person || fl.companies?.length || fl.excludeCompanies?.length || fl.overdue || (fl.status && fl.status !== 'all'))) {
        try {
          const loose = validateQueryPlan({ ...(ran.plan ?? plan), filters: { ...fl, keyword: null } })
          const wide = await runWorkList(db, user, loose, { question, today, exact: arch })
          const n = wide.result?.workList && wide.verification?.status !== 'mismatch' ? wide.result.sources?.length ?? 0 : 0
          if (n) { keywordNote = [`검색어를 빼면 같은 조건의 업무 ${n}건이 있어요. 아래 버튼으로 볼 수 있어요.`]; keywordSwitch = [WORK_KEYWORD_SWITCH] }
        } catch { /* 넓힌 조회가 실패하면 0건 답만 둔다 */ }
      }
      // 두 해석이 다른 업무 조회(2026-12-11, 예전 되묻기를 대신함): 첫 해석으로 답하고, 두 번째 해석의 결과가 실제로 다를 때만 ‘○○ 보기’ 버튼을 붙인다.
      // 두 해석의 차이가 애매한 표현 목록에서 기본값이 정해진 날짜 기준뿐이면 그 목록의 ‘다시 보기’ 버튼만 둔다(2026-12-09)
      const differ = arch && again.requests.length === 1 ? Object.keys(BASE_V2).filter(k => !k.endsWith('_text') && k !== 'clarify' && JSON.stringify(r[k]) !== JSON.stringify(again.requests[0][k])) : []
      if (arch && readingsDiffer && differ.length && differ.every(k => ['date_field', 'sort', 'output'].includes(k)) && differ.includes('date_field') && glossarySwitches(r).length) {
        alternative = null
      } else if (arch && !chip && readingsDiffer && requests.length === 1 && again.requests.length === 1 && again.requests[0].action === 'work' && again.requests[0].output !== 'group_count') {
        // 두 번째 해석도 실제로 조회해 결과가 같으면 버튼을 붙이지 않는다(뜻 차이가 결과에 영향 없음). 실행되지 않으면 버튼도 없다.
        let other = null
        try { other = await runWorkList(db, user, validateQueryPlan(workListCall(again.requests[0], workCtx(0))), { question, today, exact: arch }) } catch { other = null }
        if (!other?.result?.workList || other.verification?.status === 'mismatch' || sameRoutes(other.result.sources, ran.result.sources)) alternative = null
      }
      if (!arch && readingsDiffer && requests.length === 1 && again.requests.length === 1 && again.requests[0].action === 'work' && again.requests[0].output !== 'group_count') {
        try {
          const other = await runWorkList(db, user, validateQueryPlan(workListCall(again.requests[0], workCtx(0))), { question, today, exact: arch })
          if (other.result?.workList && sameRoutes(other.result.sources, ran.result.sources) && warnings.includes(DIFFERENT)) warnings.splice(warnings.indexOf(DIFFERENT), 1)
        } catch { /* 두 번째 해석이 실행되지 않으면 경고를 그대로 둔다 */ }
      }
      return { work: { plan: ran.plan ?? plan, ran, applied: arch ? [...scopeNote, ...canonicalWork(r, workCtx(i)).applied, ...keywordNote] : [], switches: keywordSwitch } }
    }
    if (r.action === 'meeting') {
      const call = meetingToolCall(r, { today, context: ctxFor(i), question, arch })
      if (call.unsupported) return { help: `${call.unsupported.replace(/한다\.$/u, '해요.')} 회의록 목록·건수·내용은 조회할 수 있습니다.` }
      if (call.mine) return { result: await runMyApprovals(db, user, call.mine) }
      if (call.content) {
        const result = await runMeetingContent(db, user, call.content, today)
        const only = narrowTeam(r, result)
        if (only) { const next = { ...asked, team: only }; if (requests[i] === asked) requests[i] = next; return part(next, i) }
        return teamChoice(r, i, result) ?? { result }
      }
      const result = await helpers.executeMeetingTool(db, user, call.name, call.plan)
      const f = call.plan.filters
      const periodLabel = f.period && (!f.period.start ? `${f.period.end}까지` : !f.period.end ? `${f.period.start}부터`
        : f.period.start === f.period.end ? f.period.start : `${f.period.start}~${f.period.end}`)
      const label = [periodLabel, f.meetingKind && meetingKindLabel[f.meetingKind],
        f.approvalStatus && approvalLabel[f.approvalStatus.toUpperCase()]].filter(Boolean).join(' ')
      const subject = `${label ? `${label} ` : ''}회의록`
      if (result.kind === 'count') return { result: { kind: 'meeting', answer: `${subject}은 ${result.total}건입니다.`, facts: { total: result.total } } }
      if (!result.items.length) return { result: { kind: 'meeting', answer: `조건에 맞는 ${subject}이 없습니다.` } }
      return { result: { kind: 'meeting', answer: [`${subject} ${result.items.length}건${result.truncated ? '(일부)' : ''}:`,
        ...result.items.map(item => `· ${item.meetingDate} ${meetingKindLabel[item.meetingKind]} (${item.teamName}, ${approvalLabel[item.approvalStatus] ?? item.approvalStatus})`)].join('\n'),
        sources: result.items.map(item => ({ route: item.route, title: item.title, context: item.teamName, date: item.meetingDate, excerpt: '', approvalStatus: item.approvalStatus })) } }
    }
    if (r.action === 'report') {
      const call = reportCall(r, { today, context: ctxFor(i), question, arch })
      if (call.unsupported) return { ask: call.unsupported }
      const result = await runReport(db, user, call, today)
      const only = narrowTeam(r, result)
      if (only) { const next = { ...asked, team: only }; if (requests[i] === asked) requests[i] = next; return part(next, i) }
      return teamChoice(r, i, result) ?? { result }
    }
    if (r.action === 'org') return { result: await runOrg(db, user, orgCall(r, question)) }
    return { ask: '어떤 정보를 어떤 조건으로 볼까요?' }
  }
  // 실행하지 못한 결과(되묻기·지원 안 함·거절·확인 실패)는 그대로 답한다
  const blocked = p => {
    if (p.ask) return ask(p.ask, p.followups)
    if (p.help) return help(p.help)
    if (p.stop) { decision = p.why; return reply(p.stop) }
    if (p.unconfirmed) { decision = 'unconfirmed'; return finish(unconfirmedResult()) }
    return null
  }

  try {
    if (requests.length > 1) {
      // 대상만 다른 업무 요청(사람·업체·팀 등)은 비교로 묶는다. 묶이지 않으면 요청마다 실행해 답을 이어 붙인다(예: 초안 + 결재 대기 회의록).
      const call = requests.every(r => r.action === 'work') ? workCompareCall(requests, workCtx) : null
      if (call) {
        for (const plan of call.plans) validateQueryPlan(plan)
        if (arch) warnings.push(...directionDoubts(question, call.plans, { companies }))
        if (!arch) call.plans.forEach((plan, i) => warnings.push(...planDoubts(question, plan, { today, companies, people, siblings: call.plans.filter((_, j) => j !== i), inherited: inheritedAt(i) })))
        const ran = await runWorkCompare(db, user, call, { question, today, exact: arch })
        // v3(arch): 한쪽이 거절·되묻기면 성공으로 기록하지 않는다(Codex A2 검토)
        if (ran.stopped) { if (arch) decision = ran.result.clarification ? 'clarify' : 'denied'; return reply(ran.result) }
        if (ran.mismatch) { decision = 'unconfirmed'; return finish(unconfirmedResult()) }
        // v3(정책 4): 비교 답은 무엇을 어떤 공통 조건으로 셌는지 확정 계획에서 밝힌다(대상별 조건은 각 이름으로 표시)
        if (arch && typeof ran.answer === 'string') {
          const byPerson = call.plans.some(plan => plan.filters.person)
          ran.answer = [compareText(call.labels, call.plans, { today, viewAll: canViewAll(user), measure: call.measure }), ran.answer, ...recordScopeFacts({ byPerson })].join('\n')
        }
        warned(); return reply(ran)
      }
      const parts = []
      for (const [i, r] of requests.entries()) {
        const p = await part(r, i)
        const stop = blocked(p)
        if (stop) return stop
        parts.push(p)
      }
      warned()
      const answers = parts.map(p => p.work ? withApplied(factHead(p.work, p.work.ran.result.answer), p.work.applied) : p.result.answer).filter(Boolean)
      const sources = parts.flatMap(p => p.work ? p.work.ran.result.sources ?? [] : p.result.sources ?? [])
      const unverified = parts.some(p => p.work && p.work.ran.verification?.status !== 'verified')
      return reply({ kind: 'assignment', answer: answers.join('\n\n'), sources, criteria: [...new Set(parts.flatMap(p => (p.work ? p.work.ran.result.criteria : p.result.criteria) ?? []))],
        ...(parts.some(p => p.work) ? { verification: { status: unverified ? 'counted' : 'verified', checks: [] } } : {}) })
    }
    const p = await part(first, 0)
    const stop = blocked(p)
    if (stop) return stop
    warned()
    if (p.work) {
      const { plan, ran, applied } = p.work
      const altRec = altEntry()
      const made = arch ? nextTurnRecordV2(stored, requests, { today, canonical: recordEntry }, 'executed') : nextTurnRecordV2(previous, requests, { today, contexts: [ctxFor(0)], question })
      const turnV2 = altRec && made ? { ...made, alternative: { label: alternative.label, request: altRec } } : made
      const shownApplied = altRec ? [...applied, altNote(alternative.label)] : applied
      const buttons = [...(arch ? glossarySwitches(first) : []), ...(p.work.switches ?? []), ...(altRec ? [alternative.label] : [])]
      // v3(A6): 답 문장은 LLM이 확정 사실로 쓰고 서버가 대조한다. 어긋나면 사실 템플릿 답(factHead). 측정 스위치(phrase)로 켠다.
      const written = arch && phrase && ran.result.workList ? await factWritten(p.work)
        : phrase && workAnswerFacts ? await phraseAnswer(model, question, ran.result.answer, workAnswerFacts(plan, ran.result, user), companies) : null
      if (written) { calls++; llmMs += written.ms }
      const page = workPage({ ...ran.result, answer: withApplied(written?.answer ?? factHead(p.work, ran.result.answer), shownApplied), ...(written ? { answerBy: written.by, ...(written.problems ? { answerProblems: written.problems } : {}), ...(written.text != null ? { llmAnswer: written.text } : {}) } : {}), plan, conditions: planView(plan), verification: ran.verification,
        warnings: [...new Set([...(ran.result.warnings ?? []), ...warnings])], turnV2,
        ...(arch && buttons.length ? { followups: buttons } : {}) }, null, plan.intent === 'count', { all: true })
      return finish(null, { response: page })
    }
    return reply(p.result)
  } catch (error) {
    if (error instanceof LlmRequestError) return ask(`${error.message.replace(/\s*조건을 다시 말씀해 주세요\.?$/u, '')} 조건을 다시 말씀해 주세요.`)
    if (error instanceof QueryPlanError) return ask('요청 조건을 실행 가능한 조회로 옮기지 못했습니다. 조건을 다시 말씀해 주세요.')
    if (error instanceof MeetingToolError) { decision = 'denied'; return reply({ kind: 'meeting', answer: `${error.message} 우리 팀 회의록은 찾아 드릴 수 있어요.` }) }
    throw error
  }
}
