// 학습된 NLU 결과 → 의미 프레임 → 판정(execute / confirm / clarify / unsupported).
// 모델 출력은 후보일 뿐이다. 개체 ID·권한·SQL은 기존 실행기(prepareWork, workFilter)가 정한다.
// DB 접근 없음(순수 함수). LLM 보조는 assistant-llm-roles.mjs에서 서버 검증 후 반영한다.
import { companyWorkScope, defaultScope, extractConditions, periodLabel, workPeriod } from './assistant-work-query.mjs'
import { statusSlot, unfinishedWorkState } from './assistant-slots.mjs'
// 해석 쪽 모듈이다. 검증 쪽(assistant-agent·polarity·requirements·exclusions)의 언어 해석 함수를 import하지 않는다.
// 공유하는 것은 업무 정의(assistant-work-definitions.mjs)뿐이다. 경계는 그 모듈 머리말과 docs/HANDOFF.md P0-SPEC-SPLIT-01.
import { STATUS_SETS } from './assistant-work-definitions.mjs'

export const nluEngine = () => ['legacy', 'shadow', 'trained'].includes(process.env.NLU_ENGINE) ? process.env.NLU_ENGINE : 'legacy'

// 확신 임계값(검증셋 보정 확률 기준). 환경변수로 조정 가능하나 기본값은 측정 후 문서화한다.
export const thresholds = {
  domain: Number(process.env.NLU_T_DOMAIN ?? 0.5),
  intent: Number(process.env.NLU_T_INTENT ?? 0.45),
  status: Number(process.env.NLU_T_STATUS ?? 0.5),
  confirm: Number(process.env.NLU_T_CONFIRM ?? 0.75),
}

const statusSets = STATUS_SETS
const statusText = { all: '전체(완료 포함)', open: '미완료', done: '완료', progress: '진행 중', waiting: '대기', 'done+progress': '완료·진행 중', 'done+waiting': '완료·대기', overdue: '기한 초과' }
const scopeText = { self: '내 업무', my_team: '우리 팀', company: '회사 전체' }
const domainText = { work: '업무', meeting: '회의', report: '보고서', org: '조직·인원', approval: '결재', document: '기록 검색', briefing: '브리핑', chat: '대화' }
const intentText = { list: '목록', count: '건수', aggregate: '집계', compare: '비교', priority: '우선순위', assignee: '담당자', history: '변경 이력', summary: '현황 요약', search: '검색' }

// 정책 기본값(A-01 승인): 상태를 말하지 않으면 완료 포함 전체, 우선순위·급한 일은 미완료.
export const effectiveStatus = (status, intent, overdue) => overdue ? 'overdue' : status !== 'none' ? status : intent === 'priority' ? 'open' : 'all'
const toFilterStatus = s => s === 'done+progress' || s === 'done+waiting' ? { include: statusSets[s] } : s

// 사용자가 해석 칩에서 고른 값(서버가 허용 목록으로 검증)
const overrideValues = {
  domain: Object.keys(domainText), intent: Object.keys(intentText), status: Object.keys(statusSets).concat('none'),
  scope: ['none', 'self', 'my_team', 'company'], overdue: [0, 1], date_field: ['none', 'due', 'start'], keyword: null,
}
export function validateOverride(value) {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const out = {}
  for (const [field, v] of Object.entries(value)) {
    if (!Object.hasOwn(overrideValues, field)) continue
    if (field === 'keyword') { if (v === null || (typeof v === 'string' && v.trim().length >= 1 && v.length <= 40 && !/[\u0000-\u001f]/u.test(v))) out.keyword = v?.trim() ?? null; continue }
    if (overrideValues[field].includes(v)) out[field] = v
  }
  return Object.keys(out).length ? out : null
}

// 텍스트에서 확인된 업체명(DB 사전)과 CRF span으로 검색 대상을 고른다. 남은 문자열은 검색어로 쓰지 않는다.
export const relatedTarget = question => contentWord(question.match(/(?:^|\s)([\p{L}\p{N}]{2,})(?:(?:과|와)\s+관련|\s+(?:쪽|업체(?:의)?)(?=\s|[?!.]|$))/u)?.[1] ?? '')
// "한화 건만", "현대 관련": 대상을 가리키는 명사 뒤의 '건·쪽·관련'. 등록 업체명과 대조할 후보로만 쓴다.
const targetCandidate = question => question.match(/(?:^|\s)([\p{L}\p{N}]{2,})(?:과|와)?\s+(?:관련|쪽|건)(?:만|은|는|도|이|으로|에|의)?(?=\s|[?!.]|$)/u)?.[1] ?? null

