// 확정 실행 계획(Canonical Plan, v3 구조 A1, 2026-12-07). 설계: docs/AI_ASSISTANT_ARCHITECTURE_V3.md
// LLM 요청(BASE_V2) → 확정 실행 계획. 조회·검증·문맥·답변이 모두 이 값을 기준으로 쓴다.
// 서버가 하는 일(의미를 바꾸지 않는 결정적 변환만):
//   - 이름 표준화: 별칭 → 등록 이름, 업체 칸에 들어간 등록 직원 이름 → 담당자 칸(개체 해석)
//   - 근거 확인: LLM이 댄 이름·검색어가 질문(또는 이전 실행 계획)에 있는가. 없으면 버리지 않고 되묻는다(지어낸 값 차단)
//   - 날짜 계산: period_text·토큰 → 날짜(연도 없는 날짜는 기준일에서 가장 가까운 날짜). 계산 못 하면 되묻는다
//   - 스키마 의미: 기한 초과는 미완료(overdue + all/done → open), 완료 업무의 기본 날짜 기준은 완료일
// 하지 않는 일: 질문 원문을 다시 읽어 범위·상태·기간·날짜 기준·검색어를 정하거나 바꾸는 것. 그런 차이는 LLM 오류로 드러나야 한다.
// 바꾼 것은 applied에 남기고(답에 밝힌다), 권한·팀 열람 검사는 실행기(prepareWork·accessDecision)가 그대로 한다.
import { LlmRequestError, companiesInQuestion, josa, parsePeriodText, periodOf, samePerson } from './assistant-llm-path.mjs'
import { companyKey, shiftDay } from './assistant-work-definitions.mjs'
import { assistOn } from './assistant-server-assists.mjs'

export const archEnabled = request => ['development', 'test'].includes(process.env.NODE_ENV)
  && (process.env.ASSISTANT_V2_ARCH === '1' || request?.headers?.get?.('x-assistant-v2-arch') === '1')

// 등록 이름 목록(knownPeople)은 계정 이름 뒤의 ‘ (팀 이름)’을 떼고 쓴다. 본인 이름도 같은 표기로 맞춘다.
const registeredName = name => String(name).replace(/\s+\([^)]*\)$/u, '').trim()
const q = (word, pair) => `‘${word}’${josa(word, pair)}`

export class PeriodChoiceError extends LlmRequestError {
  constructor(field, dates) {
    super('period', '월 경계의 날짜를 확인해 주세요.')
    this.choice = { field, dates }
  }
}

// 기간 말 정리(2026-12-09, 사용자 결정): 끝에 붙은 조사(‘이후로’, ‘다음 달에’)를 떼고, 상대 기간 말과 ‘…지금까지’는 서버가 직접 날짜로 계산해
// 모델의 기간 토큰보다 우선한다(‘다음 달’에 next_week 토큰을 내도 다음 달로 조회). ‘최근·요즘’은 기간이 아니라 기간 없이(오늘까지 최근 순) 조회한다.
const PARTICLE = /\s*(?:으로|로|에는|에|엔|는|은|중에|중|동안)$/u
export const VAGUE_PERIOD = /^(?:최근|요즘|요새|근래|얼마\s*전)$/u
// 날짜 단위·날짜 이름이 하나라도 있어야 기간 말이다(없으면 ‘지난’·‘업무’처럼 기간이 아닌 말)
const PERIOD_UNIT = /\d|주|달|월|일|년|해|분기|요일|오늘|내일|모레|어제|그제|그저께|지금|현재|연말|월말|연초|월초|크리스마스|최근|요즘|요새|근래|얼마|금월|내달|이달|차주|작년|올해|금년|전월/u
export const periodCore = text => String(text ?? '').trim().replace(PARTICLE, '').trim()
function relativeRange(core, today) {
  const monday = shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
  const month = k => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + k); const start = d.toISOString().slice(0, 10); d.setUTCMonth(d.getUTCMonth() + 1); return { start, end: shiftDay(d.toISOString().slice(0, 10), -1) } }
  const year = k => { const y = Number(today.slice(0, 4)) + k; return { start: `${y}-01-01`, end: `${y}-12-31` } }
  const day = n => ({ start: shiftDay(today, n), end: shiftDay(today, n) })
  const week = k => ({ start: shiftDay(monday, 7 * k), end: shiftDay(monday, 7 * k + 6) })
  const table = [[/^오늘$/u, () => day(0)], [/^내일$/u, () => day(1)], [/^어제$/u, () => day(-1)], [/^(?:그제|그저께)$/u, () => day(-2)],
    [/^(?:이번\s*주|금주)$/u, () => week(0)], [/^(?:지난\s*주|저번\s*주)$/u, () => week(-1)], [/^(?:다음\s*주|차주)$/u, () => week(1)],
    [/^(?:이번\s*달|이달|금월)$/u, () => month(0)], [/^(?:지난\s*달|저번\s*달|전월)$/u, () => month(-1)], [/^(?:다음\s*달|내달)$/u, () => month(1)],
    [/^(?:올해|금년)$/u, () => year(0)], [/^(?:작년|지난해)$/u, () => year(-1)]]
  return table.find(([re]) => re.test(core))?.[1]() ?? null
}
// 근거 말을 날짜로(없으면 null). 근거 확인(periodEvidenceDoubts)도 같은 계산을 쓴다.
export function periodTextRange(text, today) {
  const core = periodCore(text)
  if (!core) return null
  const rel = relativeRange(core, today)
  if (rel) return rel
  const untilNow = /^(.+?)\s*(?:지금|현재|오늘)\s*까지$/u.exec(core)
  if (untilNow) { const head = parsePeriodText(untilNow[1], today, untilNow[1], { nearest: true }) ?? relativeRange(periodCore(untilNow[1]), today); if (head?.start) return { start: head.start, end: today } }
  return parsePeriodText(core, today, core, { nearest: true })
}

