// 원문 필수 조건(요청 명세의 일부). 해석 경로(NLU·상태 잠금·문맥 병합)와 독립적으로 사용자 원문에서 직접 읽는다.
// 목적: 첫 해석에서 사라진 제약을 실행 직전에 발견한다. 조회·검산이 같은 잘못된 조건을 따라가도 여기서는 원문이 기준이다.
// 순수 함수(DB 접근 없음). 근거 구절(evidence)을 남겨 어느 말 때문에 요구가 생겼는지 설명한다.
// 검증 쪽 전용: 해석 쪽(assistant-frame.mjs의 stateLock·assistant-work-query.mjs의 extractConditions)은 이 모듈을 import하지 않는다.
// 해석과 같은 함수를 쓰면 같이 틀려 대조가 불일치를 찾지 못한다. 공유하는 것은 업무 정의(assistant-work-definitions.mjs)뿐이다.
import { withoutExclusions } from './assistant-exclusions.mjs'
import { STATE_LABEL, WORK_STATES, calendarRange, relativeWindow, statesOfStatus, statusOfStates } from './assistant-work-definitions.mjs'

const ALL = WORK_STATES

// ── 상태 요구: 서로 독립인 뜻(이미 시작함 / 시작하지 않음 / 끝나지 않음)을 각각 남긴 뒤 교집합으로 허용 상태를 정한다. ──
// "이미 시작했지만 끝나지 않은" = 시작함(대기 제외) ∩ 끝나지 않음(완료 제외) = 진행 중.
const notStarted = /시작(?:하지|도|을|은)?\s*(?:않|안\s*(?:한|된|했|됐|하))|착수(?:하지|도|를|는)?\s*(?:않|안\s*(?:한|된|했|됐))|착수\s*전|미\s*착수|손(?:도|을|은)?\s*(?:안|못)\s*댄/u
const started = /(?:시작|착수)(?:은|을|는|도|이|가)?\s*(?:했|한|된|됐|해\s*(?:놓|둔|둔))|손(?:은|을)?\s*댄|(?:진행|작업)(?:은|을|이)?\s*(?:시작|들어간|들어갔)/u
// 시작 표현이 날짜 조건("이번 주에 시작한 업무")일 수 있으므로 상태 요구로 읽는 근거를 따로 둔다.
const aspect = /(?:이미|벌써|일단|한번)\s*(?:\S+\s*)?(?:시작|착수|손)|(?:시작|착수)(?:은|을|는|도)?\s*(?:했|됐)(?:지만|는데|으나|어도|는데도)|(?:시작|착수)은\s*(?:한|된)/u
const datedCue = /오늘|내일|어제|모레|이번|다음|지난|금주|차주|\d{1,2}\s*월|\d{1,2}\s*일|요일/u
const unfinished = /미\s*완료|(?:완료|처리|마무리)\s*(?:하지|되지)\s*(?:않|못)|(?:끝나|끝내|마치)지\s*(?:않|못)|(?:완료|처리|마무리)(?:를|도|가|는)?\s*(?:못|안)\s*(?:한|된|됐|했)|(?:안|못)\s*(?:끝난|끝낸|마친|끝났)|아직\s*(?:진행|남)/u

// 명시적 상태 단어(대기·진행 중·완료). 여러 개면 합집합이고, 이때 요구 상태는 정확히 그 집합이다(빠져도 넓어도 불일치).
// '미완료'·'안 끝난'처럼 완료를 부정하는 말은 먼저 지운 뒤 완료를 찾는다. 결재 대기·완료율·완료일은 업무 상태가 아니다.
const explicitWords = {
  waiting: /(?<!결재\s*)대기(?:\s*중)?(?!\s*(?:시간|회의록|문서))/u,
  progress: /(?:진행|작업|처리)\s*중|(?:진행|작업)하고\s*있/u,
  done: /완료(?!율|일|\s*예정|\s*처리|\s*기준|\s*날짜|\s*여부)|끝난|끝낸|마친|마무리(?:된|한)/u,
}
// 기한 초과(상태가 아니라 미완료 위의 조건). '마감이 지나지 않은'은 이 표현에 걸리지 않는다.
const overdueWords = /기한\s*(?:이|을)?\s*(?:초과|지난|넘긴|넘은)|마감(?:일|기한)?\s*(?:이|을)?\s*(?:지난|넘긴|넘은|초과)|기한\s*초과|지연(?:된|되고\s*있는|\s*중인|\s*(?:업무|건|일))|연체/u

