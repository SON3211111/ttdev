import { calendarMonth, choice, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'
import { dueWords, expressionSlots, meaninglessWord, negatedStatus, relativeDate, statusSlot, stripExpressions, stripWorkStatePhrases, stripWorkStatusSets, deadlineNotPassed, explicitOpenState } from './assistant-slots.mjs'
import { QueryPlanError, validateWorkStatus, workStatusMembers } from './assistant-query-plan.mjs'
import { requiredWindow } from './assistant-requirements.mjs'

const periods = {
  // 같은 기간을 가리키는 업무 문서체 표현(금일·익일·금주·차주·전월 등)도 함께 인식한다.
  today: ['오늘', /오늘|금일|당일/u], tomorrow: ['내일', /내일|명일|익일/u], yesterday: ['어제', /어제|전일/u],
  thisWeek: ['이번 주', /이번\s*주|금주/u], nextWeek: ['다음 주', /다음\s*주|차주/u], lastWeek: ['지난 주', /지난\s*주|저번\s*주|전주/u],
  thisMonth: ['이번 달', /이번\s*(?:달|월)|당월|금월/u], nextMonth: ['다음 달', /다음\s*(?:달|월)|익월|차월/u], lastMonth: ['지난 달', /지난\s*(?:달|월)|저번\s*달|전월/u],
}
export const statuses = { waiting: '대기', progress: '진행 중', done: '완료', overdue: '기한 초과', open: '미완료', all: '모든 상태' }
export const workStatusLabel = status => typeof status === 'object'
  ? workStatusMembers(status).map(state => statuses[state]).join('·') : statuses[status]
export const dateFields = { due: '마감일', start: '시작일', overlap: '업무 기간', completed: '완료일' }
// overdue: 기한 초과 조건(마감일 < 오늘, 미완료). 업무 상태(status)와 독립적으로 함께 적용한다.
export const defaultScope = { name: null, team: null, keyword: null, exclude: null, period: null, status: 'open', dateField: 'overlap', overdue: false, notOverdue: false, companies: null, personal: null, referents: null }
// 기록 종류: '개인 업무·일정·캘린더'는 등록한 본인만 보는 개인 기록만 조회한다(personal: 'only').
export const personalRecordPattern = /개인\s*(?:업무|일정|캘린더|할\s*일)/u
// 포함 연산(ADD): "완료된 것도 포함해서", "대기도 같이" — 이전 조건에 더한다(좁히지 않는다).
export const inclusionCue = /(?:도|까지)\s*(?:포함|같이|함께)|포함(?:해서|하여|해|시켜|한)/u
export const companyWorkScope = '회사 전체'
const isoDate = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u
const isoMonth = /^\d{4}-(?:0[1-9]|1[0-2])$/u
const monthPattern = /(?:(?:(?<year>\d{4})\s*년|(?<relativeYear>내년|올해|금년|작년|재작년))\s*)?(?<month>1[0-2]|0?[1-9])\s*월(?!\s*\d)/u

// 업무 목록 질문임을 알려 주는 말. 이 말이 없으면 업무 조회로 보지 않는다.
const listWords = /업무|일정|실적|성과|담당|맡|건|마감|시작|완료|진행|대기|지연|밀린|밀려|기한|끝[나내난낸]|(?:^|\s)일들?(?=\s|$)|할\s*일|작업|일거리|뭐\s*(?:해|하|맡)|급한|급해|우선순위|임박|(?:할|해야\s*할|해야\s*될|챙길|챙겨야\s*할|확인할|끝낼|끝내야\s*(?:할|하는)|끝나야\s*(?:할|하는)|처리할)\s*(?:거|것|일)/u
export const workItemNoun = /(?:^|\s)일(?:들)?(?:이|가|을|를|은|는|만|도)?(?=\s|[?？!.]|$)/u
// 근거·경위를 묻는 질문은 원문 검색과 변경 경위 처리로 보낸다.
const reasonWords = /왜|이유|배경|회의록|결정|원인|추천|방법|언제|정했|바뀌|변경|경위|미뤘/u
export const urgentWords = /급한|급해|우선순위|먼저\s*해야|가장\s*빠른|제일\s*빠른|임박/u

const assigneeRole = /담당|맡/u
export const asksWhichTeam = /어느\s*(?:팀|부서)(?:에서|이|가)?/u
const whoPhrase = /누구(?:\s*(?:입니까|인가요|예요|인지|인지요|야|니|냐|지|죠|세요))?|누가/u
const assigneeRequest = /(?:담당자|사람|분|이름)(?:을|를|이|가)?\s*(?:알려|보여|확인)/u
const assigneePhrases = new RegExp(
  String.raw`(?:^|\s)(?:(?:담당|맡)(?:\s*(?:하고\s*있는|고\s*있는|하는|한|은))?(?:\s*(?:거|것|사람|분)|자)?(?:을|를|이|가|은|는)?|${whoPhrase.source}|(?:사람|분|이름)(?:을|를|이|가)?|(?:알려|보여)\s*\S*|확인\s*\S*)(?=\s|[?!.？！。]|$)`, 'gu')

export function assigneeWorkQuestion(question, previous, viewerName, today) {
  if (reasonWords.test(question) || !assigneeRole.test(question) || !(whoPhrase.test(question) || assigneeRequest.test(question))) return null
  const terms = question.replace(asksWhichTeam, ' ').replace(assigneePhrases, ' ')
  const filters = workQuestion(`${terms} 업무`, null, viewerName, today)
  if (filters?.name || filters?.team || filters?.keyword) return { filters }
  if (previous && /^(?:그\s*중|그\s*업무\s*들)/u.test(question)) return { filters: previous }
  return { filters: null }
}

const teamPattern = /(?:^|\s)(?<team>[\p{L}·]{1,30}(?:\s?\d{1,2})?(?:팀|부서|연구소|본부|센터|지사|실)(?:\s?\([^)]{1,20}\))?)(?![장원별])(?:\s*부서)?(?:에서는|에서|에는|의|에|은|는|이|가)?(?=\s|$)/u
const companyScopePattern = /(?:^|\s)(?:회사\s*(?:의\s*)?(?:전체|모든)(?:적으로)?|전사적(?:으로|인)?|전사(?:\s*전체)?|전체\s*(?:부서|팀))(?:의)?(?=\s|업무|일정|$)/u
const ownTeam = /^(?:우리|내|저희)\s*(?:팀|부서)$/u
const titledPerson = /(?:^|\s)(?<name>[가-힣]{2,4}|[가-힣]\s[가-힣]{1,3})\s*(?:프로|팀장|본부장|대표|님|씨)(?:님)?(?:가|이|은|는|의|한테)?(?=\s|$)/u
const assigningPerson = /(?:^|\s)(?!(?:사람|담당자|팀원|직원)(?:가|이|은|는|의)\s)(?<name>[가-힣]{2,4})(?:가|이|은|는|의)\s*(?=(?:지금\s*|현재\s*|요즘\s*)?(?:맡|담당|진행|하고\s*있|하는\s))/u
// "내 업무", "내가 해야 할 일"처럼 질문한 사람 본인을 가리키는 말. "내일"의 "내"는 제외한다.
const selfWord = /(?:^|\s)(?:(?:내|제|나의|저의)\s*(?=업무|일정|담당|할\s*일|마감|건|작업)|(?:내가|제가|나는|저는|나한테|저한테|나|저)(?=\s|$))/u
const datePattern = /(?:(?:(?<year>\d{4})\s*(?:년|[-./])|(?<relativeYear>내년|올해|금년|작년|재작년))\s*)?(?<month>\d{1,2})\s*(?:월|[-./])\s*(?<day>\d{1,2})\s*일?/u
const dateToken = datePattern.source.replace(/\(\?<\w+>/gu, '(?:')
const dateRangePattern = new RegExp(String.raw`(?<from>${dateToken})\s*(?:[~〜～]|부터)\s*(?<to>${dateToken}|\d{1,2}\s*일)(?:\s*까지)?`, 'u')
const rejectedRelativePeriod = new RegExp(String.raw`(?:${Object.values(periods).map(([, pattern]) => pattern.source).join('|')})(?:에|은|는)?\s*(?:말고|빼고|제외하고)`, 'gu')
export const stripRejectedWorkPeriod = question => question.replace(rejectedRelativePeriod, ' ')
const validDay = value => isoDate.test(value) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value)
const calendarYear = ({ year, relativeYear }, current) => year ?? (relativeYear ? String(+current + ({ 내년: 1, 올해: 0, 금년: 0, 작년: -1, 재작년: -2 })[relativeYear]) : current)
const canonicalDay = (groups, fallbackYear) => `${calendarYear(groups, fallbackYear)}-${groups.month.padStart(2, '0')}-${groups.day.padStart(2, '0')}`
export function parseWorkRange(period) {
  if (typeof period !== 'string' || !period.includes('~')) return null
  const dates = period.split('~')
  if (dates.length !== 2 || !dates.some(Boolean) || dates.some(date => date && !validDay(date))) return null
  const [from, to] = dates
  return from && to && from > to ? null : [from || null, to || null]
}
const weekdayPattern = /(?:(?<week>이번|다음|지난)\s*주\s*)?(?<weekday>[월화수목금토일])요일/u
const weekdays = '월화수목금토일'
// "'삼성' 빼고", "삼성 들어간 거 제외하고"
// 제외 대상과 '빼고·제외' 사이에는 대상을 가리키는 말(관련·쪽·건·거·업무)이 올 수 있다: "삼성전자 건 빼고", "KT 관련 업무 제외하고"
const excludePattern = /["'‘’“”]?(?<word>[\p{L}\p{N}]{2,20})["'‘’“”]?\s*(?:이|가)?\s*(?:들어간|포함된|관련된?)?(?:\s*(?:관련|쪽|건|거|것|업무|일)(?:들)?){0,2}\s*(?:은|는|을|를)?\s*(?:빼고|제외(?:하고|한)?)/u
const english = [[/\bmy\s+(?:tasks?|work|todos?)\b/giu, '내 업무'], [/\bthis\s+week\b/giu, '이번 주'], [/\bnext\s+week\b/giu, '다음 주'],
  [/\blast\s+week\b/giu, '지난 주'], [/\btoday\b/giu, '오늘'], [/\btomorrow\b/giu, '내일'], [/\byesterday\b/giu, '어제'],
  [/\boverdue\b/giu, '지연'], [/\b(?:done|completed)\b/giu, '완료'], [/\b(?:tasks?|work|todos?)\b/giu, '업무'],
  [/\b(?:what|are|is|the|show|me|list|please|do|i|have|any|for)\b/giu, ' ']]

// 사내에서 흔히 쓰는 업체 약칭을 등록된 이름으로 바꿉니다. 단어 전체가 약칭일 때만 바꿉니다(조사는 허용).
// 오답노트(질문 기록)에서 나온 별칭 후보는 여기에 추가합니다.
const aliasList = [['삼전', '삼성전자'], ['삼바', '삼성바이오로직스'], ['하닉', 'SK하이닉스'], ['현차', '현대자동차'], ['현대차', '현대자동차'],
  ['한전', '한국전력공사'], ['한화에어로', '한화에어로스페이스'], ['두산에너', '두산에너빌리티'], ['엘지', 'LG'], ['엘지화학', 'LG화학'],
  ['에스케이', 'SK'], ['SKT', 'SK텔레콤'], ['기아차', '기아'], ['카카오뱅크', '카카오뱅크']]
const aliases = aliasList.filter(([alias, name]) => alias !== name).map(([alias, name]) =>
  [new RegExp(`(?<![가-힣A-Za-z0-9])${alias}(?=$|[\\s,.?!？]|(?:은|는|이|가|을|를|의|에|도|만|과|와|랑|쪽|건|관련)(?![가-힣]))`, 'giu'), name])
export const expandAliases = question => aliases.reduce((value, [pattern, name]) => value.replace(pattern, name), question)

const conditionPhrases = /(?:기한|마감|마감일|납기)\s*(?:이|을|가)?\s*(?:지난|지나간|넘[긴은어]|넘어간|넘겨진)\S*|넘긴\S*|밀려\S*|늦어진\S*|안\s*끝\S*|못\s*끝\S*|아직\s*(?:안|못)|(?:끝나|끝내|처리해|마무리해)야\S*|마친\S*|처리된\S*|(?:시작|착수)\s*전|완료\s*포함|모든\s*상태|기한\s*초과\S*|안\s*끝난|미\s*완료\S*|(?:진행|대기)\s*중\S*|(?:완료|진행|대기|지연|밀린|끝난|끝낸|마감|기한|시작|실적|성과)\S*|까지/gu
const listPhrases = /(?:하고\s*있는|하는)\s*(?=업무|작업|일(?:\s|$)|건(?:\s|$))|뭐(?:가)?\s*있는지|업무\S*|일정\S*|할\s*일|담당\S*|맡\S*|작업\S*|일거리\S*|건(?=\s|$)|(?:급한|급해|우선순위|임박)\S*|먼저\s*해야/gu
const particleOnly = /^(?:에|에서|에는|의|은|는|이|가|을|를|도|만|요|까지|부터|중|중에|중에서|및|와|과|랑)$/u
const shortFiller = /^(?:다|거|것|게|건|할|한|그|중|개|몇|좀|돼|되|된|될|있|없|나|저|뭐|뭔|뭘|또|해|했|하|제일|가장|젤)(?:어|어요|요|야|냐|나|나요|니|지|죠|는|은|이|가|을|을까|를|에|에서|만|도|들|습니까|는지|던|었어|있어|있나|있니|있는|있지|가요|인가요|건가요|든|게|개|있어요|고|고\s*있어|는\s*거|ㄴ|면)?$/u
const narrowingReply = /^(?:그\s*중(?:에|에서)?\s*)?[^\s?？]+(?:\s+[^\s?？]+)?\s*(?:만|은|는)?\s*(?:담당(?:은|만|자는?|하는\s*거)?|거만|것만)?\s*(?:보여\s*줘|알려\s*줘|봐\s*줘|요)?\s*[?？!.]*$/u
const departmentWord = /(?:팀|연구소|본부|센터|지사|실)$/u
const longFiller = /^(?:무엇|무슨|어떤|어떻게|어때|알려|보여|정리|요약|말해|확인|체크|현황|상황|목록|리스트|전체|전부|모두|모든|전사|회사|예정|잡혀|잡힌|해야|하는|지금|현재|요즘|그중|혹시|대해|관련|해줘|해주|해줄|줘|주세요|줄래|부탁|있는|있어|있나|있니|있는지|있을|상태|팀|우리|제가|내가|저희|아직|건이야|건이에요|건인지|건수)[가-힣]{0,6}$/u
const particleTail = /(?:에서는|에서|에는|으로|에게|까지|부터|이랑|이에요|예요|이야|인가요|인지|은|는|을|를|의|에|도|만)$/u

export function validateWorkContext(value) {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'excludeCompanies' && !Object.hasOwn(defaultScope, key))) validate('context')
  const period = value.period == null ? null : isoDate.test(value.period) || isoMonth.test(value.period) || parseWorkRange(value.period)
    ? value.period : choice(value.period, 'context', Object.keys(periods))
  let status
  try {
    status = validateWorkStatus(value.status)
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    validate('context')
  }
  if (status == null) validate('context')
  if (value.companies != null && (!Array.isArray(value.companies) || value.companies.length > 10)) validate('context')
  if (value.excludeCompanies != null && (!Array.isArray(value.excludeCompanies) || value.excludeCompanies.length > 10)) validate('context')
  return {
    ...(value.companies?.length && { companies: value.companies.map(name => text(name, 'context', 80)) }),
    ...(value.excludeCompanies?.length && { excludeCompanies: value.excludeCompanies.map(name => text(name, 'context', 80, true)) }),
    ...(value.personal != null && { personal: choice(value.personal, 'context', ['only']) }),
    name: text(value.name, 'context', 80),
    team: text(value.team, 'context', 60),
    overdue: value.overdue === true,
    ...(value.notOverdue === true && value.overdue !== true && { notOverdue: true }),
    ...(Array.isArray(value.referents) && value.referents.length && { referents: value.referents.slice(0, 5).map(name => text(name, 'context', 80, true)) }),
    keyword: text(value.keyword, 'context', 40),
    exclude: text(value.exclude, 'context', 40),
    period,
    status,
    dateField: choice(value.dateField, 'context', Object.keys(dateFields)),
  }
}