// 앞 턴 기간에 기댄 말(2026-12-10, rep30 R1-061·R2-064): ‘한 주 전에도’·‘그 전 주’·‘그 전날’·‘다음 날’·‘그 주’는 오늘이 아니라
// 직전에 조회한 기간을 기준으로 옮긴다. 이전 기간이 없으면 쓰지 않는다(평소 해석으로 둔다). ‘다음 주’처럼 오늘 기준인 말은 여기 넣지 않는다.
const ANCHORED_PERIOD = [
  [/^(?:그\s*)?(?:한\s*주|일주일|1\s*주일?)\s*전$|^그\s*전\s*주$|^그\s*주\s*전$/u, -7],
  [/^그\s*다음\s*주$|^그\s*주\s*다음\s*주$/u, 7],
  [/^(?:그\s*)?전\s*날$|^(?:그\s*)?하루\s*전$/u, -1],
  [/^(?:그\s*)?다음\s*날$|^이튿날$/u, 1],
  [/^그\s*(?:주|날|때|기간)$/u, 0]]
export function anchoredShift(text) {
  const core = String(text ?? '').trim().replace(/(?:에도|에는|에서|엔|에|도|은|는|이랑|랑|하고|건)$/u, '').trim()
  return ANCHORED_PERIOD.find(([re]) => re.test(core))?.[1] ?? null
}
function priorBounds(context) {
  const [start, end] = typeof context?.period === 'string' ? context.period.split('~') : [context?.period?.start, context?.period?.end]
  return start && end ? { start, end } : null
}
// 이어서 묻는 말(‘그럼 미제출자는 이름으로’): 기간 말이 없는 같은 종류의 회의·업무보고 후속은 앞 턴 기간을 잇는다(R1-061#2).
// 업무 목록은 기간 없음이 ‘전체’라는 뜻일 수 있어 넣지 않는다.
const FOLLOW_UP_CUE = /^\s*(?:그럼|그러면|그\s*중|거기서|거기|그\s*팀|그\s*사람|그거|그것|그\s*회의|그\s*보고|아까|방금|이번엔|그리고)/u