export function requiredStates(text) {
  const kept = withoutExclusions(String(text ?? ''))
  const evidence = []
  let allowed = ALL
  let exact = false
  const take = (re, set, label) => {
    const m = kept.match(re)
    if (!m) return false
    allowed = allowed.filter(s => set.includes(s)); evidence.push({ kind: label, phrase: m[0].trim() })
    return true
  }
  take(notStarted, ['waiting'], 'not_started')
  if (started.test(kept) && (aspect.test(kept) || !datedCue.test(kept))) take(started, ['progress', 'done'], 'started')
  take(unfinished, ['progress', 'waiting'], 'unfinished')
  take(overdueWords, ['progress', 'waiting'], 'overdue')
  // 명시적 상태: 시작 안 함·끝나지 않음 표현을 지운 나머지에서 찾는다("완료되지 않은"의 '완료'를 완료로 읽지 않는다).
  const plain = kept.replace(new RegExp(unfinished.source, 'gu'), ' ').replace(new RegExp(notStarted.source, 'gu'), ' ')
  const named = Object.entries(explicitWords).map(([state, re]) => [state, plain.match(re)]).filter(([, m]) => m)
  // "완료 포함 전체", "상태 상관없이"는 상태를 정하지 않는다는 뜻이다.
  const anyState = /(?:완료|상태)\s*(?:포함|무관|상관\s*없이)|(?:전체|모든)\s*상태|상태\s*(?:전체|구분\s*없이)/u.test(plain)
  if (named.length && named.length < ALL.length && !anyState) {
    allowed = allowed.filter(s => named.some(([state]) => state === s))
    evidence.push({ kind: 'explicit', phrase: named.map(([, m]) => m[0].trim()).join('·') })
    exact = true
  }
  if (!evidence.length || (allowed.length === ALL.length && !exact)) return null
  // 서로 양립하지 않는 요구(예: 시작 안 함 + 시작함)는 원문만으로 정할 수 없다.
  if (!allowed.length) return { allowed: [], evidence, conflict: true, exact: false }
  return { allowed, evidence, conflict: false, exact }
}

// 기한 초과 요구: 원문에 기한이 지난 업무를 가리키는 말이 있는가.
export function requiredOverdue(text) {
  const m = withoutExclusions(String(text ?? '')).match(overdueWords)
  return m ? { evidence: m[0].trim() } : null
}

// ── 상대 기간(오늘·이번 주·다음 주·지난주·이번 달·지난달). 날짜 범위는 공유 업무 정의(calendarRange)로 계산한다. ──
// 서로 다른 기간이 둘 이상이면(“지난주 대비 이번 주”) 단일 조회 요구로 정하지 않는다. ‘오늘 기준·오늘 현재’는 기준 시점이지 기간이 아니다.
const relativePeriods = [
  ['today', /(?:오늘|금일)(?!\s*(?:기준|현재|부터|으로부터))/u], ['thisWeek', /이번\s*주|금주/u], ['nextWeek', /다음\s*주|차주/u],
  ['lastWeek', /지난\s*주|저번\s*주|전주/u], ['thisMonth', /이번\s*달|이달|금월/u], ['lastMonth', /지난\s*달|저번\s*달|전월/u],
]
export function requiredPeriod(text, today) {
  const source = withoutExclusions(String(text ?? ''))
  if (!today || requiredWindow(source, today)) return null
  const hits = relativePeriods.map(([key, re]) => [key, source.match(re)]).filter(([, m]) => m)
  if (hits.length !== 1) return null
  const [[key, m]] = hits
  // 뒤에 요일·날짜가 붙으면(“다음 주 월요일”) 주 전체가 아니다.
  const after = source.slice(m.index + m[0].length)
  if (/^\s*(?:[월화수목금토일]요일|\d{1,2}\s*일)|(?<![가-힣])[월화수목금토일]{2,7}(?=$|[\s,.?!]|만(?![가-힣]))|[월화수목금토일]\s*[~∼–-]\s*[월화수목금토일]/u.test(after)) return null
  const range = calendarRange(key, today)
  const bound = after.match(/^\s*(이전|전까지|까지|이후|부터)/u)?.[1]
  const from = bound === '이후' || bound === '부터'
  return { key, start: bound && !from ? null : range.start, end: from ? null : range.end, field: dueCue.test(source) ? 'due' : null, evidence: m[0].trim() + (bound ?? '') }
}