export function searchTarget(question, nlu, knownCompanies = [], excluded = null) {
  const lower = question.toLowerCase().replace(/\s+/gu, '')
  const squash = s => s.toLowerCase().replace(/\s+/gu, '')
  // "삼성전자 빼고"의 업체는 제외 조건이므로 검색 대상이 아니다.
  // excluded: 제외 낱말 하나 또는 목록(제외 대상 목록화 이후).
  const excludedList = (Array.isArray(excluded) ? excluded : [excluded]).filter(Boolean)
  const notExcluded = name => !excludedList.some(ex => squash(ex).includes(squash(name)) || squash(name).includes(squash(ex)))
  const folded = question.toLowerCase()
  const gazetteer = knownCompanies.filter(name => name && name.length >= 2 && notExcluded(name) &&
    (/^[a-z0-9]+$/iu.test(name) ? new RegExp(`(?<![a-z0-9])${squash(name)}(?![a-z0-9])`, 'u').test(folded) : lower.includes(squash(name))))
    .sort((a, b) => b.length - a.length)
  const clean = text => text ? stripParticles(text.replace(/\s*(?:관련|쪽|건)$/u, '')) || null : null
  const crfCompany = clean(nlu.spans.find(s => s.label === 'company' && notExcluded(s.text))?.text)
  // 등록 업체명의 앞부분만 말한 경우("한화 건만" → 한화에어로스페이스): 대상 후보가 등록 업체명의 접두어이면 그 업체(여럿이면 모두)로 본다.
  const prefixed = gazetteer.length ? [] : [...new Set([crfCompany, clean(nlu.spans.find(s => s.label === 'keyword')?.text), targetCandidate(question)].filter(Boolean))]
    .map(word => squash(stripParticles(word) || word)).filter(word => word.length >= 2)
    .flatMap(word => knownCompanies.filter(name => name && notExcluded(name) && squash(name).startsWith(word)))
  const resolved = gazetteer.length ? gazetteer : [...new Set(prefixed)]
  const company = resolved.length === 1 ? resolved[0] : gazetteer[0] ?? (resolved.length ? null : crfCompany) ?? null
  // 등록 업체명이 그대로 나오면 주제어(CRF keyword)는 기존대로 함께 쓴다("기아 납품 일정"). 접두어로 찾은 업체는 그 후보어가 곧 업체이므로 주제어로 다시 쓰지 않는다.
  const keyword = prefixed.length ? null : clean(nlu.spans.find(s => s.label === 'keyword')?.text) ?? (company ? null : relatedTarget(question))
  const names = gazetteer.map(RegExp.escape).join('|')
  // 여러 등록 업체를 접속어·쉼표·띄어쓰기로 나란히 말하면 업체 목록 조건이다("삼성전자랑 KT", "삼성전자 현대차 둘 다").
  const coordinated = gazetteer.length > 1 && question.match(new RegExp(`(?<![a-z0-9])(?:${names})(?:(?:\\s*(?:이랑|랑|과|와|및|또는|,)\\s*|\\s+)(?:${names}))+(?![a-z0-9])`, 'iu'))?.[0]
  const companies = coordinated ? gazetteer.filter(name => new RegExp(`(?<![a-z0-9])${RegExp.escape(name)}(?![a-z0-9])`, 'iu').test(coordinated))
    : resolved.length > 1 && !gazetteer.length ? resolved : []
  return { company, keyword, companies, source: resolved.length ? 'dictionary' : company || keyword ? 'crf' : null }
}

// 이해하지 못한 내용어: 결정론 추출·CRF·상태/의도 표현으로 설명되지 않는 단어. 검색어로 쓰지 않고 불확실 신호로만 쓴다.
const knownCue = /챙기|챙겨|잡혀|일정|요즘|어떻게|됐|돼|되|없|세워|순서|순으로|퍼센트|비율|완료율|진척|같이|각각|둘|추려|골라|끝났|나머지|오늘|내일|어제|모레|이번|다음|지난|주|달|월|업무|일|작업|과제|태스크|건|목록|리스트|보여|알려|몇|개수|건수|완료|끝|마친|마무리|진행|대기|시작|착수|남은|미완료|빼|말고|제외|포함|전체|전부|모든|상태|마감|기한|지연|밀린|넘긴|급한|우선|먼저|담당|누가|누구|맡|팀별|부서별|별로|현황|요약|정리|어때|비교|대비|보다|늘|줄|많|이력|변경|수정|좀|혹시|지금|요즘|현재|그|음|저기|근데|아|쪽|관련|업체|고객사|거래처|프로젝트|뭐|있|해줘|줘|주세요|해|확인|조회|우리|저희|내|제|나|회사|전사|부서|정도|총|수량|나열|띄워|뽑아|찾아|해야|할|하는|하고|중|인|된|안|아직|이미|다|싹|의|이|가|은|는|을|를|에|에서|로|으로|만|도|거|것|게|데|요/u
// 한국어 내용어 판별: 끝의 조사·서술격 조사·어미를 떼고, 남은 말이 용언(서술어)·의문사·보조 표현이면 내용어가 아니다.
// "얼마야", "보고", "싶지", "말하는", "끝냈어", "가운데", "없네" → 내용어 아님 / "오픈AI야" → "오픈AI", "현장 지원과" → "현장 지원".
const particleTail = /(?:이라고|라고|이에요|예요|입니다|이야|이요|이랑|에서는|에서|으로|부터|까지|이나|처럼|하고|라는|이란|란|야|요|은|는|이|가|을|를|과|와|랑|의|에|로|도|만|나)$/u
export const stripParticles = word => { let w = word.trim(); for (let i = 0; i < 2 && w.length > 1; i++) { const n = w.replace(particleTail, ''); if (n === w || n.length < 1) break; w = n } return w }
const nonContent = /^(?:얼마|몇|뭐|무엇|무슨|어디|언제|누구|어떻게|어떤|왜|뜻|말|거|것|건|게|좀|정말|진짜|너무|그냥|가운데|중|사이|정도|전부|다|모두|각각|혹시|제발|오늘|요즘|지금|정신|아니|아냐|그거|이거|저거|조건|기준|필터)$/u
// 용언 = 어간 + 어미(어미가 실제로 붙은 경우만). "정보", "견적서" 같은 명사는 걸리지 않는다.
const verbal = /(?:하|되|있|없|싶|보|주|알|찾|말하|끝내|끝냈|끝났|끝나|넘|넘긴|남|남았|많|바쁘|힘들|도와|해|했|할|한|된|될|돼|됐|겠)(?:어|어요|아|지|지만|고|게|면|네|니|냐|나|죠|는|은|다|요|던|를|어서|으면|는데|은데|래|줄래|줘|주세요|ㄹ래|는지|을까|ㄹ까|아줘|어줘|아봐|어봐|아주세요|어주세요)$|^(?:하는|되는|있는|없는|싶은|한|된|할|될)$|^(?:못|안)(?:한|된|하는|되는|할|될|했|됐|하고|하지)$|^않(?:은|는|았|고|아|지|을)$/u
export function contentWord(word) {
  const raw = word.replace(/[?!.,]/gu, '').trim()
  if (raw.length < 2) return null
  const w = stripParticles(raw)
  if (w.length < 2 || nonContent.test(w) || nonContent.test(raw)) return null
  if (verbal.test(raw) || verbal.test(w)) return null
  return w
}

