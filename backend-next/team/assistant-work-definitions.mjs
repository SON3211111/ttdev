// 업무 정의(해석 쪽과 검증 쪽이 함께 쓰는 유일한 공유 지점). 이 모듈은 아무것도 import하지 않는다.
//
// 경계(AI_DOCS/10 §2·§7, docs/HANDOFF.md P0-SPEC-SPLIT-01):
// - 해석 쪽: NLU·assistant-frame.mjs(stateLock·removalOps·mergeFollowup)·assistant-work-query.mjs(extractConditions)·assistant-slots.mjs.
//   사용자 원문을 조회 조건으로 옮긴다.
// - 검증 쪽: assistant-requirements.mjs(원문 필수 조건)·assistant-polarity.mjs(극성·조건 해제)·assistant-exclusions.mjs(제외 절)·
//   assistant-agent.mjs의 verifyCandidate. 원문을 따로 읽어 해석 결과와 대조한다.
// - 두 쪽은 서로의 언어 해석 함수를 import하지 않는다. 같은 함수를 쓰면 같이 틀리고, 대조가 불일치를 찾지 못한다.
//   해석 로직을 다른 쪽에 복사하지도 않는다.
// - 공유해도 되는 것은 말의 뜻이 아니라 업무의 정의뿐이다: 상태 관계, 기간 경계 정책. 권한 판정은 team-auth.mjs·assistant-access.mjs가 맡는다.

// ── 상태 관계 ──
// 업무 상태는 대기(waiting) → 진행 중(progress) → 완료(done). 미완료(open) = 대기 + 진행 중. 기한 초과는 상태가 아니라 미완료 위의 조건이다.
export const WORK_STATES = Object.freeze(['done', 'progress', 'waiting'])
export const STATUS_SETS = Object.freeze({
  open: ['progress', 'waiting'], done: ['done'], progress: ['progress'], waiting: ['waiting'], all: ['done', 'progress', 'waiting'],
  'done+progress': ['done', 'progress'], 'done+waiting': ['done', 'waiting'],
})
export const STATE_LABEL = Object.freeze({ done: '완료', progress: '진행 중', waiting: '대기' })

// 조회 조건의 status 값 → 상태 집합. 'overdue'(기한 초과)는 미완료 집합이다.
export function statesOfStatus(status) {
  if (status == null || status === 'all') return [...STATUS_SETS.all]
  if (status === 'overdue') return [...STATUS_SETS.open]
  if (typeof status === 'string') return [...(STATUS_SETS[status] ?? [])]
  return Array.isArray(status?.include) ? status.include.filter(s => WORK_STATES.includes(s)) : []
}

// 상태 집합 → 조회 조건의 status 값. Query Plan이 받는 이름(waiting·progress·done·open·all)이면 그 이름, 아니면 { include }.
const PLAN_STATUS_NAMES = ['waiting', 'progress', 'done', 'open', 'all']
export function statusOfStates(states) {
  const key = PLAN_STATUS_NAMES.find(name => STATUS_SETS[name].length === states.length && STATUS_SETS[name].every(s => states.includes(s)))
  return key ?? { include: WORK_STATES.filter(s => states.includes(s)) }
}

// ── 업체 이름 동일성 ──
// 업체 이름은 공백·대소문자를 무시하고 같으면 같은 업체다(“LG CNS” = “LGCNS”, “kt” = “KT”).
export const companyKey = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase()

// ── 기간 경계 정책 ──
// 'N일 이내'(오늘부터 N일 이내·앞으로 N일 안에)는 기준일 ~ 기준일 + N일이며 양 끝을 포함한다(2026-12-02 사용자 확정).
// 답변에는 이 절대 날짜를 함께 표시한다.
export function shiftDay(day, days) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
export const relativeWindow = (today, days) => ({ start: today, end: shiftDay(today, days) })

// 달력 기간: 주는 월요일~일요일, 달은 1일~말일(기존 업무 조회의 기간 정의와 같다). 양 끝 포함.
export function calendarRange(key, today) {
  const day = new Date(`${today}T00:00:00Z`)
  const monday = shiftDay(today, -((day.getUTCDay() + 6) % 7))
  const month = (offset) => {
    const first = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + offset, 1))
    const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + offset + 1, 0))
    return { start: first.toISOString().slice(0, 10), end: last.toISOString().slice(0, 10) }
  }
  switch (key) {
    case 'today': return { start: today, end: today }
    case 'thisWeek': return { start: monday, end: shiftDay(monday, 6) }
    case 'nextWeek': return { start: shiftDay(monday, 7), end: shiftDay(monday, 13) }
    case 'lastWeek': return { start: shiftDay(monday, -7), end: shiftDay(monday, -1) }
    case 'thisMonth': return month(0)
    case 'lastMonth': return month(-1)
    default: return null
  }
}
