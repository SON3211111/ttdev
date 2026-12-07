// 구절 대응 검사(로드맵 4단계, 2026-12-02, 검증 쪽). 해석기(assistant-request-spec·assistant-frame 등)와 코드를 나누지 않는다.
// 질문을 이 모듈 자체의 규칙으로 구절(대상 하나를 가진 절)로 나누고, 각 구절이 실제로 처리된 하위 요청 중 하나에 대응하는지 본다.
// 대응하지 않는 구절이 하나라도 있으면 그 답에는 확답 표시를 붙이지 않는다(‘일부 정보 확인’).
//   kind 대응: 구절의 대상(업무·회의록·완료율)을 처리한 하위 요청이 있어야 한다.
//   strict(하위 요청 명세 경로): 구절 안의 기간·상태 낱말이 그 하위 요청의 실행 근거(실행 조건 표시·답 첫 줄)에도 드러나야 한다.
// 기간 경계는 공유 업무 정의(calendarRange)만 쓴다.
import { calendarRange } from './assistant-work-definitions.mjs'

const kinds = [['rate', /완료율|달성률|진척률|비율/u], ['meeting', /회의록|회의(?!실)|미팅/u], ['work', /업무|할\s*일|작업/u]]
const boundary = /\s*(?:[,，]|(?<=\S)(?:이고|이며|이랑|랑|하고)\s|\s(?:그리고|및)\s|(?<=\S)(?:이면|면)\s|[?？!.](?:\s|$))\s*/u
const requestTail = /\s*(?:좀\s*)?(?:(?:알려|보여|정리해|조회해)\s*(?:줘|주세요|줄래)|(?:이야|인가요|이에요|예요|야))?[?？!.]*$/u
const periods = [['lastWeek', /지난\s*주|저번\s*주|전주/u, '지난주'], ['thisWeek', /이번\s*주|금주/u, '이번주'], ['nextWeek', /다음\s*주|차주/u, '다음주'],
  ['lastMonth', /지난\s*달|저번\s*달|전월/u, '지난달'], ['thisMonth', /이번\s*달|금월/u, '이번달'], ['today', /오늘/u, '오늘']]
// 상태 단서 → 실행 근거에 있어야 할 표시
const states = [
  ['open', /미\s*완료|남은|안\s*끝난/u, /미완료|남은|완료되지|진행\s*중.{0,3}대기/u],
  ['progress', /진행\s*중/u, /진행\s*중/u],
  ['waiting', /대기/u, /대기/u],
  ['done', /(?<!미\s?)완료(?!율)/u, /완료/u],
  ['overdue', /기한\s*(?:이\s*)?지난|마감\s*(?:이\s*)?지난|지연|밀린/u, /기한\s*(?:이\s*)?(?:지난|초과)|지연|지남/u],
  ['approved', /승인/u, /승인/u],
]
// 말 → 기간 낱말 키(독립 검증 신호가 요청의 옮겨 적은 기간 말과 구절을 맞출 때 쓴다)
export const periodKeys = text => periods.filter(([, re]) => re.test(String(text ?? ''))).map(([key]) => key)
const squash = text => String(text ?? '').replace(/\s+/gu, '')

// 질문 → 구절 목록. 대상이 없거나 둘 이상인 절은 검사하지 않는다(“회의록에 나온 업무”처럼 한 절이 두 대상을 엮는 경우).
export function phraseUnits(question) {
  return String(question ?? '').split(boundary).map(part => part.trim()).filter(Boolean).flatMap(part => {
    const found = kinds.filter(([, re]) => re.test(part)).map(([kind]) => kind)
    const kind = found.includes('rate') ? 'rate' : found.length === 1 ? found[0] : null
    if (!kind) return []
    const phrase = part.replace(requestTail, '').replace(/(회의록|업무|완료율)(?:은|는)(?=\s|$)/u, '$1').trim()
    return [{ phrase, kind, periods: periods.filter(([, re]) => re.test(part)).map(([key]) => key),
      states: kind === 'rate' ? [] : states.filter(([, cue]) => cue.test(part)).map(([key]) => key) }]
  })
}

// handled: [{ kind: 'work'|'meeting'|'rate', ok: 처리 성공 여부, evidence: 실행 조건 표시·답 첫 줄 }]
export function phraseCoverage(question, handled, { today = null, strict = false } = {}) {
  const units = phraseUnits(question)
  const fits = (unit, part) => {
    if (!part.ok || part.kind !== unit.kind) return false
    if (!strict) return true
    const evidence = squash(part.evidence)
    const periodOk = unit.periods.every(key => {
      const range = today && calendarRange(key, today)
      const label = periods.find(([k]) => k === key)[2]
      return evidence.includes(label) || Boolean(range && evidence.includes(range.start))
    })
    const stateOk = unit.states.every(key => states.find(([k]) => k === key)[2].test(part.evidence))
    return periodOk && stateOk
  }
  const uncovered = units.filter(unit => !handled.some(part => fits(unit, part))).map(unit => unit.phrase)
  return { units: units.length, uncovered }
}

// 실행한 기능 → 처리한 대상 종류(기본 경로용).
export const kindsOfTool = tool => ({ work: ['work'], risk: ['work'], workload: ['work'], schedule: ['work'], priority: ['work'],
  stats: ['rate', 'work'], meetings: ['meeting'], meetingSearch: ['meeting'], approvals: ['meeting'], meeting_count: ['meeting'],
  multi: ['work', 'meeting', 'rate'], briefing: ['work', 'meeting', 'rate'], report: ['work', 'meeting', 'rate'] })[tool] ?? null
