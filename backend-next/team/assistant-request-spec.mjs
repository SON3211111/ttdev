// 하위 요청 명세(로드맵 4단계, 2026-12-02, 해석 쪽).
// 한 문장을 스스로 완결된 하위 요청으로 나누고, 하위 요청마다 자기 조건(팀·상태·업체·기간과 그 기간이 걸리는 대상)을 갖게 한다.
// 나누는 규칙은 자주 나오는 네 형태만 둔다. 새 표현 규칙을 늘리지 않는다.
//   independent  업무 + 회의록을 한 문장에(“미완료 업무 몇 건이고 지난주 회의록은 몇 건이야?”)
//   sequential   가장 오래 지연된 업무 → 그 업무 담당자의 다른 업무
//   conditional  완료율 기준 분기(“완료율이 80% 미만이면 A, 80% 이상이면 B”)
//   action       실행 요청 + 조회(“…완료 처리하고 건수 알려줘”): 실행은 하지 않고 조회만 한다
// 못 나누면 null을 돌려준다(기존 경로가 처리하고, 처리 못 한 구절은 검증 쪽 구절 대응 검사가 ‘일부 정보 확인’으로 낮춘다).
// LLM을 붙이면 이 반환 형태(명세)를 LLM이 채우고, 실행·검사(team-assistant의 answerRequestSpec, assistant-phrase-coverage)는 그대로 쓴다.
import { extractConditions, periodLabel } from './assistant-work-query.mjs'
import { statusSlot } from './assistant-slots.mjs'

const workNoun = /업무|할\s*일/u
const meetingNoun = /회의록|회의(?!실)/u
const join = /(?:이고|이며|이랑|랑|하고|그리고|및|,)\s*/gu
const requestVerb = /(?:알려|보여|정리해|조회해)\s*(?:줘|주세요|줄래)/u
const tidy = text => String(text ?? '').replace(/\s+/gu, ' ').trim()
const teamText = team => team === '우리팀' ? '우리 팀' : team

// 하위 요청의 조건 소유를 기록한다(표시·검사용). 실행은 하위 요청 문장(text)을 기존 해석·실행 경로에 그대로 넣어 한다.
function owns(text, today, target) {
  const c = extractConditions(text, { today })
  return { target, team: c.team ?? null, period: c.period ?? null, periodLabel: c.period ? periodLabel(c.period) ?? c.period : null,
    status: target === 'rate' ? null : statusSlot(text) ?? null }
}

// 공유 조건: 팀은 문장 안에서 하나만 나오면 그 팀을 팀이 없는 하위 요청에도 적용한다(기간·상태는 공유하지 않는다: 자기 절에만 걸린다).
function shareTeam(parts, today) {
  const teams = [...new Set(parts.map(part => extractConditions(part.text, { today }).team).filter(Boolean))]
  if (teams.length !== 1) return parts
  return parts.map(part => extractConditions(part.text, { today }).team ? part : { ...part, text: `${teamText(teams[0])} ${part.text}`, sharedTeam: teams[0] })
}

function finish(relation, parts, today, extra = {}) {
  const shared = shareTeam(parts, today)
  return { relation, ...extra, parts: shared.map((part, i) => ({ id: `p${i + 1}`, ...part, owns: owns(part.text, today, part.target) })) }
}

// 독립: 업무 절과 회의록 절이 접속어 하나로 이어진 문장. 두 절이 각자 한 종류의 대상만 가질 때만 나눈다.
function independent(text, today) {
  const w = text.search(workNoun), m = text.search(meetingNoun)
  if (w < 0 || m < 0) return null
  const [first, second] = w < m ? ['work', 'meeting'] : ['meeting', 'work']
  const lo = Math.min(w, m), hi = Math.max(w, m)
  const joins = [...text.slice(lo, hi).matchAll(join)]
  if (joins.length !== 1) return null
  const cut = lo + joins[0].index
  const left = tidy(text.slice(0, cut)), right = tidy(text.slice(cut + joins[0][0].length))
  const nounOf = { work: workNoun, meeting: meetingNoun }
  if (!left || !right || nounOf[second].test(left) || nounOf[first].test(right)) return null
  // 앞 절에 요청 끝맺음이 없으면 뒤 절의 끝맺음을 붙인다(“…건수랑 … 건수 알려줘”).
  const tail = right.match(/(?:알려|보여|정리해|조회해)\s*(?:줘|주세요|줄래)[.?？!]*$/u)?.[0]
  const leftText = tail && !requestVerb.test(left) ? `${left} ${tail}` : left
  return finish('independent', [{ target: first, text: tidy(leftText) }, { target: second, text: right }], today)
}