// ── 기간 요구: 기준일에서 N일 이내(“오늘부터 7일 이내”, “앞으로 일주일 안에”, “향후 2주”)를 절대 날짜로 바꾼다. ──
// 끝 포함 정책(2026-12-02 확정): 기준일 ~ 기준일 + N일, 양 끝 포함(relativeWindow). 답변에는 절대 날짜를 함께 표시한다.
const koreanNumber = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 일주일: 7, 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7 }
const windowPattern = /(?:(?<anchor>오늘|지금|금일)\s*(?:부터|으로부터|기준(?:으로)?)\s*|(?<ahead>앞으로|향후|이후)\s*)?(?<amount>\d{1,3}|한|두|세|네|다섯|여섯|일곱)?\s*(?<unit>일주일|하루|이틀|사흘|나흘|일|주일?|주간)\s*(?<bound>이내|안에|안으로|내에|내로|동안|까지|안)?(?=\s|[?!.,]|$|에|의|로|인|마감|사이)/u
const dueCue = /마감|기한|끝내야|끝나야|납기|due/iu

export function requiredWindow(text, today) {
  const source = String(text ?? '')
  const m = source.match(windowPattern)
  if (!m || !today) return null
  const { anchor, ahead, amount, unit, bound } = m.groups
  // "7일"만 있으면 날짜(이번 달 7일)일 수 있다. 기준점(오늘부터·앞으로) 또는 범위 표지(이내·안에)가 있어야 기간이다.
  if (!anchor && !ahead && !bound) return null
  if (!bound && !ahead && !anchor) return null
  let days
  if (unit === '일주일') days = 7 * (amount ? Number(amount) || koreanNumber[amount] : 1)
  else if (['하루', '이틀', '사흘', '나흘'].includes(unit)) days = koreanNumber[unit]
  else if (!amount) return null
  else {
    const n = Number(amount) || koreanNumber[amount]
    days = /^주/u.test(unit) ? n * 7 : n
  }
  // "N일까지"는 날짜일 수 있으므로 기준점이 있을 때만 기간으로 본다.
  if (bound === '까지' && !anchor && !ahead) return null
  if (!days || days > 366) return null
  return { ...relativeWindow(today, days), field: dueCue.test(source) ? 'due' : null, evidence: m[0].trim() }
}


// 원문에서 읽은 필수 조건 묶음: 상태·기한 초과·기간(N일 이내 또는 상대 기간). 팀·업체·제외는 기존 실행 전 검사가 맡는다.
export function requirementSpec(text, today) {
  const absolute = requiredDates(text, today)
  // 절대 날짜와 상대 기간이 함께 있으면(“지난주와 12월 7일”) 단일 기간으로 정하지 않는다.
  const relative = requiredPeriod(text, today)
  const spec = { states: requiredStates(text), overdue: requiredOverdue(text), window: requiredWindow(text, today) ?? (absolute && relative ? null : absolute ?? relative) }
  return { ...spec, unread: unreadCues(text, spec) }
}