export function unexplainedWords(question, nlu, conditions, target) {
  const covered = [target.company, target.keyword, conditions.team, conditions.person].filter(Boolean).map(s => s.replace(/\s+/gu, ''))
  return (conditions.words ?? []).map(contentWord).filter(Boolean).filter(word => {
    const w = word.replace(/\s+/gu, '')
    if (w.length < 2 || covered.some(c => c.includes(w) || w.includes(c))) return false
    // 팀을 이미 확인했으면 부서형 단어("영업팀", "지사")는 그 팀 표기의 일부로 본다.
    if (conditions.team && /(?:팀|부서|실|연구소|센터|지사|본부)$/u.test(w)) return false
    return !knownCue.test(w)
  })
}

// 업무 명사를 직접 수식하는 말만 제목 후보가 된다. 실행기는 열람 가능한 제목과 대조한다.
export function workTitleModifier(question, words, subjectWords = []) {
  for (const noun of question.matchAll(/\s+(?:업무|작업|일)(?:들)?(?:에서|에는|만|을|를|이|가|은|는|도)?(?=\s|[?!.,]|$)/gu)) {
    const adjacent = question.slice(0, noun.index).trim().split(/\s+/u).slice(-2)
    const candidates = /(?:이|가)$/u.test(noun[0]) ? [...words, ...subjectWords] : words
    const isCandidate = word => candidates.includes(word) || candidates.includes(contentWord(word))
    if (isCandidate(adjacent.at(-1))) return adjacent.filter(isCandidate).join(' ')
  }
  return null
}

export function resolveWorkScope(predicted, question, override) {
  if (override) return override
  // 모델이 '내 업무'로 읽은 요청은 '회사에서 배정해 준'처럼 회사가 출처로 나와도 회사 전체 범위가 아니다.
  if (predicted === 'self') return predicted
  // '모든 팀원', '전체 팀원'은 팀 구성원(소속 팀 범위)이지 회사 전체가 아니다.
  // 바로 뒤에 제외 표현이 붙은 범위 말("회사 공개 업무는 제외하고")은 조회 범위 요청이 아니다.
  if (companyScopeWord.test(String(question ?? ''))) return 'company'
  return predicted === 'company' ? 'none' : predicted
}
// 후속 질문의 범위 변경("전사로", "회사 전체로 바꿔"): 바로 뒤에 제외 표현이 붙지 않은 명시적 회사 전체 범위만 본다(해석 쪽 자체 판독).
export const companyScopeChange = question => /(?:전사|회사\s*전체|(?:전체|모든)\s*(?:팀|부서)(?!\s*원))(?![^,.?!]{0,16}?(?:제외|빼|말고|아닌|아니고|외에|이외))/u.test(String(question ?? ''))
const companyScopeWord =/(?:회사|전사|전\s*직원|(?:모든|전체)\s*(?:팀|부서)(?!\s*원))(?![^,.?!]{0,16}?(?:제외|빼|말고|아닌|아니고|외에|이외))/u

// 업무 프레임 → 기존 실행기 filters(defaultScope 모양)
export function workFiltersFromFrame(frame, conditions, viewerName) {
  const f = { ...defaultScope }
  if (frame.scope === 'self') f.name = viewerName
  if (conditions.person) f.name = conditions.person
  if (conditions.team) f.team = conditions.team
  else if (frame.scope === 'my_team') f.team = '우리팀'
  else if (frame.scope === 'company') f.team = companyWorkScope
  if (frame.target) f.keyword = frame.target
  // 등록 업체는 업체 필드 조건이다(검색어와 분리). 제외도 업체와 일반 낱말을 나눠 둔다.
  if (frame.companies?.length) f.companies = frame.companies
  if (conditions.excludeCompanies?.length) f.excludeCompanies = conditions.excludeCompanies
  if (conditions.exclude) f.exclude = conditions.exclude
  if (conditions.excludeWords?.length) f.excludeWords = conditions.excludeWords
  // 개인 기록(본인이 직접 적은 업무): 결정론 표현 또는 모델 판정(frame.personal=1, 확신이 낮으면 서버가 0으로 둔다).
  if (conditions.personal || frame.personal === 1) f.personal = 'only'
  if (conditions.period) f.period = conditions.period
  // 기한 초과는 상태와 독립 조건: "마감 지난 대기" = 대기 + 기한 초과. 상태를 말하지 않으면 미완료 전체 + 기한 초과.
  const notOverdue = conditions.notOverdue && frame.status !== 'done'
  f.overdue = Boolean(frame.overdue) && !notOverdue
  // 기한 부정(“마감이 지나지 않은”): 미완료 중 마감일이 오늘 이후(오늘 포함)인 업무.
  if (notOverdue) { f.notOverdue = true; if (['none', 'all'].includes(frame.status)) frame = { ...frame, status: 'open' } }
  if ((f.overdue || notOverdue) && conditions.openState === null && ['progress', 'waiting'].includes(frame.status)) frame = { ...frame, status: 'open' }
  f.status = toFilterStatus(frame.overdue ? (frame.status === 'none' || frame.status === 'done' || frame.status === 'all' ? 'open' : frame.status) : effectiveStatus(frame.status, frame.intent, 0))
  f.dateField = frame.date_field === 'due' ? 'due' : frame.date_field === 'start' ? 'start' : 'overlap'
  // "X까지"는 기한 상한이다(완료 조회는 완료일 기준을 유지).
  if (conditions.upTo && f.status !== 'done') f.dateField = 'due'
  return f
}