// 특정 날짜("11월 27일", "11/27")와 요일("금요일", "다음 주 월요일")을 YYYY-MM-DD로 바꾼다.
function explicitDate(question, today) {
  const range = question.match(dateRangePattern)
  if (range) {
    const from = canonicalDay(range.groups.from.match(datePattern).groups, today.slice(0, 4))
    const end = range.groups.to.match(datePattern)?.groups
    const to = end ? canonicalDay(end, end.relativeYear ? today.slice(0, 4) : from.slice(0, 4)) : `${from.slice(0, 8)}${range.groups.to.match(/\d+/u)[0].padStart(2, '0')}`
    return [`${from}~${to}`, range[0]]
  }
  const relative = relativeDate(question, today)
  if (relative) return relative
  const date = question.match(datePattern)
  if (date) {
    const value = canonicalDay(date.groups, today.slice(0, 4))
    if (validDay(value)) return [value, date[0]]
  }
  const weekday = question.match(weekdayPattern)
  if (weekday) {
    const monday = shiftDay(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7))
    const offset = { 다음: 7, 지난: -7 }[weekday.groups.week] ?? 0
    return [shiftDay(monday, offset + weekdays.indexOf(weekday.groups.weekday)), weekday[0]]
  }
  // "11월 실적"처럼 달만 말하면 그 달 전체(YYYY-MM)다.
  const month = question.match(monthPattern)
  if (month) return [`${calendarYear(month.groups, today.slice(0, 4))}-${month.groups.month.padStart(2, '0')}`, month[0]]
  return null
}

