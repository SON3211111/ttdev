import { shiftDay } from '../lib/validation.mjs'

// P1-1 슬롯 파서의 공통 어휘. 질문의 단어를 "조건 슬롯", "표현 슬롯(건수·정렬·비교·각각)",
// "서술어·부사(의미 없는 말)", "남은 명사(검색어 후보)"로 나눈다.
// 단어 목록을 늘리는 대신 형태(어미)와 닫힌 품사(부사·접속어)로 판별해 새 표현에도 일반화한다.

// 상태 슬롯. 앞에 있을수록 우선한다. 부정("완료된 거 말고")된 상태는 건너뛴다.
const independenceAdverb = /(?:상관|관계)\s*없이/u
const anyWorkState = new RegExp(String.raw`(?:(?:(?:진행|완료|대기)\s*)?상태|(?:진행|완료|대기)\s*여부)(?:에|와|가|는)?\s*(?:무관(?:하게)?|${independenceAdverb.source})`, 'gu')
const standaloneIndependence = new RegExp(String.raw`(?:^|\s)${independenceAdverb.source}(?=\s|$)`, 'gu')
const stateWord = String.raw`(?:완료|진행\s*중|대기)`
const stateJoin = String.raw`(?:[,·]\s*|\s*(?:도|과|와|및|또는|이나|나|이랑|랑)\s*)`
const stateList = String.raw`${stateWord}(?:${stateJoin}${stateWord})*`
const stateSuffix = String.raw`(?:\s*상태(?:인)?)?(?:\s*(?:업무|작업|일|건|것)(?:을|를|은|는|이|가)?)?`
const excludedStates = String.raw`(?<excluded>${stateList})(?:도)?${stateSuffix}\s*(?:제외(?:하고|한)?|빼고|말고|아닌)(?:\s*(?:나머지|그\s*외)(?:를|만)?(?=\s|$))?`
const includedStates = String.raw`(?<included>${stateWord}(?:${stateJoin}${stateWord})+)(?=\s*(?:상태|업무|작업|일|건|것|[?!.,]|$))`
const stateSets = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${excludedStates}|${includedStates})`, 'gu')
const stateKeys = { 완료: 'done', 진행중: 'progress', 대기: 'waiting' }

export function workStatusSet(text) {
  const include = [], exclude = []
  for (const { groups } of text.matchAll(stateSets)) {
    const target = groups.excluded ? exclude : include
    const phrase = groups.excluded ?? groups.included
    for (const [word] of phrase.matchAll(new RegExp(stateWord, 'gu'))) target.push(stateKeys[word.replace(/\s/gu, '')])
  }
  if (!include.length && exclude.length === 1 && exclude[0] === 'done') return 'open'
  if (include.length || exclude.length) return { ...(include.length && { include }), ...(exclude.length && { exclude }) }
}

export const stripWorkStatusSets = text => text.replace(stateSets, ' ')
const notStarted = /(?:시작|착수)\s*(?:하지\s*(?:않은|않는|못한)|도?\s*(?:안|못)\s*한)|손(?:도|을)?\s*(?:못\s*댄|대지\s*않은)/gu
export const unfinishedWorkState = /(?:(?:완료|처리|마무리)\s*(?:하지|되지)|(?:끝나|끝내|마치)지)\s*(?:않은|않는|못한)|(?:완료|처리|마무리)(?:를|도|가|는)?\s*(?:못|안)\s*(?:한|된|됐)/gu
const completed = String.raw`(?:완료(?:된|한)?|끝낸|끝난|마친|처리한|마무리한)`
const pending = String.raw`(?:미\s*완료(?:된)?|(?:아직\s*)?(?:(?:안|못)\s*(?:끝난|끝낸|마친)|남은|끝내야\s*할)|${unfinishedWorkState.source})`
const stateConjunction = String.raw`\s*(?:업무|작업|일|건|것)(?:들)?\s*(?:뿐만\s*아니라|하고|이랑|랑|과|와|및|,\s*(?:그리고\s*)?)\s*`
const combinedWorkStates = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${completed}${stateConjunction}${pending}|${pending}${stateConjunction}${completed})(?:\s*(?:업무|작업|일|건|것)(?:들)?(?:도|까지|을|를)?)`, 'gu')
export const stripWorkStatePhrases = text => text.replace(combinedWorkStates, ' ').replace(anyWorkState, ' ').replace(standaloneIndependence, ' ').replace(notStarted, ' ').replace(unfinishedWorkState, ' ')
// 기한 부정(“마감이 지나지 않은”, “기한 남은”, “기한 내”, “기한 초과 아닌”): 기한 초과의 반대 조건(마감일 ≥ 오늘, 미완료).
const deadlineWord = String.raw`(?:기한|마감일?|납기|만기)`
export const deadlineNotPassed = new RegExp(String.raw`${deadlineWord}\s*(?:이|가|을|은|는|도)?\s*(?:아직\s*)?(?:(?:안|못)\s*(?:지난|지나간|넘은|넘긴|넘어간|된|됐|온)|지나지\s*(?:않|안)|넘지\s*(?:않|안)|도래하지\s*(?:않|안)|남[은아았]|여유)|${deadlineWord}\s*(?:내|전|안|이내)(?:에|의|인)?(?=\s|$|[?!.,])|(?:기한\s*초과|지연|연체)\s*(?:가|이|는|은)?\s*(?:아닌|안\s*된|되지\s*않은|말고|빼고|제외)|(?:안|덜)\s*밀린|밀리지\s*않은`, 'u')
// 질문에 진행 중·대기를 직접 말했는가(모델 추정이 아닌 문장 근거). 기한 조건과 함께 쓰일 때 상태를 좁힐지 판단한다.
export function explicitOpenState(text) {
  const value = String(text ?? '')
  // 진행 중의 근거는 ‘하고 있는 일’을 뜻하는 동사(진행·처리·작업·손대다)다. ‘맡고 있는’(배정)은 상태 근거가 아니다.
  if (/(?:진행|처리|작업)\s*(?:중|하는|되는|하고\s*있|되고\s*있)|손\s*(?:대고|댄)\s*있|하고\s*있는\s*(?:중|것|거|일|업무)(?!.*맡)/u.test(value)) return 'progress'
  if (new RegExp(notStarted.source, 'u').test(value) || /대기|시작\s*전|착수\s*전/u.test(value)) return 'waiting'
  return null
}
export const impliedOverdue = /(?:끝냈|마쳤|완료했|처리했|마무리했)어야\s*(?:했|하)(?:는|았|었)?는데[^.!?]{0,30}(?:아직(?:도)?|여전히)\s*(?:남아|미완료|(?:안|못)\s*끝)/u