// 기간: 근거 말(period_text)을 날짜 정책으로 계산 → 없으면 토큰. previous는 이전 실행 계획의 날짜.
export function canonicalPeriod(request, { today, context, question = '' }) {
  const raw = String(request.period_text ?? '').trim()
  const prior = priorBounds(context)
  const shift = prior && raw ? anchoredShift(raw) : null
  if (shift !== null) return { range: { start: shiftDay(prior.start, shift), end: shiftDay(prior.end, shift) }, from: 'anchored' }
  // 넓힌 형식(e4, ASSISTANT_V2_WIDE=1): previous + 경계 말(‘9일까지’·‘15일부터’) = 앞 기간의 끝(또는 시작)만 바꾼다. 판단은 모델, 계산은 서버.
  if (process.env.ASSISTANT_V2_WIDE === '1' && request.period === 'previous' && raw && prior) {
    const core = periodCore(raw)
    const anchoredCore = /^\d{1,2}\s*일/u.test(core) && prior.start.slice(0, 7) === prior.end.slice(0, 7) ? `${prior.start.slice(0, 4)}년 ${Number(prior.start.slice(5, 7))}월 ${core}` : core
    const edge = parsePeriodText(anchoredCore, today, anchoredCore, { nearest: true })
    if (edge?.end && !edge.start && edge.end >= prior.start) return { range: { start: prior.start, end: edge.end }, from: 'previous-edge' }
    if (edge?.start && !edge.end && edge.start <= prior.end) return { range: { start: edge.start, end: prior.end }, from: 'previous-edge' }
  }
  if (prior && !raw && (!request.period || request.period === 'none') && ['meeting', 'report'].includes(request.action)
    && context?.action === request.action && assistOn('follow-up-period') && FOLLOW_UP_CUE.test(question)) return { range: prior, from: 'follow-up' }
  if (request.period !== 'previous' && raw && VAGUE_PERIOD.test(periodCore(raw))) return { range: null, from: 'vague' }
  let text = periodCore(raw)
  // 날짜 단위가 전혀 없는 말(‘지난 마감 건도’의 ‘지난’)은 기간 말이 아니다. 토큰(last_month 등)도 근거가 없으므로 기간 없이 조회한다(R2-067).
  // ‘곧 마감·마감 임박’ + next_days(N일 안)는 토큰이 날짜를 정하므로 예외(e4 학습 데이터, 2026-12-11)
  if (request.period !== 'previous' && request.period !== 'next_days' && text && !PERIOD_UNIT.test(text)) return { range: null, from: 'not-period' }
  // 경계 없이 옮겨 적은 ‘연말’·‘월말’·‘크리스마스’는 질문에서 바로 뒤에 붙은 경계말을 함께 읽는다(R2-009: 근거 말 ‘연말’, 질문 ‘…연말까지’)
  // 바로 앞에 붙은 시작 말(‘크리스마스 지나고 연말까지’, ‘26일부터 월말까지’)도 같은 범위로 함께 읽는다.
  if (/^(?:연말|월말|크리스마스)$/u.test(text)) {
    const span = new RegExp(`((?:크리스마스\\s*(?:이브\\s*)?(?:지나고|지나서|다음\\s*날\\s*부터|이후|부터)|(?:\\d{1,2}\\s*월\\s*)?\\d{1,2}\\s*일\\s*부터)\\s*)?${text}(\\s*(?:전까지|까지|부터|이후))?`, 'u').exec(question)
    if (span) text = `${span[1] ?? ''}${text}${span[2] ?? ''}`.trim()
  }
  if (request.period !== 'previous' && text) {
    const direct = relativeRange(text, today) ?? (/(?:지금|현재|오늘)\s*까지$/u.test(text) ? periodTextRange(text, today) : null)
    if (direct) return { range: direct, from: 'text' }
    // 달 없는 날짜·날짜 범위(‘27일’, ‘24일부터 27일까지’, ‘23일~29일’, ‘7~11일’)
    const bareDay = /^\d{1,2}\s*일?(?:\s*(?:부터|에서|~|∼|–|-)\s*\d{1,2}\s*일)?(?:\s*(?:이후|부터|이전|전까지|까지|에))?$/u.test(text) && /일/u.test(text)
    const [priorStart, priorEnd] = typeof context?.period === 'string'
      ? context.period.split('~') : [context?.period?.start, context?.period?.end]
    const priorMonth = priorStart?.slice(0, 7)
    const priorAnchored = bareDay && priorMonth && priorMonth === priorEnd?.slice(0, 7)
    const anchored = priorAnchored ? `${priorMonth.slice(0, 4)}년 ${Number(priorMonth.slice(5))}월 ${text}` : text
    let parsed = parsePeriodText(anchored, today, anchored, { nearest: true })
    // 달 없는 날짜가 이번 달로 풀려 오늘보다 뒤인데, 이미 있는 기록(회의록·업무보고·완료한 업무)을 묻는 경우 → 지난달(사용자 결정 2026-12-09)
    const pastRecord = request.action === 'meeting' || request.action === 'report'
      || (request.action === 'work' && request.date_field === 'completed')
    if (bareDay && !priorAnchored && pastRecord && parsed?.start && parsed.start > today) {
      const prev = shiftDay(`${today.slice(0, 7)}-01`, -1)
      const lastMonth = `${prev.slice(0, 4)}년 ${Number(prev.slice(5, 7))}월 ${text}`
      const inLastMonth = parsePeriodText(lastMonth, today, lastMonth, { nearest: true })
      // 지난달에 그 날이 없으면(11월 31일) 이번 달 미래 날짜로 두지 않고 되묻는다(2026-12-09)
      if (!inLastMonth || inLastMonth.start?.slice(0, 7) !== prev.slice(0, 7)) throw new LlmRequestError('period', `${Number(prev.slice(5, 7))}월에는 ${text.match(/\d{1,2}/u)[0]}일이 없어요. 날짜를 달과 함께 말씀해 주세요(예: ${Number(prev.slice(5, 7))}월 30일).`)
      parsed = inLastMonth
    }
    if (parsed) {
      const boundary = /^(?:\d{4}\s*년\s*)?\d{1,2}\s*월\s*(이후|부터|이전|전까지|까지)$/u.exec(text)
      // 달 경계(2026-12-11, 사용자 결정 P4-08): ‘11월 이후’는 11월을 빼고 12월 1일부터, ‘11월부터’는 11월 1일부터,
      // ‘11월까지’는 11월 30일까지, ‘11월 전까지’는 10월 31일까지. 뜻이 갈리는 ‘11월 이전’만 되묻는다.
      if (boundary) {
        const month = (parsed.start ?? parsed.end).slice(0, 7), first = `${month}-01`
        const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
        if (boundary[1] === '이후') return { range: { ...parsed, start: shiftDay(last, 1) }, from: 'text' }
        if (boundary[1] === '부터') return { range: { ...parsed, start: first }, from: 'text' }
        if (boundary[1] === '까지') return { range: { ...parsed, end: last }, from: 'text' }
        if (boundary[1] === '전까지') return { range: { ...parsed, end: shiftDay(first, -1) }, from: 'text' }
        throw new PeriodChoiceError('end', [shiftDay(first, -1), last])
      }
      return { range: parsed, from: 'text' }
    }
    if (!request.period || request.period === 'none') throw new LlmRequestError('period', `${q(text, '을/를')} 날짜로 계산하지 못했습니다.`)
  }
  const range = periodOf({ ...request, period_text: '' }, { today, context, question: '' })
  return { range, from: range ? 'token' : null }
}