// 조건 제거 연산(REMOVE): "마감일 조건은 빼고", "기한 조건 없애줘", "업체 조건 풀어줘". 필드 이름 + 제거 동사의 조합만 본다.
const removableFields = [
  ['overdue', /(?:마감일?|기한|지연|초과)/u], ['period', /(?:날짜|기간|일자)/u], ['keyword', /(?:업체|고객사|거래처|검색어|키워드)/u],
  ['team', /(?:팀|부서)/u], ['status', /상태/u], ['name', /담당자?/u],
]
// 제거 대상은 '조건' 바로 앞에 붙은 조건 이름(접속어로 이은 이름 포함)이다. "그 담당자의 업체 조건"의 담당자는 '조건'에 붙지 않아 지우지 않는다.
const removalName = removableFields.map(([, re]) => re.source).join('|')
const removalTarget = new RegExp(String.raw`((?:${removalName})(?:\s*(?:와|과|랑|이랑|하고|및|,)\s*(?:${removalName}))*)\s*(?:조건|기준|필터|제한)\s*(?:은|는|을|를|이|가|도|만)?\s*(?:빼|없애|없이|제외|풀어|풀고|지워|해제|상관\s*없|무시)`, 'u')
export function removalOps(question) {
  const target = question.replace(/\s+/gu, ' ').match(removalTarget)?.[1]
  return target ? removableFields.filter(([, re]) => re.test(target)).map(([field]) => field) : []
}

// 직전 결과 전체 참조("방금 찾은 업무 원문 전부", "아까 조회한 거 다 보여줘", "그 업무들 전부"): 새 조건 없이 직전 조회 집합을 가리킨다.
// 문장 전체가 이 형태일 때만 참이다. 조건이 섞이면("방금 찾은 업무 중 KT만") 기존 후속 병합이 맡는다.
const priorMarker = String.raw`(?:방금|아까|앞에서|앞서|위에서|위에|이전에|직전에|좀\s*전에)\s*(?:내가\s*)?(?:찾은|찾아\s*준|조회한|조회된|본|나온|보여\s*준|알려\s*준|검색한|물어본)`
const resultNoun = String.raw`(?:업무|일|것|거|결과|목록|건)(?:들)?`
const wholeWord = String.raw`(?:전부|전체|다|모두|빠짐없이|싹\s*다)`
const openVerb = String.raw`(?:(?:다시\s*)?(?:보여|열어|알려|띄워|확인|나열|정리)\S*(?:\s*(?:줘|주세요|줄래|주실래요|줘요))?)`
const priorResult = new RegExp(String.raw`^(?:${priorMarker}\s*${resultNoun}|(?:그|해당)\s*(?:업무|결과|목록|건)들?(?=\s*(?:의\s*)?(?:원문|목록|내용|링크|상세)?\s*(?:을|를|은|는|도)?\s*${wholeWord})|그것들|그거들)(?:의)?\s*(?:원문|목록|내용|링크|상세(?:\s*내용)?)?(?:을|를|은|는|도)?\s*${wholeWord}?(?:\s*${openVerb})?[?!.\s]*$`, 'u')
export const previousResultReference = question => priorResult.test(stripCorrection(String(question ?? '').normalize('NFKC').trim()))

export function wholeAssigneeScope(question) {
  return /^(?:그|해당|방금\s*말한)\s*(?:담당자|사람|분)(?:의|가|이)?\s*(?:맡은\s*)?(?:미\s*완료|완료|진행\s*중|대기(?:\s*중)?)?\s*(?:업무|일)(?:를|을|은|는)?\s*(?:전체|전부|모두|빠짐없이|다|싹\s*다|몽땅)(?:를)?(?:\s+(?:알려|보여|조회|찾아|확인|정리)\S*(?:\s+(?:줘|주세요|줄래|주실래요))?)?[?!.\s]*$/u.test(stripCorrection(question))
}