// 실행 직전 대조: 원문 요구와 Query Plan이 실제로 적용할 조건을 비교한다.
// 반환 mismatches: [{ code, detail, repairable }], repaired: 고친 filters(근거가 하나로 모일 때만)
export function compareRequirements(spec, filters) {
  const mismatches = []
  let f = { ...filters }
  if (spec.states && !spec.states.conflict) {
    const applied = statesOfStatus(f.status)
    const extra = applied.filter(s => !spec.states.allowed.includes(s))
    // 명시한 상태(“대기·진행 중 업무”)는 정확히 그 집합이어야 한다. 시작함·끝나지 않음 같은 뜻은 그 안으로 좁힌 조회를 허용한다.
    const missing = spec.states.exact ? spec.states.allowed.filter(s => !applied.includes(s)) : []
    if (extra.length || missing.length) {
      const kept = applied.filter(s => spec.states.allowed.includes(s))
      const next = spec.states.exact || !kept.length ? spec.states.allowed : kept
      const phrases = spec.states.evidence.map(e => `‘${e.phrase}’`).join(', ')
      mismatches.push({ code: 'REQUIREMENT_STATUS', repairable: true,
        detail: extra.length ? `${phrases} 조건과 맞지 않는 ${extra.map(s => STATE_LABEL[s]).join('·')} 상태가 조회 조건에 들어갔습니다.`
          : `${phrases} 조건의 ${missing.map(s => STATE_LABEL[s]).join('·')} 상태가 조회 조건에서 빠졌습니다.` })
      f = { ...f, status: statusOfStates(next), ...(f.status === 'overdue' && { overdue: true }) }
    }
  }
  if (spec.overdue && !f.overdue && f.status !== 'overdue') {
    mismatches.push({ code: 'REQUIREMENT_OVERDUE', repairable: true, detail: `‘${spec.overdue.evidence}’ 조건(기한 초과)이 조회 조건에서 빠졌습니다.` })
    f = { ...f, overdue: true, notOverdue: false, status: statesOfStatus(f.status).includes('done') ? 'open' : f.status }
  }
  if (spec.window) {
    const w = spec.window, p = f.period
    // 연도를 말하지 않은 날짜(“12월 7일”)는 월·일만 대조한다(연도 추정은 해석 쪽 몫).
    const day = value => value == null ? null : w.yearless ? value.slice(5) : value
    // ‘…까지’(시작 없음)는 그 날 이전 전체다. 계획에 시작일이 있으면(그날 하루 등) 요구보다 좁다.
    const sameRange = p && (w.start == null ? !p.start : day(p.start) === day(w.start)) && day(p.end) === day(w.end)
    const sameField = !w.field || p?.field === w.field
    if (!sameRange || !sameField) {
      mismatches.push({ code: 'REQUIREMENT_PERIOD', repairable: true,
        detail: `‘${w.evidence}’는 ${w.start ?? ''} ~ ${w.end ?? ''}${w.field === 'due' ? ' 마감' : ''} 기간인데 조회 조건은 ${p ? `${p.start ?? ''} ~ ${p.end ?? ''}${p.field === 'due' ? ' 마감' : ''}` : '기간 없음'}이었습니다.` })
      f = { ...f, period: { ...(w.start && { start: w.start }), ...(w.end && { end: w.end }), field: w.field ?? p?.field ?? 'overlap', ...(w.key && w.start && w.end && { key: w.key }) } }
    }
  }
  return { mismatches, repaired: mismatches.length ? f : null }
}

// 확인 범위: 계획이 적용한 상태·기한·기간 조건 중 원문 판독으로 대조한 것과 대조하지 못한 것.
// 대조하지 못한 조건이 있으면 화면에 '수치 대조만 완료'로 표시한다(조건이 맞는지는 확인하지 않았다는 뜻).
export function requirementCoverage(spec, filters) {
  const checked = [], unchecked = []
  if (!filters) return { checked, unchecked }
  const states = statesOfStatus(filters.status)
  if (states.length && states.length < WORK_STATES.length) (spec?.states && !spec.states.conflict ? checked : unchecked).push('status')
  if (filters.overdue || filters.status === 'overdue') (spec?.overdue ? checked : unchecked).push('overdue')
  if (filters.period) (spec?.window ? checked : unchecked).push('period')
  return { checked, unchecked }
}

// 원문에 이름으로 드러난 업무 상태(대기·진행 중·완료). 제외 절 경계 판단(assistant-agent.mjs analyzeRequest)에서 쓴다.
export function namedStates(text) {
  const plain = String(text ?? '').replace(new RegExp(unfinished.source, 'gu'), ' ').replace(new RegExp(notStarted.source, 'gu'), ' ')
  const named = Object.entries(explicitWords).filter(([, re]) => re.test(plain)).map(([state]) => state)
  if (notStarted.test(String(text ?? ''))) named.push('waiting')
  return [...new Set(named)]
}