export function canonicalWork(request, { question, today, viewerName, companies, context, people = [], companyAliases = null, personAliases = null }) {
  const applied = []
  // 근거 집합: 질문에 나온 등록 이름 + 이전 실행 계획의 이름 + 본인
  const companyEvidence = [...companiesInQuestion(question, companies, companyAliases), ...(context?.companies ?? []), ...(context?.excludeCompanies ?? [])]
  const personEvidence = [...companiesInQuestion(question, people, personAliases), ...(context?.name ? [context.name] : []), ...(viewerName ? [viewerName, registeredName(viewerName)] : [])]
  const toCanonical = (value, aliases, names) => { const key = companyKey(value); return names.find(name => companyKey(name) === key || (aliases?.[name] ?? []).some(alias => companyKey(alias) === key)) ?? null }
  // 업체 칸의 등록 직원 이름 → 담당자 칸(개체 해석)
  const isPersonName = name => toCanonical(name, personAliases, people) && !toCanonical(name, companyAliases, companies)
  // 조건을 하나라도 버려야 하는 충돌(직원 여러 명, 담당자와 다른 직원, 같은 업체의 포함·제외)은 고르지 않고 되묻는다(Codex A1 검토).
  const stray = (request.include_companies ?? []).filter(isPersonName)
  const strayPeople = [...new Set(stray.map(name => toCanonical(name, personAliases, people)))]
  if (strayPeople.length > 1) throw new LlmRequestError('person', `업체 칸에 직원 이름(${strayPeople.map(name => `‘${name}’`).join(', ')})이 여러 명 들어 있습니다. 누구의 업무를 볼지 말씀해 주세요.`)
  const personGiven = String(request.person ?? '').trim()
  if (strayPeople.length && personGiven) {
    const given = toCanonical(personGiven, personAliases, people) ?? people.find(name => samePerson(personGiven, name)) ?? personGiven
    if (given !== strayPeople[0]) throw new LlmRequestError('person', `담당자 ${q(given, '와/과')} ${q(strayPeople[0], '을/를')} 함께 받았습니다. 누구의 업무를 볼지 말씀해 주세요.`)
  }
  if (stray.length) applied.push(`‘${stray[0]}’을(를) 업체가 아니라 담당자로 봤어요.`)
  const personAsked = personGiven || stray[0] || ''
  let person = null
  if (personAsked) {
    person = toCanonical(personAsked, personAliases, people) ?? people.find(name => samePerson(personAsked, name)) ?? null
    if (!person) throw new LlmRequestError('person', `${q(personAsked, '이라는/라는')} 직원을 찾지 못했습니다. 이름을 확인해 주세요.`)
    if (!personEvidence.some(name => name === person)) throw new LlmRequestError('person', `${q(person, '은/는')} 질문에 나온 직원이 아닙니다.`)
  }
  const companyNames = (names, field) => {
    const out = []
    for (const name of names ?? []) {
      const known = toCanonical(name, companyAliases, companies)
      if (!known) throw new LlmRequestError(field, `${q(name, '은/는')} 등록 업체가 아닙니다.`)
      if (!companyEvidence.includes(known)) throw new LlmRequestError(field, `${q(known, '은/는')} 질문에 나온 업체가 아닙니다.`)
      if (!out.includes(known)) out.push(known)
    }
    return out
  }
  const include = companyNames((request.include_companies ?? []).filter(name => !isPersonName(name)), 'companies')
  const exclude = companyNames(request.exclude_companies, 'excludeCompanies')
  const both = include.filter(name => exclude.includes(name))
  if (both.length) throw new LlmRequestError('companies', `${q(both[0], '을/를')} 포함과 제외에 함께 받았습니다. 그 업체를 볼지 뺄지 말씀해 주세요.`)
  // 검색어: LLM이 정한 그대로(업체 이름과 같아도 본문 검색). 질문·이전 계획에 없는 말이면 되묻는다.
  const keyword = String(request.keyword ?? '').trim().slice(0, 40)
  if (keyword && !companyKey(question).includes(companyKey(keyword)) && keyword !== context?.keyword) throw new LlmRequestError('keyword', `검색어 ${q(keyword, '이/가')} 질문에 없습니다.`)
  const { range } = canonicalPeriod(request, { today, context, question })
  let status = request.status ?? 'all'
  if (request.overdue && ['all', 'done'].includes(status)) { status = 'open'; applied.push('기한이 지난 업무는 미완료 업무만 셌어요.') }
  const dateField = status === 'done' && (request.date_field ?? 'overlap') === 'overlap' ? 'completed' : request.date_field ?? 'overlap'
  const team = String(request.team ?? '').trim()
  const scope = team ? 'team' : request.scope === 'company' ? 'company' : request.scope === 'my_team' ? 'team' : 'authorized'
  const personFilter = person ?? (request.scope === 'self' ? viewerName : null)
  const direction = { due_asc: 'asc', due_desc: 'desc' }[request.sort]
  const intent = request.output === 'count' ? 'count' : 'list'
  const plan = { version: 1, domain: 'work', intent, scope,
    filters: { team: team || (scope === 'team' ? '우리팀' : null), person: personFilter, keyword: keyword || null,
      ...(include.length && { companies: include }), ...(exclude.length && { excludeCompanies: exclude }),
      excludeKeywords: [], status, overdue: Boolean(request.overdue), period: range ? { ...range, field: dateField } : null },
    groupBy: null, sort: direction && intent === 'list' ? { field: 'due', direction } : null }
  const canonical = { action: 'work', scope: request.scope, team, person: person ?? '', status, overdue: Boolean(request.overdue),
    range: range ? { start: range.start ?? null, end: range.end ?? null } : null, date_field: dateField, output: request.output, sort: request.sort ?? 'none',
    include_companies: include, exclude_companies: exclude, keyword }
  return { plan, canonical, applied }
}

