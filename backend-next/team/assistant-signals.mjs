// 독립 검증 신호(v3, 경고 전용, 2026-12-07). 두 해석이 같은 방향으로 틀린 경우(Codex A3·A4 검토)를 잡기 위한 신호.
// 원칙: 질문 원문을 읽지만 조건을 만들거나 바꾸지 않고, 답을 거절하지도 않는다. 확정 실행 계획과 어긋나는 근거가 보이면 경고만 한다.
//  - 방향: 질문에서 부정(빼고·제외·말고)된 이름·검색어·팀이 계획의 포함 조건에 들어 있다(극성 검사 polarityCheck의 개체 충돌만, 상태 충돌은 제외)
//  - 누락: 질문의 요청 구절 중 대상(업무·회의록·완료율)을 처리한 요청이 하나도 없다(phraseCoverage, 대상 종류만)
import { negatedPhrases, polarityCheck } from './assistant-polarity.mjs'
import { periodKeys, phraseCoverage, phraseUnits } from './assistant-phrase-coverage.mjs'
import { calendarRange } from './assistant-work-definitions.mjs'
const key = text => String(text ?? '').replace(/\s+/gu, '').toLowerCase()

const ENTITY = new Set(['company', 'keyword', 'person', 'team'])
const KIND_OF_ACTION = { work: 'work', report: 'work', meeting: 'meeting' }
// 요청 구절만 본다: 배경 설명(‘~라고 했고’, ‘~는 아니에요’)은 조회 요청이 아니다. 요청 표현이 있는 구절만 누락 대상.
const REQUEST_CUE = /알려|보여|몇|뭐|무엇|어떤|있어|있나|있는지|볼래|볼게|줘|주세요|주실|주시|부탁|궁금|[?？]/u

// names: 등록 업체 이름(질문의 부정 구절에서 이름을 찾는 데만 쓴다)
export function directionDoubts(question, plans, { companies = [] } = {}) {
  const out = []
  const negated = negatedPhrases(question)
  for (const plan of plans) {
    const f = plan?.filters
    if (!f) continue
    for (const c of polarityCheck(question, { ...f, team: f.team === '우리팀' ? null : f.team }).conflicts) {
      if (ENTITY.has(c.type)) out.push(`‘${c.phrase}’라고 하셨는데 ‘${c.value}’을(를) 포함하는 조건으로 찾았어요. 조건이 맞는지 확인해 주세요.`)
    }
    // 반대 방향: 질문에서 뺀 업체가 제외 조건에 없고, 포함 업체로 범위를 좁히지도 않았으면 그 업체 업무가 결과에 섞인다
    if (!(f.companies ?? []).length) {
      for (const phrase of negated) for (const name of companies) {
        if (key(phrase).includes(key(name)) && !(f.excludeCompanies ?? []).includes(name)) out.push(`‘${phrase}’라고 하셨는데 ‘${name}’을(를) 제외 조건에 넣지 않았어요. 조건이 맞는지 확인해 주세요.`)
      }
    }
  }
  return [...new Set(out)]
}

// inherited(i): 요청 i가 이어받는 이전 실행 기간('시작~끝', period=previous일 때 비교용), today: 기준일
export function omissionDoubts(question, requests, { inherited = () => null, today = null } = {}) {
  const handled = requests.map(r => KIND_OF_ACTION[r.action]).filter(Boolean).map(kind => ({ kind, ok: true, evidence: '' }))
  const uncovered = phraseCoverage(question, handled).uncovered.filter(phrase => REQUEST_CUE.test(phrase))
  const out = uncovered.length ? [`요청하신 내용 중 ${uncovered.map(p => `‘${p}’`).join(', ')}에 대한 조회는 하지 않았어요. 따로 물어봐 주세요.`] : []
  // 같은 대상의 구절이 서로 다른 기간·상태를 따로 묻는데(예: 기간 A의 X 몇 건, 기간 B의 Y 몇 건) 그 조건을 처리한 요청이 없는 구절이 있으면 하나가 빠졌다.
  // 요청 수가 아니라 구절마다 맞는 요청이 있는지 본다(같은 요청을 두 번 내도 빠진 조건은 드러난다, Codex fix3 검토).
  const units = phraseUnits(question).filter(u => u.periods.length || u.states.length)
  for (const kind of ['work', 'meeting']) {
    const asked = [...new Map(units.filter(u => u.kind === kind).map(u => [JSON.stringify([u.periods, u.states]), u])).values()]
    if (asked.length < 2) continue
    // 구절마다 서로 다른 요청이 맞아야 한다(요청 하나가 두 구절을 채운 것으로 치지 않는다, Codex A6 검토). 작은 이분 대응.
    const made = requests.map((r, i) => ({ r, i })).filter(({ r }) => KIND_OF_ACTION[r.action] === kind)
    const fits = asked.map(unit => made.filter(({ r, i }) => unitFits(unit, r, kind, inherited(i), today)).map(({ i }) => i))
    const taken = new Map()
    const assign = (u, seen) => fits[u].some(i => { if (seen.has(i)) return false; seen.add(i); if (!taken.has(i) || assign(taken.get(i), seen)) { taken.set(i, u); return true } return false })
    const missing = asked.filter((_, u) => !assign(u, new Set()))
    if (missing.length) out.push(`질문의 ${missing.map(u => `‘${u.phrase}’`).join(', ')}에 맞는 조회가 없어요. 빠진 조건이 있는지 확인해 주세요.`)
  }
  return out
}

// 구절의 기간·상태 낱말이 요청에 그대로 담겼는가(요청을 고치지 않고 대조만 한다). 이전 기간 잇기(previous)는 이어받은 실제 기간으로 비교한다(모르면 맞는 것으로).
const TOKEN_KEY = { today: 'today', this_week: 'thisWeek', last_week: 'lastWeek', next_week: 'nextWeek', this_month: 'thisMonth', last_month: 'lastMonth' }
const STATE_FITS = { open: r => r.status === 'open' || r.overdue, progress: r => r.status === 'progress', waiting: r => r.status === 'waiting', done: r => r.status === 'done', overdue: r => Boolean(r.overdue) }
function unitFits(unit, r, kind, inheritedRange = null, today = null) {
  // 이전 기간 잇기: 이어받은 실제 기간이 구절의 기간과 같은지 본다(모르면 맞는 것으로)
  if (unit.periods.length && r.period === 'previous' && inheritedRange && today) {
    const [start, end] = String(inheritedRange).split('~')
    if (!unit.periods.some(key => { const range = calendarRange(key, today); return range && range.start === start && range.end === end })) return false
  }
  if (unit.periods.length && r.period !== 'previous') {
    const said = new Set([TOKEN_KEY[r.period], ...periodKeys(r.period_text)].filter(Boolean))
    if (!unit.periods.some(p => said.has(p))) return false
  }
  if (kind !== 'work') return true
  return unit.states.every(state => STATE_FITS[state]?.(r) ?? true)
}