// 이전 검증 조건(context) 위에 현재 발화가 명시한 조건만 바꾼다. 말하지 않은 조건은 유지한다.
export function mergeFollowup(previous, frame, conditions, viewerName, removals = []) {
  const f = { ...defaultScope, ...previous }
  // 이전 문맥의 상태값 'overdue'(구 형식)는 미완료 + 기한 초과로 바꿔 상태와 기한을 따로 다룬다.
  if (f.status === 'overdue') { f.status = 'open'; f.overdue = true }
  // REMOVE: 지정한 조건만 지운다(나머지는 KEEP).
  for (const field of removals) {
    if (field === 'overdue') { f.overdue = false; f.notOverdue = false; if (f.dateField === 'due') f.dateField = 'overlap' }
    else if (field === 'status') f.status = 'all'
    else {
      f[field] = null
      if (field === 'keyword') f.companies = null
    }
  }
  if (removals.length) {
    if (conditions.person && !removals.includes('name')) f.name = conditions.person
    if (conditions.statedStatus && !removals.includes('status')) f.status = conditions.statedStatus
    // 같은 턴에 새로 말한 조건(“업체 조건은 빼고 11월”)은 제거 뒤에 적용한다. 이전 값을 유지하지 않는다.
    if (conditions.period) f.period = conditions.period
    if (conditions.team && !removals.includes('team')) f.team = conditions.team
    return f
  }
  if (conditions.team) f.team = conditions.team
  else if (frame.scope === 'my_team') f.team = '우리팀'
  else if (frame.scope === 'company') { f.team = companyWorkScope; f.name = null }
  if (frame.scope === 'self') f.name = viewerName
  if (conditions.person) f.name = conditions.person
  if (conditions.period) f.period = conditions.period
  // 새 대상: 등록 업체는 업체 필드, 주제어는 검색어. 업체를 새로 말하면 이전 업체·검색어를 바꾼다.
  if (frame.companies?.length) { f.companies = frame.companies; f.keyword = frame.target ?? null }
  else if (frame.target) { f.keyword = frame.target; f.companies = null }
  if (conditions.excludeCompanies?.length) {
    f.excludeCompanies = [...new Set([...(f.excludeCompanies ?? []), ...conditions.excludeCompanies])]
    if (f.companies) f.companies = f.companies.filter(name => !conditions.excludeCompanies.includes(name))
  }
  if (conditions.excludeWords?.length) f.excludeWords = conditions.excludeWords
  // 제외(“포스코 건은 빼고”)는 이전 조건에 더한다. 상태를 말하지 않은 제외 후속은 이전 상태를 그대로 둔다.
  if (conditions.exclude) f.exclude = conditions.exclude
  const statusSpoken = !(conditions.exclude && !conditions.statedStatus)
  // ADD: 기한 초과는 기존 상태를 덮지 않고 더한다. SET: 상태는 이전 집합과 교집합(“그중 대기만”).
  // 기한 초과와 기한 미도래는 동시에 참일 수 없다. 새로 말한 쪽이 이전 조건을 대신한다.
  if (conditions.notOverdue && frame.status !== 'done') { f.notOverdue = true; f.overdue = false }
  else if (frame.overdue) { f.overdue = true; f.notOverdue = false }
  // 기한 조건과 함께 온 진행 중·대기가 문장에 없고 모델 추정뿐이면 이전 상태를 좁히지 않는다.
  const guessedState = (frame.overdue || conditions.notOverdue) && conditions.openState === null && ['progress', 'waiting'].includes(frame.status)
  if (!guessedState && statusSpoken && frame.status !== 'none' && !(frame.overdue && ['done', 'all'].includes(frame.status))) {
    // "완료한 건 빼줘": 이전 상태 집합에서 제외(모델은 결과 집합 open을 내므로 이전 집합과 교집합)
    const prev = typeof f.status === 'object' ? f.status.include : statusSets[f.status] ?? statusSets.all
    const next = statusSets[frame.status]
    const both = prev.filter(s => next.includes(s))
    // ADD("~도 포함")는 합집합, 그 밖의 상태 후속은 SET(교집합)이다.
    const set = conditions.inclusive ? [...new Set([...prev, ...next])] : both.length ? both : next
    const key = Object.entries(statusSets).find(([, v]) => v.length === set.length && v.every(s => set.includes(s)))?.[0]
    f.status = key ? toFilterStatus(key) : { include: set }
  }
  if (frame.date_field !== 'none') f.dateField = frame.date_field
  // "그 중 제일 급한 거": 우선순위는 미완료에서 고른다(정책 기본값).
  if (frame.intent === 'priority' && (f.status === 'all' || f.status == null)) f.status = 'open'
  return f
}

// 정정 표현("아니", "그게 아니라")은 조건 추출 전에 떼어 낸다. "아니 2팀"이 팀 이름이 되지 않게 한다.
export const stripCorrection = question => question.replace(/^(?:아니(?:요)?|아냐|아뇨|그게\s*아니라|그거\s*말고|말고)[\s,.!]*/u, '').replace(/\s*(?:말(?:한|하는)\s*거(?:야|예요)?|말이야|요)\s*[?!.]*$/u, '').trim()
// "아니 2팀": 직전 팀이 "기술영업 1팀"이면 같은 이름의 번호만 바꾼다.
export function renumberTeam(team, previousTeam) {
  if (!team || !previousTeam || !/^\d{1,2}\s*팀$/u.test(team.trim()) || !/\d{1,2}\s*팀$/u.test(previousTeam)) return team
  return previousTeam.replace(/\d{1,2}\s*팀$/u, team.replace(/\s+/gu, ''))
}

// 확인 질문의 답인지, 새 질문인지. 답은 대기 중인 항목을 실제로 채워야 한다(I-02: 무관한 짧은 말을 답으로 섞지 않음).
// 애매하면 'unsure'(LLM 판정 대상, 꺼져 있으면 새 질문으로 처리).
export function clarificationTurn(question, nlu, clarification, conditions) {
  if (!clarification) return 'none'
  if (clarification.field === 'team' && conditions.team &&
      stripParticles(stripCorrection(question)).replace(/\s/gu, '') === conditions.team.replace(/\s/gu, '')) return 'answer'
  const h = nlu.heads
  const compact = question.replace(/\s+/gu, '')
  const short = compact.length <= 10
  const standalone = h.dialogue.label === 'new' && h.domain.p >= 0.85 && h.intent.p >= 0.7 && !short
  if (standalone) return 'new'
  const fills = {
    team: Boolean(conditions.team || nlu.spans.some(s => s.label === 'team')) || (short && /(?:팀|부|실|소|센터|지사|본부)$/u.test(compact)),
    period: Boolean(conditions.period),
    status: h.status.label !== 'none' || h.overdue.label === 1,
    subject: short || nlu.spans.some(s => ['company', 'keyword'].includes(s.label)),
    intent: short && h.domain.label !== 'chat',
  }[clarification.field]
  if (fills) return 'answer'
  return short ? 'new' : 'unsure'
}