const statusPatterns = [
  ['all', new RegExp(`완료\\s*포함|모든\\s*상태|${anyWorkState.source}`, 'u')],
  ['overdue', /기한\s*초과|지연|밀린|밀려\S*|늦어진|(?:기한|마감|마감일|납기)\s*(?:이|을|가)?\s*(?:지난|지나간|넘[긴은어]|넘어간|넘겨진)|넘긴|넘겨진/u],
  ['waiting', new RegExp(notStarted.source, 'u')],
  ['open', new RegExp(unfinishedWorkState.source, 'u')],
  ['open', /미\s*완료|안\s*끝난|못\s*끝낸|안\s*끝낸|아직\s*(?:안|못)|끝나야|끝내야|(?:처리|완료|마무리)해야/u],
  ['done', /완료|끝낸|끝난|마친|마무리(?:된|한)|처리된|처리한|실적|성과/u],
  ['progress', /(?:진행|처리|작업)\s*중|진행하는|진행되는|진행하고\s*있는/u],
  ['waiting', /대기|시작\s*전|착수\s*전/u],
  ['open', /(?:완료|끝난|끝낸|마친|처리된)\S*\s*(?:거|것|건|업무)?(?:들)?(?:은|는)?\s*(?:말고|빼고|제외|아닌)/u],
  ['open', /남은|해야\s*(?:할|될)\s*(?:일|업무|작업|건)|(?:^|\s)할\s*일/u],
  ['all', /(?:^|\s)(?:전체|모든)\s*(?:업무|작업|일정)/u],
]
// 상태 표현 바로 뒤에 오는 부정: "완료된 거 말고", "끝난 건 빼고", "대기 아닌".
const negated = /^[가-힣]*?\s*(?:거|것|건|업무)?(?:들)?(?:은|는|이|가)?\s*(?:말고|빼고|제외|아닌)/u

export function statusSlot(text) {
  if (new RegExp(combinedWorkStates.source, 'u').test(text)) return 'all'
  const set = workStatusSet(text)
  if (set) return set
  for (const [status, pattern] of statusPatterns) {
    for (const match of text.matchAll(new RegExp(pattern.source, 'gu'))) {
      if (!negated.test(text.slice(match.index + match[0].length))) return status
    }
  }
  return undefined
}