// 순차: “(팀) 가장 오래 지연된 업무(의) 담당자(의|가 맡은) 다른 (상태) 업무”
const sequentialPattern = /^(.*?)(?:에서\s*)?(?:가장|제일)\s*(?:오래|많이|길게)\s*(?:지연된|밀린|늦어진|기한이?\s*지난|마감이?\s*지난)\s*업무(?:의)?\s*담당자(?:의|가\s*맡은|가\s*가진|한테\s*있는)?\s*다른\s*(.*?)업무/u
function sequential(text, today) {
  const m = text.match(sequentialPattern)
  if (!m) return null
  const scope = tidy(m[1].replace(/에서$/u, ''))
  const state = tidy(m[2])
  const status = state ? statusSlot(`${state} 업무`) : 'open'
  if (state && !status) return null
  return finish('sequential', [
    { target: 'mostOverdue', text: tidy(`${scope} 가장 오래 지연된 업무`) },
    { target: 'assigneeOther', text: tidy(`${scope} 그 담당자의 다른 ${state || '미완료'} 업무`), dependsOn: 'p1', status: status ?? 'open' },
  ], today)
}

// 조건부: “(범위) 완료율이 N% 미만이면 A, N% 이상이면 B” / “… 아니면 B”. 두 분기의 기준이 서로 맞물리지 않으면 나누지 않는다.
const ops = { 미만: '<', 이하: '<=', 이상: '>=', 초과: '>', 넘으면: '>', '안 되면': '<', 안되면: '<' }
const complement = { '<': '>=', '<=': '>', '>=': '<', '>': '<=' }
const conditionHead = /^(.*?)완료율(?:이|은)?\s*(\d+(?:\.\d+)?)\s*%\s*(미만|이하|이상|초과|넘으면|안\s*되면)(?:이면|면)?\s*[,，]?\s*/u
const elseHead = /[,，]?\s*(?:(\d+(?:\.\d+)?)\s*%\s*(미만|이하|이상|초과|넘으면|안\s*되면)(?:이면|면)?|아니면|그렇지\s*않으면|그\s*외(?:에는|엔)?)\s*[,，]?\s*/u
function conditional(text, today) {
  const head = text.match(conditionHead)
  if (!head) return null
  const rest = text.slice(head[0].length)
  const other = rest.match(elseHead)
  if (!other || !other.index) return null
  const op = ops[head[3].replace(/\s+/gu, ' ')]
  const threshold = Number(head[2])
  const otherOp = other[2] ? ops[other[2].replace(/\s+/gu, ' ')] : complement[op]
  const otherThreshold = other[1] ? Number(other[1]) : threshold
  const scope = tidy(head[1])
  const tail = rest.match(/(?:알려|보여|정리해|조회해)\s*(?:줘|주세요|줄래)[.?？!]*$/u)?.[0] ?? ''
  const thenText = tidy(rest.slice(0, other.index)), elseText = tidy(rest.slice(other.index + other[0].length))
  if (!thenText || !elseText) return null
  // 두 분기가 겹치거나 비는 경우(80% 미만 / 90% 이상)는 분기를 정할 수 없는 조건으로 표시한다(실행 쪽이 분기를 고르지 않는다).
  const exhaustive = otherThreshold === threshold && otherOp === complement[op]
  const withTail = part => (tail && !requestVerb.test(part) ? `${part} ${tail}` : part)
  return finish('conditional', [
    { target: 'rate', text: tidy(`${scope} 완료율`) },
    { target: 'branch', branch: 'then', text: tidy(`${scope} ${withTail(thenText)}`) },
    { target: 'branch', branch: 'else', text: tidy(`${scope} ${elseText}`) },
  ], today, { condition: { metric: 'completionRate', op, threshold, otherOp, otherThreshold, exhaustive } })
}

// 실행 + 조회: “(대상)을 완료 처리하고 (대상) 건수도 알려줘”. 실행 동사는 처리하지 않고, 조회 부분만 대상과 합쳐 실행한다.
const actionPattern = /^(.*?)(?:을|를)?\s*(완료\s*처리|완료로\s*(?:바꾸|변경)|삭제|수정|변경|등록|배정|승인|반려|이동|보관|종료\s*처리)\s*(?:해\s*주고|해주고|하고|한\s*(?:뒤|다음|후)(?:에)?|해서)\s+(.+)$|^(.*?)(?:을|를)?\s*(지우|옮기)고\s+(.+)$/u
const lookupCue = /건수|몇\s*(?:건|개)|목록|보여|알려|조회|확인/u
function action(text, today) {
  const m = text.match(actionPattern)
  if (!m) return null
  const object = tidy(m[1] ?? m[4]), verb = tidy(m[2] ?? `${m[5]}기`), rest = tidy(m[3] ?? m[6])
  if (!object || !lookupCue.test(rest)) return null
  const lookup = tidy(`${object} ${rest.replace(/(?:^|\s)(?:그|해당|대상|처리할|처리한)\s*(?=\S)/gu, ' ').replace(/(건수|목록|업무)도/u, '$1')}`)
  return finish('action', [{ target: 'lookup', text: lookup }], today, { action: { verb, object } })
}

export function requestSpec(question, today) {
  const text = tidy(question)
  if (!text || text.length > 300) return null
  return action(text, today) ?? conditional(text, today) ?? sequential(text, today) ?? independent(text, today)
}