export const normalizeQuestion = question => english.reduce((value, [pattern, word]) => value.replace(pattern, word), question.normalize('NFKC'))
  .replace(/(?<![\p{L}\p{N}])울\s*팀(?![장원])/gu, '우리팀')
  .replace(/(기한|마감)\s*넘은/gu, '$1 지난')
  .replace(/(우리|내|저희)\s+(?:팀(?![장원])|부서)/gu, '$1팀')

export function incompleteWorkConditions(question, conditions) {
  return !reasonWords.test(question) && /업무|일정|할\s*일|작업/u.test(question)
    && (conditions.team || conditions.period || conditions.person)
    && (conditions.words.length > 2 || conditions.words.some(word => word.length < 2))
}

// 질문에서 팀·사람·본인·기간·날짜·제외어를 뽑고, 군더더기를 버린 나머지 단어를 돌려준다.
// extraFiller는 회의 질문처럼 호출하는 쪽에서 더 버릴 말이다.
export function extractConditions(question, { viewerName = null, today = seoulToday(), extraFiller = null } = {}) {
  let rest = ' ' + stripWorkStatusSets(normalizeQuestion(question)).replace(/[?!.,？！。]+/gu, ' ') + ' '
  const take = match => { if (match) rest = rest.replace(match[0], ' '); return match }
  const excluded = take(rest.match(excludePattern))?.groups.word ?? null
  // "완료된 거 빼고·말고"는 검색어 제외가 아니라 상태 조건이다(상태 슬롯에서 처리).
  const exclude = excluded && !negatedStatus(excluded) ? excluded : null
  rest = rest.replace(/(?:^|\s)[가-힣]+\s*(?:거|것|건)?(?:들)?\s*말고(?=\s|$)/u, match => negatedStatus(match) ? ' ' : match)
  const teamText = take(rest.match(teamPattern))?.groups.team
  const team = teamText ? (ownTeam.test(teamText) ? '우리팀' : teamText) : null
  const person = (take(rest.match(titledPerson)) ?? take(rest.match(assigningPerson)))?.groups.name ?? null
  const self = viewerName && take(rest.match(selfWord)) ? viewerName : null
  // "오늘부터 7일 이내", "앞으로 일주일 안에": 기준일부터 N일 뒤까지의 범위(오늘 하루로 줄이지 않는다).
  const window = requiredWindow(rest, today)
  const dated = window ? [`${window.start}~${window.end}`, window.evidence] : explicitDate(rest, today)
  const periodKey = dated ? null : Object.entries(periods).find(([, [, match]]) => match.test(rest))?.[0]
  const periodText = dated?.[1] ?? (periodKey ? rest.match(periods[periodKey][1])[0] : null)
  // 지난 시점까지("어제까지였는데", "지난주까지")는 그 끝을 상한으로 하는 기한 구간(~끝)이다.
  // 앞으로의 시점("내일까지", "금요일까지")은 기존 승인 기준대로 그날 마감이다(상한 포함 여부는 정책 미확정).
  const at = periodText ? rest.indexOf(periodText) : -1
  const after = at >= 0 ? rest.slice(at + periodText.length) : ''
  const bound = after.match(/^\s*(?:까지|이전)/u)
  const resolvedEnd = periodText && !String(dated?.[0] ?? '').includes('~') ? workPeriod(dated?.[0] ?? periodKey, today)?.[1] : null
  const upTo = Boolean(bound) && Boolean(resolvedEnd) && resolvedEnd < today
  if (at >= 0) rest = rest.slice(0, at) + ' ' + after.slice(bound?.[0].length ?? 0)
  const resolvedPeriod = dated?.[0] ?? periodKey ?? null
  const period = upTo ? '~' + resolvedEnd : resolvedPeriod
  if (extraFiller) rest = rest.replace(extraFiller, ' ')
  const expression = expressionSlots(rest)
  const ignored = []
  const words = stripWorkStatePhrases(stripExpressions(rest))
    .replace(/(?:^|\s)(?:누적|현재까지)\s*(?=기한\s*초과|지연)/gu, ' ')
    .replace(conditionPhrases, ' ').replace(listPhrases, ' ')
    .replace(/(?<=[\p{L}\p{N}])\s+쪽(?=\s|$)/gu, ' ')
    .replace(/(?:^|\s)(?:조회|검색)(?:\s*(?:해\s*줘|하기|요))?\s*$/u, ' ')
    .replace(/(?:^|\s)(?:업체|고객사|거래처)(?:명|인|의|는|가)?(?=\s|$)/gu, ' ')
    .split(/\s+/u).filter(Boolean)
    .map(word => particleOnly.test(word) || shortFiller.test(word) || longFiller.test(word) ? '' : word)
    .map(word => { const stripped = word.replace(particleTail, ''); return stripped.length >= 2 ? stripped : word })
    .filter(word => word && !particleOnly.test(word) && !shortFiller.test(word) && !longFiller.test(word) && !workItemNoun.test(word))
    // 서술어 활용형·부사처럼 대상을 가리키지 않는 말은 검색어 후보에서 뺀다(무시한 말은 ignored로 남긴다).
    .filter(word => meaninglessWord(word) ? (ignored.push(word), false) : true)
  return { team, person, self, period, upTo, exclude, words, expression, ignored, notOverdue: deadlineNotPassed.test(normalizeQuestion(question)), openState: explicitOpenState(normalizeQuestion(question)), personal: personalRecordPattern.test(question) ? 'only' : null, inclusive: inclusionCue.test(question),
    statedStatus: statusSlot(normalizeQuestion(question)) ?? null }
}