// 상태 표현이 부정된 경우("완료된 거 말고")는 제외 검색어가 아니라 상태 조건이다.
export const negatedStatus = word => statusPatterns.some(([, pattern]) => pattern.test(word))

export const dueWords = /마감|기한|까지|납기|끝나야|끝내야|끝낼|마무리해야|끝나는|끝날|마치는|마칠/u
// 아직 일어나지 않은 종료("끝나는·끝날·마치는")는 완료 상태가 아니라 마감 시점이다. 과거형("끝난·마친")은 완료다.
export const deadlineVerb = /(?:끝나|마치)는|끝날|마칠/u

// 기간 사전에 없는 상대 날짜. 하루 단위로 YYYY-MM-DD를 돌려준다.
const relativeDays = [[/내일\s*모레|모레/u, 2], [/글피/u, 3], [/그저께|그제/u, -2]]
export function relativeDate(text, today) {
  for (const [pattern, offset] of relativeDays) {
    const match = text.match(pattern)
    if (match) return [shiftDay(today, offset), match[0]]
  }
  const days = text.match(/(?<n>\d{1,2})\s*일\s*(?<dir>후|뒤|전)/u)
  if (days) return [shiftDay(today, (days.groups.dir === '전' ? -1 : 1) * Number(days.groups.n)), days[0]]
  return null
}

// 표현 슬롯: 조회 결과를 어떻게 보여줄지(건수, 정렬, 비교, 각각)를 나타내고 검색어가 되지 않는다.
const countPhrase = /몇\s*(?:건|개|명|번)\S*|건수\S*|개수\S*|얼마나\s*(?:많|있|되)\S*|(?:^|\s)총(?=\s|$)|(?<=^|\s)건(?:이나|이야|이에요|이요|인지|이|들)(?=\s|$)/gu
const sortPhrase = /(?:많은|적은|빠른|늦은|높은|낮은)\s*순(?:으로|서로|서대로)?|순서\s*대로|순으로|차례로|줄\s*(?:세워|세우)\S*|순위\S*|랭킹\S*/gu
const comparePhrase = /대비|비교\S*|차이\S*|(?:보다|에\s*비해)\s*(?:늘|줄|많|적)\S*|(?:늘었|줄었)\S*/gu
const eachPhrase = /각각|따로따로|따로|별개로/gu
const togetherPhrase = /같이|함께|한꺼번에|한\s*번에|모두\s*합쳐/gu

export function expressionSlots(text) {
  return {
    count: new RegExp(countPhrase.source, 'u').test(text),
    sort: new RegExp(sortPhrase.source, 'u').test(text),
    compare: new RegExp(comparePhrase.source, 'u').test(text),
    each: new RegExp(eachPhrase.source, 'u').test(text),
    together: new RegExp(togetherPhrase.source, 'u').test(text),
  }
}
export const stripExpressions = text => text.replace(countPhrase, ' ').replace(sortPhrase, ' ').replace(comparePhrase, ' ')
  .replace(eachPhrase, ' ').replace(togetherPhrase, ' ')

// 닫힌 품사(부사·접속어·지시어)와 업무를 가리키는 일반 명사. 검색어가 아니다.
const closedWords = /^(?:새로|새롭게|쭉|꼭|좀|다|다들|모두|전부|모조리|싹|빠짐없이|빨리|얼른|당장|먼저|일단|우선|그냥|혹시|아직|이미|지금|현재|요즘|최근|요새|대충|대략|정확히|한번|또|또는|혹은|및|그리고|그럼|그러면|말고|빼고|위주로|중심으로|자세히|간단히|대략적으로|전체적으로|전반적으로|대체|도대체|과연|진짜|정말|제대로|남은|있는|없는|해야|할|될|일|일들|거|것|것들|건들|업무들|애들|사항|사항들|목록|리스트|내역|현황|상황|정리|요약|브리핑|확인|체크|챙길|처리|진척|진행상황|진행\s*상황)$/u
// 서술어(동사·형용사 활용형) 어미. 명사로 끝나는 업체·업무 제목과 겹치지 않는 어미만 쓴다.
const predicateEnding = /(?:[아어여내나와워겨려러봐줘돼]야|해야|하는|하고|되는|있는|없는|하면|해서|해줘|해봐|해요|했어|했나|했지|했|됐어|됐|되나|될|된|돼|줘|봐|세요|나요|는지|은지|있음|있어|있지|있니|있나|있냐|있을까|없어|없음|없나|건지|거야|줄래|냐|겠어|겠지|던|는데|었는데|였는데|ㄴ데|지마|잖아|거든|을까|ㄹ까|할까|인데|일까)$/u
const nounEndingHan = /(?:기한|제한|권한|한도|역할|분할|할인|할당)$/u