// 해석 칩. alternatives는 결과가 바뀌는 다른 해석 후보(모델 상위 후보).
export function interpretation(frame, nlu, filters, today, { unexplained = [], decision, notes = [], suggestions = [] } = {}) {
  const h = nlu.heads
  const items = [{ field: 'domain', label: '대상', value: frame.domain, text: domainText[frame.domain] ?? frame.domain, p: h.domain.p,
    alternatives: h.domain.alternatives.filter(a => a.p >= 0.08).map(a => ({ value: a.label, text: domainText[a.label] ?? a.label })) }]
  if (frame.domain === 'work') {
    items.push({ field: 'intent', label: '요청', value: frame.intent, text: intentText[frame.intent] ?? frame.intent, p: h.intent.p,
      alternatives: h.intent.alternatives.filter(a => a.p >= 0.08 && intentText[a.label]).map(a => ({ value: a.label, text: intentText[a.label] })) })
    if (filters) {
      const scope = filters.team === companyWorkScope ? '회사 전체' : filters.team === '우리팀' ? '우리 팀' : filters.team ?? (filters.name ? null : '열람 가능한 전체')
      if (scope) items.push({ field: 'scope', label: '범위', value: frame.scope, text: scope, p: h.scope.p,
        alternatives: [['my_team', '우리 팀'], ['company', '회사 전체'], ['self', '내 업무']].filter(([v]) => v !== frame.scope).map(([value, text]) => ({ value, text })) })
      if (filters.name) items.push({ field: 'person', label: '담당', value: filters.name, text: filters.name })
      const range = filters.period ? workPeriod(filters.period, today) : null
      if (range) items.push({ field: 'period', label: '기간', value: filters.period, text: `${periodLabel(filters.period) ?? '지정 기간'} (${range[0]} ~ ${range[1]})` })
      // 실제로 실행에 쓴 상태(후속 발화에서는 이전 조건과 합친 결과)를 보여준다.
      const applied = typeof filters.status === 'object' ? Object.entries(statusSets).find(([k, v]) => k !== 'all' && v.length === filters.status.include.length && v.every(s => filters.status.include.includes(s)))?.[0] : filters.status
      const eff = applied && statusText[applied] ? applied : effectiveStatus(frame.status, frame.intent, frame.overdue)
      const alternativesStatus = h.status.alternatives.filter(a => a.p >= 0.08 && a.label !== 'none').map(a => ({ value: a.label, text: statusText[a.label] }))
      items.push({ field: 'status', label: '상태', value: frame.overdue ? 'overdue' : frame.status, text: statusText[eff] + (frame.status === 'none' && !frame.overdue && eff === effectiveStatus('none', frame.intent, 0) ? ' · 기본값' : ''), p: h.status.p,
        alternatives: [...alternativesStatus, ...['all', 'open', 'done'].filter(v => v !== eff && !alternativesStatus.some(a => a.value === v)).map(v => ({ value: v, text: statusText[v] }))].slice(0, 3) })
      if (filters.dateField && filters.dateField !== 'overlap') items.push({ field: 'date_field', label: '날짜 기준', value: filters.dateField, text: { due: '마감일', start: '시작일', completed: '완료일' }[filters.dateField] ?? filters.dateField })
      if (filters.overdue) items.push({ field: 'overdue', label: '기한', value: 1, text: '기한 초과만', alternatives: [{ value: null, text: '기한 조건 없이' }] })
      if (filters.keyword) items.push({ field: 'keyword', label: '검색 대상', value: filters.keyword, text: filters.keyword, alternatives: [{ value: null, text: '검색 대상 없이' }] })
    }
  }
  return { decision, items, unexplained, notes, suggestions }
}

// 검증된 유사 질문의 해석을 선택지로 보여줄 때의 설명(자동으로 적용하지 않는다).
export function overrideText(override, intent = 'list') {
  return Object.entries(override).map(([field, value]) => field === 'domain' ? domainText[value] : field === 'intent' ? intentText[value]
    : field === 'status' ? statusText[effectiveStatus(value, intent, 0)] : field === 'overdue' ? (value ? '기한 초과만' : '기한 조건 없이')
      : field === 'scope' ? scopeText[value] ?? '범위 지정 없음' : field === 'date_field' ? ({ due: '마감일 기준', start: '시작일 기준' }[value] ?? '업무 기간 기준') : null)
    .filter(Boolean).join(' · ')
}

export const describeStatus = s => statusText[s] ?? s