// ── 절대 날짜·날짜 범위(검증 쪽 자체 판독). ──
// “12월 7일 마감”, “10월 8일부터 9일까지”, “2026-11-01~11-30”, “2026년 11월 1일부터 30일까지”, “11월 마감”, “12월 7일까지”.
// 서로 다른 날짜 표현이 범위를 이루지 않고 둘 이상이면 단일 기간으로 정하지 않는다. ‘7일까지’처럼 월이 없는 날은 읽지 않는다.
const pad = n => String(n).padStart(2, '0')
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const isoDay = /(?<y>\d{4})[-./]\s*(?<m>\d{1,2})[-./]\s*(?<d>\d{1,2})/u
const koDay = /(?:(?<y>\d{4})\s*년\s*)?(?<m>\d{1,2})\s*월\s*(?<d>\d{1,2})\s*일/u
const dayToken = new RegExp(`${isoDay.source.replace(/\?<(\w)>/gu, '?<$1a>')}|${koDay.source.replace(/\?<(\w)>/gu, '?<$1b>')}`, 'gu')
const rangeJoin = /^\s*(?:부터|에서|~|∼|-|–)\s*/u
export function requiredDates(text, today) {
  const source = withoutExclusions(String(text ?? ''))
  if (!today) return null
  const year = Number(today.slice(0, 4))
  const field = dueCue.test(source) ? 'due' : null
  const hits = [...source.matchAll(dayToken)].map(m => {
    const g = m.groups
    return { index: m.index, end: m.index + m[0].length, text: m[0], y: Number(g.ya ?? g.yb) || null, m: Number(g.ma ?? g.mb), d: Number(g.da ?? g.db) }
  })
  const toIso = (y, m, d) => `${y ?? year}-${pad(m)}-${pad(d)}`
  const valid = h => h.m >= 1 && h.m <= 12 && h.d >= 1 && h.d <= lastDay(h.y ?? year, h.m)
  // 범위: 날짜 + (부터|~) + (월 생략 가능) 날짜. “10월 8일부터 9일까지”, “11-01~11-30”.
  const range = source.match(/(?:(?<y1>\d{4})\s*년\s*)?(?<m1>\d{1,2})\s*월\s*(?<d1>\d{1,2})\s*일\s*(?:부터|에서|~)\s*(?:(?:(?<y2>\d{4})\s*년\s*)?(?<m2>\d{1,2})\s*월\s*)?(?<d2>\d{1,2})\s*일(?:\s*까지)?|(?<iy1>\d{4})[-./](?<im1>\d{1,2})[-./](?<id1>\d{1,2})\s*(?:~|∼|부터|–)\s*(?:(?<iy2>\d{4})[-./])?(?<im2>\d{1,2})[-./](?<id2>\d{1,2})/u)
  if (range) {
    const g = range.groups
    const y1 = Number(g.y1 ?? g.iy1) || null, m1 = Number(g.m1 ?? g.im1), d1 = Number(g.d1 ?? g.id1)
    const y2 = Number(g.y2 ?? g.iy2) || y1, m2 = Number(g.m2 ?? g.im2) || m1, d2 = Number(g.d2 ?? g.id2)
    const a = { y: y1, m: m1, d: d1 }, b = { y: y2, m: m2, d: d2 }
    if (!valid(a) || !valid(b)) return null
    const others = hits.filter(h => h.index < range.index || h.index >= range.index + range[0].length)
    if (others.length) return null
    return { start: toIso(a.y, a.m, a.d), end: toIso(b.y, b.m, b.d), field, yearless: !y1, evidence: range[0].trim() }
  }
  if (hits.length > 1) return null
  if (hits.length === 1) {
    const h = hits[0]
    if (!valid(h)) return null
    const bound = source.slice(h.end).match(/^\s*(이전|전까지|까지|이후|부터)/u)?.[1]
    const from = bound === '이후' || bound === '부터'
    const iso = toIso(h.y, h.m, h.d)
    return { start: bound && !from ? null : iso, end: from ? null : iso, field, yearless: !h.y, evidence: h.text.trim() + (bound ?? '') }
  }
  // 달 단위: “11월 마감”, “2026년 11월 업무”. 바로 뒤에 일이 붙지 않은 월만 본다. 두 달 이상이면(“10월과 11월”) 정하지 않는다.
  const months = [...source.matchAll(/(?:(?<y>\d{4})\s*년\s*)?(?<![\d.])(?<m>\d{1,2})\s*월(?!\s*\d{1,2}\s*일)(?!\s*(?:달|개월))/gu)]
  if (months.length !== 1) return null
  const y = Number(months[0].groups.y) || null, m = Number(months[0].groups.m)
  if (m < 1 || m > 12) return null
  return { start: toIso(y, m, 1), end: toIso(y, m, lastDay(y ?? year, m)), field, yearless: !y, evidence: months[0][0].trim() }
}