export function predicateWord(word) {
  if (word.length < 2 || nounEndingHan.test(word)) return false
  return predicateEnding.test(word)
}

export const meaninglessWord = word => closedWords.test(word) || predicateWord(word)

// 복수 의도·복수 대상 분해. "A랑 B 각각", "오늘 마감이랑 밀린 업무 같이", "인원이랑 업무".
// 명사 뒤 접속 조사와 접속어만 나누고, 공통 조건(팀·기간·서술어)은 호출하는 쪽에서 각 부분에 나눠준다.
const conjunction = /(?<=[\p{L}\p{N})])(?:이랑|랑|하고|과|와)\s+|\s+(?:그리고|및|또|and)\s+|\s*[,，、/]\s*/gu
const conjunctionHost = /(?:팀|부서|인원|업무|일정|마감|회의|결재|보고서|건수|완료|지연|밀린|[A-Z0-9]|[가-힣]{2,})$/u
// "결과", "효과"처럼 '과·와'로 끝나는 명사를 잘못 나누지 않는다.
const nounEndingWaGwa = /(?:결과|효과|성과|교과|부과|통과|과|사과|자과|분과|학과|이와|저와|나와)$/u
const continuesRelation = new RegExp(`^(?:${independenceAdverb.source}|관련)`, 'u')

export function splitCompound(question) {
  const parts = []
  const stateRanges = [...question.matchAll(stateSets)]
  let last = 0
  for (const match of question.matchAll(conjunction)) {
    if (match[0] === '/' && /\d$/u.test(question.slice(0, match.index)) && /^\d/u.test(question.slice(match.index + 1))) continue
    if (stateRanges.some(state => match.index >= state.index && match.index < state.index + state[0].length)) continue
    const head = question.slice(last, match.index)
    const word = head.split(/\s+/u).at(-1) ?? ''
    const joined = word + match[0].trim()
    if (/^[과와]$/u.test(match[0].trim()) && (nounEndingWaGwa.test(joined)
      || continuesRelation.test(question.slice(match.index + match[0].length)))) continue
    if (/^하고$/u.test(match[0].trim()) && /(?:뭐|무엇|일|업무|진행)$/u.test(word)) continue
    if (!conjunctionHost.test(word) && !/[,，、/]|그리고|및/u.test(match[0])) continue
    parts.push(head.trim())
    last = match.index + match[0].length
  }
  if (!parts.length) return null
  parts.push(question.slice(last).trim())
  return parts.filter(Boolean).length > 1 ? parts.filter(Boolean) : null
}

// 의도 분류. 질문 전체의 단서를 점수로 매겨 높은 순으로 돌려준다. 동점은 기존 우선순위(order)를 따른다.
const order = ['history', 'assignee', 'org', 'approval', 'aggregate', 'meeting', 'work']
export const approvalTodo = /(?:승인|결재|검토)\s*(?:해야|할|대기|요청|올라온|기다리는)|(?:확인|처리|검토)\s*해야\s*할\s*결재/u
export const historyAsk =/(?:변경|수정)\s*(?:이력|기록|내역|히스토리)|이력/u
const groupByAsk = /(?:팀|부서|담당자|팀원|사람|인원)\s*별/u
const rankTarget = /팀|부서|담당자|사람|누구|누가/u

export function classifyIntent(question, signals) {
  const expression = expressionSlots(question)
  const scores = {
    history: signals.history || historyAsk.test(question) ? 3.5 : 0,
    assignee: signals.assignee ? 2 : 0,
    org: signals.org ? 2 : 0,
    approval: signals.approval || approvalTodo.test(question) ? 3 : 0,
    aggregate: (signals.aggregate ? 3 : 0) || (groupByAsk.test(question) ? 3 : 0)
      || (expression.sort && rankTarget.test(question) ? 3 : 0),
    meeting: signals.meeting ? 2.5 : 0,
    work: signals.work ? 1.5 + (expression.count ? 0.5 : 0) : 0,
  }
  // 회의 질문의 "가장 많이 나온 안건" 같은 표현은 업무 집계가 아니다(기존 계약 유지).
  if (/회의/u.test(question)) scores.aggregate = 0
  return order.filter(name => scores[name] > 0)
    .sort((a, b) => scores[b] - scores[a] || order.indexOf(a) - order.indexOf(b))
    .map(name => ({ name, score: scores[name] }))
}