// ── 상태 잠금(결정론 보조): 상태 표현과 부정 표지를 함께 읽는다. 모델이 상태를 비우거나 부정 구문을 놓칠 때 쓴다. ──
// 나열된 상태 묶음("완료랑 진행 중인 건") 뒤에 부정("빼고/말고/제외/아닌/아니고/싫/보고 싶지 않/원하지 않/필요 없")이 오면 묶음 전체를 부정한다.
const stateTerms = {
  done: '완료(?:된|한)?|끝난|끝낸|끝마친|마친|마무리된|처리된|종료된',
  // ‘진행 업무·진행 건’처럼 ‘중’ 없이 명사 앞에 쓴 ‘진행’도 진행 중이다(2026-12-02).
  progress: '(?:진행|처리|작업)\\s*중(?:인)?|진행하는|하고\\s*있는|진행(?=\\s*(?:업무|건|일|사항|작업))',
  waiting: '대기(?:\\s*중)?(?:인)?|시작(?:하지|도)?\\s*않은|시작\\s*안\\s*한|착수(?:하지)?\\s*않은|착수\\s*안\\s*한|착수\\s*전(?:인)?|미착수|손(?:도|을)?\\s*안\\s*댄',
}
const anyState = Object.entries(stateTerms).map(([k, v]) => `(?<${k}>${v})`).join('|')
const joiner = '\\s*(?:랑|이랑|과|와|하고|및|,|이나|나|또는)\\s*'
const negTail = '(?:\\s*상태)?\\s*(?:인|인데)?\\s*(?:거|것|건|업무|일)?(?:들)?\\s*(?:은|는|이|가|을|를|도)?\\s*(?:아니고|아닌|아니면|말고|빼고|빼줘|제외|싫|보고\\s*싶지\\s*않|원하지\\s*않|필요\\s*없|안\\s*봐)'
const groupRe = new RegExp(`((?:${Object.values(stateTerms).join('|')})(?:${joiner}(?:${Object.values(stateTerms).join('|')}))*)(${negTail})?`, 'gu')
const which = text => { const out = new Set(); for (const m of text.matchAll(new RegExp(anyState, 'gu'))) for (const k of Object.keys(stateTerms)) if (m.groups[k]) out.add(k); return out }
export function stateLock(text) {
  if (statusSlot(text) === 'all') return 'all'
  const remaining = text.replace(unfinishedWorkState, ' ').replace(/미\s*완료|(?:안|못)\s*(?:끝난|끝낸|마친)/gu, ' ')
  const open = remaining !== text
  const include = new Set(), negated = new Set()
  for (const m of remaining.matchAll(groupRe)) {
    // 뒤 문맥을 보는 표현(‘진행 업무’의 ‘진행’)도 판별되도록 묶음 바로 뒤 몇 글자를 함께 넘긴다.
    const states = which(m[1] + remaining.slice(m.index + m[1].length, m.index + m[1].length + 4))
    for (const s of states) (m[2] ? negated : include).add(s)
  }
  for (const s of negated) include.delete(s)
  let set = null
  if (include.size) set = [...include]
  else if (negated.size) set = ['done', 'progress', 'waiting'].filter(s => !negated.has(s))
  else if (open) set = statusSets.open
  if (!set || !set.length || set.length === 3) return null
  return statusKeyOf(set) ?? null
}
// 상태 집합 → 라벨 키('open', 'done+waiting' 등). 결정론 파서 결과와 모델 결과를 비교할 때 쓴다.
export const statusKeyOf = members => Object.entries(statusSets).find(([, v]) => v.length === members.length && v.every(s => members.includes(s)))?.[0] ?? null

// ── 제외 대상 목록(해석 쪽, 2026-12-02): “KT랑 포스코DX 건은 빼고”, “KT, 포스코DX 제외”, “현대오토에버가 아니라 KT” ──
// 제외 동사 바로 앞의 이름과, 그 이름에 접속어(랑·이랑·와·과·하고·및·쉼표)로 이어진 이름까지만 잡는다.
// ‘중·에서’나 접속어 없는 낱말을 만나면 멈춘다(“KT 업무 중 포스코DX 건 빼고” → 포스코DX). 이름 뒤 조사·‘건·업무·관련·쪽’은 뗀다.
const exclusionVerb = /(?:을|를|은|는|이|가|도)?\s*(?:빼고|빼면|빼서|빼줘|뺀|빼|제외(?:하고|하면|한|해서|해|하여)?|말고|아닌|아니고|아니라|외에|이외에|이외|필요\s*없)/gu
const exclusionFiller = /^(?:건|건은|건도|업무|업무는|일|관련|쪽|거|것|들)$/u
const exclusionStop = /^(?:중|중에|중에서|에서|가운데|그중)$/u
const joinTail = /(?:이랑|랑|와|과|하고|,)$/u
const nameParticle = /(?:이랑|랑|와|과|하고|을|를|은|는|이|가|도|만|의)$/u
export function exclusionTargets(question, registered = []) {
  const text = String(question ?? '').replace(/\s+/gu, ' ')
  const squash = s => s.replace(/\s+/gu, '').toLowerCase()
  const known = new Map(registered.filter(Boolean).map(name => [squash(name), name]))
  const clean = token => {
    const raw = token.replace(/,$/u, '')
    if (known.has(squash(raw))) return known.get(squash(raw))
    const stripped = raw.replace(nameParticle, '')
    return known.get(squash(stripped)) ?? stripped
  }
  const names = []
  for (const m of text.matchAll(exclusionVerb)) {
    const tokens = text.slice(0, m.index).trim().split(' ').filter(Boolean)
    let i = tokens.length - 1
    while (i >= 0 && exclusionFiller.test(tokens[i])) i--
    const group = []
    while (i >= 0 && !exclusionStop.test(tokens[i])) {
      group.unshift(clean(tokens[i]))
      const prev = tokens[i - 1]
      if (prev === '및') { i -= 2; continue }
      if (!prev || !joinTail.test(prev)) break
      i--
    }
    // 원문 순서대로 둔다(“KT와 포스코DX” → KT, 포스코DX).
    names.push(...group)
  }
  const words = [...new Set(names.filter(name => name.length >= 2))]
  return { companies: words.filter(name => known.has(squash(name))), others: words.filter(name => !known.has(squash(name))) }
}

