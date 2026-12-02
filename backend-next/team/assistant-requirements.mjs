// 원문 필수 조건(요청 명세의 일부). 해석 경로(NLU·상태 잠금·문맥 병합)와 독립적으로 사용자 원문에서 직접 읽는다.
// 목적: 첫 해석에서 사라진 제약을 실행 직전에 발견한다. 조회·검산이 같은 잘못된 조건을 따라가도 여기서는 원문이 기준이다.
// 순수 함수(DB 접근 없음). 근거 구절(evidence)을 남겨 어느 말 때문에 요구가 생겼는지 설명한다.
import { workStatusMembers } from './assistant-query-plan.mjs'
import { withoutExclusions } from './assistant-agent.mjs'

const ALL = ['done', 'progress', 'waiting']
const shift = (day, days) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10) }

// ── 상태 요구: 서로 독립인 뜻(이미 시작함 / 시작하지 않음 / 끝나지 않음)을 각각 남긴 뒤 교집합으로 허용 상태를 정한다. ──
// "이미 시작했지만 끝나지 않은" = 시작함(대기 제외) ∩ 끝나지 않음(완료 제외) = 진행 중.
const notStarted = /시작(?:하지|도|을|은)?\s*(?:않|안\s*(?:한|된|했|됐|하))|착수(?:하지|도|를|는)?\s*(?:않|안\s*(?:한|된|했|됐))|착수\s*전|미\s*착수|손(?:도|을|은)?\s*(?:안|못)\s*댄/u
const started = /(?:시작|착수)(?:은|을|는|도|이|가)?\s*(?:했|한|된|됐|해\s*(?:놓|둔|둔))|손(?:은|을)?\s*댄|(?:진행|작업)(?:은|을|이)?\s*(?:시작|들어간|들어갔)/u
// 시작 표현이 날짜 조건("이번 주에 시작한 업무")일 수 있으므로 상태 요구로 읽는 근거를 따로 둔다.
const aspect = /(?:이미|벌써|일단|한번)\s*(?:\S+\s*)?(?:시작|착수|손)|(?:시작|착수)(?:은|을|는|도)?\s*(?:했|됐)(?:지만|는데|으나|어도|는데도)|(?:시작|착수)은\s*(?:한|된)/u
const datedCue = /오늘|내일|어제|모레|이번|다음|지난|금주|차주|\d{1,2}\s*월|\d{1,2}\s*일|요일/u
const unfinished = /미\s*완료|(?:완료|처리|마무리)\s*(?:하지|되지)\s*(?:않|못)|(?:끝나|끝내|마치)지\s*(?:않|못)|(?:완료|처리|마무리)(?:를|도|가|는)?\s*(?:못|안)\s*(?:한|된|됐|했)|(?:안|못)\s*(?:끝난|끝낸|마친|끝났)|아직\s*(?:진행|남)/u

export function requiredStates(text) {
  const kept = withoutExclusions(String(text ?? ''))
  const evidence = []
  let allowed = ALL
  const take = (re, set, label) => {
    const m = kept.match(re)
    if (!m) return false
    allowed = allowed.filter(s => set.includes(s)); evidence.push({ kind: label, phrase: m[0].trim() })
    return true
  }
  take(notStarted, ['waiting'], 'not_started')
  if (started.test(kept) && (aspect.test(kept) || !datedCue.test(kept))) take(started, ['progress', 'done'], 'started')
  take(unfinished, ['progress', 'waiting'], 'unfinished')
  if (!evidence.length || allowed.length === ALL.length) return null
  // 서로 양립하지 않는 요구(예: 시작 안 함 + 시작함)는 원문만으로 정할 수 없다.
  if (!allowed.length) return { allowed: [], evidence, conflict: true }
  return { allowed, evidence, conflict: false }
}

// ── 기간 요구: 기준일에서 N일 이내(“오늘부터 7일 이내”, “앞으로 일주일 안에”, “향후 2주”)를 절대 날짜로 바꾼다. ──
// 끝 포함 정책(미확정, AI_DOCS/10 §10): 기준일 포함 ~ 기준일 + N일 포함. 답변에는 절대 날짜를 함께 표시한다.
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
  return { start: today, end: shift(today, days), field: dueCue.test(source) ? 'due' : null, evidence: m[0].trim() }
}

// 원문에서 읽은 필수 조건 묶음. 상태·기간만 다룬다(팀·업체·제외는 기존 실행 전 검사가 맡는다).
export function requirementSpec(text, today) {
  return { states: requiredStates(text), window: requiredWindow(text, today) }
}

// 실행 직전 대조: 원문 요구와 Query Plan이 실제로 적용할 조건을 비교한다.
// 반환 mismatches: [{ code, detail, repairable }], repaired: 고친 filters(근거가 하나로 모일 때만)
export function compareRequirements(spec, filters) {
  const mismatches = []
  let f = { ...filters }
  if (spec.states && !spec.states.conflict) {
    const applied = f.status === 'overdue' ? ['progress', 'waiting'] : workStatusMembers(f.status ?? 'all')
    const extra = applied.filter(s => !spec.states.allowed.includes(s))
    if (extra.length) {
      const kept = applied.filter(s => spec.states.allowed.includes(s))
      const next = kept.length ? kept : spec.states.allowed
      const phrases = spec.states.evidence.map(e => `‘${e.phrase}’`).join(', ')
      mismatches.push({ code: 'REQUIREMENT_STATUS', repairable: true,
        detail: `${phrases} 조건과 맞지 않는 ${extra.map(s => ({ done: '완료', progress: '진행 중', waiting: '대기' })[s]).join('·')} 상태가 조회 조건에 들어갔습니다.` })
      f = { ...f, status: next.length === 1 ? next[0] : next.length === 2 && next.includes('progress') && next.includes('waiting') ? 'open' : { include: next } }
    }
  }
  if (spec.window) {
    const p = f.period
    const sameRange = p && p.start === spec.window.start && p.end === spec.window.end
    const sameField = !spec.window.field || p?.field === spec.window.field
    if (!sameRange || !sameField) {
      mismatches.push({ code: 'REQUIREMENT_PERIOD', repairable: true,
        detail: `‘${spec.window.evidence}’는 ${spec.window.start} ~ ${spec.window.end}${spec.window.field === 'due' ? ' 마감' : ''} 기간인데 조회 조건은 ${p ? `${p.start ?? ''} ~ ${p.end ?? ''}` : '기간 없음'}이었습니다.` })
      f = { ...f, period: { start: spec.window.start, end: spec.window.end, field: spec.window.field ?? p?.field ?? 'overlap' } }
    }
  }
  return { mismatches, repaired: mismatches.length ? f : null }
}