// ── 판독 실패 표시(2026-12-02 결정): 시간·상태를 가리킬 수 있는 말이 원문에 있는데 검증기가 요구로 읽지 못했으면 확답하지 않는다. ──
// 목록은 일부러 넓게 잡는다. 정상 요청이 ‘수치 대조만 완료’로 내려가는 것은 허용하고, 못 읽은 조건이 틀린 채 확답으로 나가는 것은 막는다.
// 제외 절 안의 말도 센다(제외한 조건을 검증기가 따로 확인하지 않으므로).
const timeCue = /내일|모레|글피|어제|그제|그저께|주말|월말|월초|연말|연초|분기|상반기|하반기|반기|올해|작년|내년|금년|요즘|최근|당분간|조만간|이번|다음|지난|저번|금주|차주|전주|금월|전월|익월|이달|오늘|금일|당일|주간|월간|연간|\d+\s*(?:일|월|주|년|개월|달|시간)|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(?:달|주|해)|하루|이틀|사흘|나흘|일주일|보름|\d{4}[-./]\d{1,2}|기간|날짜|며칠|언제/u
const statusCue = /시작|끝|완료|대기|밀린|밀려|밀리|손\s*(?:댄|대|안|못|도)|진행|마감|처리|착수|남은|남아|안\s*된|못\s*한|지연|초과|늦|미뤄|미룬|보류|중단|멈춘|취소|마무리|마친|마쳤|해결|진척|상태|기한|연체|급한|급히/u
// 단서마다 검사한다(2026-12-02 보완): 원문의 시간·상태 단서를 모두 찾고, 각각 검증기가 읽은 요구의 근거 구절(evidence) 안에 있는지 본다.
// 하나라도 근거 밖이면 unread로 남긴다. ‘마감’은 기간을 읽었으면 그 기간의 날짜 기준으로 쓰인 것으로 보고(‘마감 지난·넘긴’은 기한 초과 단서),
// 기간을 못 읽었으면 상태 단서로 센다.
const overdueDeadline = /마감(?:일|기한)?\s*(?:이|을)?\s*(?:지난|넘긴|넘은|초과|지나)/u
function evidenceSpans(source, spec) {
  const phrases = [spec.window?.evidence, spec.overdue?.evidence, ...(spec.states?.evidence ?? []).flatMap(e => String(e.phrase).split('·'))]
    .map(phrase => String(phrase ?? '').replace(/까지$/u, '').trim()).filter(Boolean)
  const spans = []
  for (const phrase of phrases) for (let at = source.indexOf(phrase); at >= 0; at = source.indexOf(phrase, at + 1)) spans.push([at, at + phrase.length])
  return spans
}
export function unreadCues(text, spec) {
  const source = String(text ?? '')
  const spans = evidenceSpans(source, spec)
  const covered = (index, length) => spans.some(([a, b]) => index >= a && index + length <= b)
  const unread = []
  for (const m of source.matchAll(new RegExp(timeCue.source, 'gu'))) {
    if (!covered(m.index, m[0].length)) unread.push({ kind: 'period', phrase: m[0] })
  }
  for (const m of source.matchAll(new RegExp(statusCue.source, 'gu'))) {
    if (covered(m.index, m[0].length)) continue
    if (m[0] === '마감') {
      const deadline = source.slice(m.index).match(overdueDeadline)
      // 기한 초과 뜻의 ‘마감 지난’은 기한 초과 근거로 덮여야 한다. 날짜 기준의 ‘마감’은 기간을 읽었으면 소비된 것이다.
      if (deadline?.index === 0 ? false : spec.window) continue
    }
    unread.push({ kind: 'status', phrase: m[0] })
  }
  return unread
}