// 대화 상태 기록(A2): 실행한 요청을 확정 값(등록 이름·정규화한 상태·완료일 기준·계산한 날짜)으로 바꿔 남긴다.
// 다음 턴의 ‘previous’·근거 확인은 LLM이 낸 원래 요청이 아니라 실제로 실행한 이 값을 잇는다.
export function canonicalRecordEntry(request, ctx) {
  if (request.action === 'work' && request.output !== 'group_count') {
    const { canonical } = canonicalWork(request, ctx)
    return { request: { ...request, person: canonical.person, include_companies: canonical.include_companies, exclude_companies: canonical.exclude_companies,
      status: canonical.status, keyword: canonical.keyword, date_field: canonical.date_field }, range: canonical.range }
  }
  return { request, range: canonicalPeriod(request, { today: ctx.today, context: ctx.context, question: ctx.question }).range }
}

// 기간 근거(의미 검증, Codex A1 검토): LLM이 옮겨 적은 기간 말(period_text)이 질문에 없으면 날짜를 지어냈을 수 있다.
// 날짜 계산은 그대로 하되(되묻지 않음) 경고로 밝힌다. 이전 기간 잇기(previous)는 기록된 날짜를 쓰므로 보지 않는다.
const PERIOD_WORD = { today: '오늘', tomorrow: '내일', this_week: '이번 주', last_week: '지난주', next_week: '다음 주', this_month: '이번 달', last_month: '지난달', next_days: '앞으로 며칠' }
export function periodEvidenceDoubts(requests, question, today = null, hasPrior = false) {
  const said = companyKey(question)
  const out = []
  for (const r of requests) {
    const text = String(r.period_text ?? '').trim()
    if (r.period === 'previous') continue
    // 앞 턴 기간에 기댄 말은 이전 기간이 있으면 근거가 된다(canonicalPeriod가 그 기간을 옮겨 쓴다)
    if (hasPrior && text && said.includes(companyKey(text)) && anchoredShift(text) !== null) continue
    // ‘최근·요즘’: 기간 없이 오늘까지 최근 순으로 찾았다고 밝힌다(2026-12-09)
    if (text && said.includes(companyKey(text)) && VAGUE_PERIOD.test(periodCore(text))) { out.push(`${q(periodCore(text), '은/는')} 날짜를 정하지 않고 오늘까지 최근 순으로 찾았어요. 기간을 정하려면 ‘지난주’처럼 말씀해 주세요.`); continue }
    // 날짜 단위가 없는 말은 기간으로 쓰지 않았다(canonicalPeriod not-period)
    if (text && said.includes(companyKey(text)) && !PERIOD_UNIT.test(periodCore(text)) && r.period !== 'next_days') { if (r.period && r.period !== 'none') out.push(`${q(text, '은/는')} 기간을 나타내는 말이 아니어서 기간 조건 없이 찾았어요.`); continue }
    // 옮겨 적은 말이 있어도 기간으로 계산되지 않으면(예: ‘업무’) 토큰의 근거가 아니다
    if (text && said.includes(companyKey(text)) && today && r.period && r.period !== 'none' && !periodTextRange(text, today))
      out.push(`기간 근거로 적은 ${q(text, '은/는')} 기간을 나타내는 말이 아니에요. 기간이 맞는지 확인해 주세요.`)
    else if (text && !said.includes(companyKey(text))) out.push(`기간 ${q(text, '은/는')} 질문에 나온 말이 아니에요. 기간이 맞는지 확인해 주세요.`)
    // 기간 토큰은 늘 근거 말과 함께 낸다(학습 계약). 근거 말 없는 토큰은 기간을 지어냈을 수 있다.
    else if (!text && r.period && r.period !== 'none') out.push(`기간(${PERIOD_WORD[r.period] ?? r.period})을 질문의 어느 말에서 정했는지 확인하지 못했어요. 기간이 맞는지 확인해 주세요.`)
  }
  return [...new Set(out)]
}