// 제외 절을 뺀 나머지 원문(해석 쪽 판독, 로드맵 4단계). 목적·접속어·‘만’ 판단처럼 해석이 ‘포함 쪽 원문’을 봐야 할 때 쓴다.
// 검증 쪽 제외 파서(assistant-exclusions)와 코드를 나누지 않는다: 위 exclusionTargets와 같은 걸음(제외 동사 앞 대상 묶음)으로 지운다.
export function withoutExcludedTargets(question) {
  const text = String(question ?? '').replace(/\s+/gu, ' ')
  const cuts = []
  for (const m of text.matchAll(exclusionVerb)) {
    const tokens = [...text.slice(0, m.index).matchAll(/\S+/gu)]
    let i = tokens.length - 1
    while (i >= 0 && exclusionFiller.test(tokens[i][0])) i--
    let start = i >= 0 && !exclusionStop.test(tokens[i][0]) ? tokens[i].index : m.index
    while (i >= 0 && !exclusionStop.test(tokens[i][0])) {
      start = tokens[i].index
      const prev = tokens[i - 1]?.[0]
      if (prev === '및') { i -= 2; continue }
      if (!prev || !joinTail.test(prev)) break
      i--
    }
    cuts.push([start, m.index + m[0].length])
  }
  let out = text
  for (const [s, e] of cuts.reverse()) out = out.slice(0, s) + ' ' + out.slice(e)
  return out.replace(/\s+/gu, ' ').trim()
}
export const exclusionMentioned = question => new RegExp(exclusionVerb.source, 'u').test(String(question ?? ''))
// 제외 대상이 아닌, 원문에 나온 등록 업체(해석 쪽). 긴 이름부터 잡아 짧은 이름이 겹쳐 잡히지 않게 한다.
export function includedCompanyNames(question, registered = []) {
  const squash = s => String(s).normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
  const text = squash(withoutExcludedTargets(question))
  const taken = [], found = []
  const ascii = /[a-z0-9]/u
  for (const name of [...new Set(registered.filter(Boolean))].sort((a, b) => squash(b).length - squash(a).length)) {
    const key = squash(name)
    for (let from = key ? text.indexOf(key) : -1; from !== -1; from = text.indexOf(key, from + 1)) {
      const end = from + key.length
      // 영문·숫자 이름은 앞뒤가 영문·숫자로 이어지면 다른 낱말이다(KT ≠ KTX).
      const bounded = !(ascii.test(key[0]) && ascii.test(text[from - 1] ?? ' ')) && !(ascii.test(key.at(-1)) && ascii.test(text[end] ?? ' '))
      if (bounded && !taken.some(([s, e]) => from < e && end > s)) { taken.push([from, end]); if (!found.some(f => f.name === name)) found.push({ name, at: from }) }
    }
  }
  return found.sort((a, b) => a.at - b.at).map(f => f.name)
}

// 업체로 보이는 이름(“가나다상사”, “○○ 업체”)인데 등록 업체가 아닌 것. 조용히 버리지 않고 되묻기 위해 쓴다.
const companyLike = /(?<![가-힣A-Za-z0-9])([가-힣A-Za-z0-9]{1,15}(?:상사|산업|물산|전자|건설|그룹|홀딩스|코리아|주식회사|엔지니어링|통상|제약|화학|중공업))(?![가-힣A-Za-z0-9])|(?<![가-힣A-Za-z0-9])([가-힣A-Za-z0-9]{2,15})\s*(?:업체|고객사|거래처)(?:\s|$|[은는이가을를의도만])/gu
export function unregisteredCompanies(question, registered = []) {
  const squash = s => s.replace(/\s+/gu, '').toLowerCase()
  const known = registered.filter(Boolean).map(squash)
  // 판정 기준: ① 회사 이름 꼴의 접미어(상사·산업·물산·전자·건설·그룹·홀딩스·코리아·주식회사·엔지니어링·통상·제약·화학·중공업)로 끝나는 낱말,
  // ② ‘업체·고객사·거래처’ 바로 앞의 낱말. ②에서 소유격(‘담당자의 업체’)과 일반 지칭어(나머지·기타·담당자 등)는 이름이 아니다.
  const generic = /^(?:우리|다른|모든|전체|해당|그|이|저|어느|무슨|어떤|각|여러|등록|신규|기존|주요|관련|나머지|기타|일반|외부|협력|담당|담당자|사람|팀|부서|회사|전사|같은|특정|여러|몇|무슨)$/u
  return [...new Set([...String(question ?? '').matchAll(companyLike)].filter(m => m[1] || !/의$/u.test(m[2])).map(m => (m[1] ?? m[2]).replace(nameParticle, '')))]
    .filter(name => name.length >= 2 && !generic.test(name) && !known.some(k => k === squash(name) || k.startsWith(squash(name)) || squash(name).startsWith(k)))
}

// 제외 대상 뒤의 상태(해석 쪽, 2026-12-02): “KT 빼고 대기 업무”, “SK텔레콤이랑 KT 빼고 우리 팀 진행 업무”.
// 제외 동사는 앞쪽 대상에만 걸린다. 제외 대상이 업체·일반 낱말뿐이고 원문에 상태 낱말이 없으면,
// 모델이 ‘○○ 빼고’ 꼴 상태(완료+대기 = 진행 제외, 완료+진행 = 대기 제외)를 낸 것은 제외 동사를 상태에 잘못 건 것이므로 쓰지 않는다.
export function exclusionStatusGuard(status, question, targets) {
  if (!['done+waiting', 'done+progress'].includes(status)) return status
  const names = [...(targets?.companies ?? []), ...(targets?.others ?? [])]
  if (!names.length) return status
  if (stateLock(question) || statusSlot(question)) return status
  return 'none'
}