// 업무 목록 질문을 조건으로 바꾼다. 남은 단어가 1~2개면 키워드(사람 이름 또는 제목·내용 검색어)로 쓴다.
export function workQuestion(question, previous = null, viewerName = null, today = seoulToday(), defaultStatus = defaultScope.status) {
  const normalized = normalizeQuestion(question)
  if (reasonWords.test(normalized)) return null
  const company = normalized.match(companyScopePattern)
  const conditions = extractConditions(company ? normalized.replace(company[0], ' ') : normalized, { viewerName, today })
  const { person, self, period, exclude, words } = conditions
  const team = conditions.team ?? (company ? companyWorkScope : null)
  // 직전 업무 조회를 좁히는 짧은 후속 질문: "기술영업1팀만 보여줘", "그 중 김지우 담당은?", "LG화학은?"
  // 기간·상태는 직전 조회 그대로 두고 팀이나 담당자·키워드만 바꾼다.
  if (previous && !period && words.length <= 1 && narrowingReply.test(normalized.trim())) {
    const teamWord = team ?? (words[0] && departmentWord.test(words[0]) ? words[0] : null)
    const nameWord = person ?? (!teamWord ? words[0] ?? null : null)
    if (teamWord || nameWord || self) {
      return { ...defaultScope, ...previous, team: teamWord ?? previous.team ?? null, name: self ?? previous.name ?? null,
        keyword: nameWord ?? previous.keyword ?? null }
    }
  }
  if (words.length > 2 || words.some(word => word.length < 2)) return null
  const keyword = words.length ? words.join(' ') : null

  const status = statusSlot(normalized)
  // 기간을 지정한 지연 조회는 별도의 시작일 조건이 없으면 마감일로 제한한다.
  const dateField = (conditions.upTo && status !== 'done') || (dueWords.test(normalized.replace(dateRangePattern, ' ')) && !(status === 'overdue' && !period)) ? 'due'
    : /시작/u.test(stripWorkStatePhrases(normalized)) ? 'start'
    : status === 'overdue' && period ? 'due' : undefined
  const urgent = urgentWords.test(normalized)

  const followup = previous && !team && !person && !self && !keyword && !/전체/u.test(normalized)
    && /^(?:그\s*중(?:에|에서)?|오늘|내일|어제|(?:이번|다음|지난)\s*(?:주|달|월)|\d{1,2}\s*월|[월화수목금토일]요일|(?:미\s*)?완료|진행\s*중|대기|마감|시작|지연|(?:제일|가장)?\s*급한)/u.test(normalized.trim())
  // "이번주", "오늘"처럼 기간만 말해도 그 기간의 업무로 본다.
  const periodOnly = period && !words.length && normalized.replace(/[\s?!.]/gu, '').length <= 8
  if (!listWords.test(normalized) && !workItemNoun.test(normalized) && !(followup && (period || status)) && !periodOnly
    && !(team && period && /예정|계획|잡혀/u.test(normalized))) return null
  if (!team && !person && !self && !keyword && !exclude && !period && !status && !followup) return null
  if (followup && !(period || status || dateField || urgent || exclude)) return null

  const base = followup ? previous : defaultScope
  return {
    name: self ?? person ?? base.name,
    team: team ?? base.team,
    keyword: keyword ?? base.keyword ?? null,
    exclude: exclude ?? base.exclude ?? null,
    period: period ?? base.period,
    status: status ?? (followup ? base.status : team === companyWorkScope || (team && period && !person && !self && !keyword)
      ? 'all' : urgent ? defaultScope.status : defaultStatus),
    dateField: dateField ?? base.dateField,
    ...((conditions.personal ?? base.personal) && { personal: conditions.personal ?? base.personal }),
  }
}

export function workPeriod(period, today) {
  if (!period) return null
  if (period.includes('~')) return parseWorkRange(period)
  if (isoDate.test(period)) return [period, period]
  if (isoMonth.test(period)) return calendarMonth(new URLSearchParams({ month: period }))
  if (period.endsWith('Month')) {
    const month = new Date(today + 'T00:00:00Z')
    month.setUTCDate(1)
    month.setUTCMonth(month.getUTCMonth() + (period === 'nextMonth' ? 1 : period === 'lastMonth' ? -1 : 0))
    return calendarMonth(new URLSearchParams({ month: month.toISOString().slice(0, 7) }))
  }
  if (period.endsWith('Week')) {
    const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
    const start = shiftDay(today, -weekday + (period === 'nextWeek' ? 7 : period === 'lastWeek' ? -7 : 0))
    return [start, shiftDay(start, 6)]
  }
  const day = shiftDay(today, period === 'tomorrow' ? 1 : period === 'yesterday' ? -1 : 0)
  return [day, day]
}

export const periodLabel = period => isoDate.test(period ?? '') ? `${+period.slice(5, 7)}월 ${+period.slice(8, 10)}일`
  : isoMonth.test(period ?? '') ? `${+period.slice(5, 7)}월` : parseWorkRange(period) ? '지정 기간' : periods[period]?.[0]
