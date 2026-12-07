// 독립 검증 신호(v3, 경고 전용, 2026-12-07). 두 해석이 같은 방향으로 틀린 경우(Codex A3·A4 검토)를 잡기 위한 신호.
// 원칙: 질문 원문을 읽지만 조건을 만들거나 바꾸지 않고, 답을 거절하지도 않는다. 확정 실행 계획과 어긋나는 근거가 보이면 경고만 한다.
//  - 방향: 질문에서 부정(빼고·제외·말고)된 이름·검색어·팀이 계획의 포함 조건에 들어 있다(극성 검사 polarityCheck의 개체 충돌만, 상태 충돌은 제외)
//  - 누락: 질문의 요청 구절 중 대상(업무·회의록·완료율)을 처리한 요청이 하나도 없다(phraseCoverage, 대상 종류만)
import { polarityCheck } from './assistant-polarity.mjs'
import { phraseCoverage } from './assistant-phrase-coverage.mjs'

const ENTITY = new Set(['company', 'keyword', 'person', 'team'])
const KIND_OF_ACTION = { work: 'work', report: 'work', meeting: 'meeting' }
// 요청 구절만 본다: 배경 설명(‘~라고 했고’, ‘~는 아니에요’)은 조회 요청이 아니다. 요청 표현이 있는 구절만 누락 대상.
const REQUEST_CUE = /알려|보여|몇|뭐|무엇|어떤|있어|있나|있는지|볼래|볼게|줘|주세요|주실|주시|부탁|궁금|[?？]/u

export function directionDoubts(question, plans) {
  const out = []
  for (const plan of plans) {
    const f = plan?.filters
    if (!f) continue
    for (const c of polarityCheck(question, { ...f, team: f.team === '우리팀' ? null : f.team }).conflicts) {
      if (ENTITY.has(c.type)) out.push(`‘${c.phrase}’라고 하셨는데 ‘${c.value}’을(를) 포함하는 조건으로 찾았어요. 조건이 맞는지 확인해 주세요.`)
    }
  }
  return [...new Set(out)]
}

export function omissionDoubts(question, requests) {
  const handled = requests.map(r => KIND_OF_ACTION[r.action]).filter(Boolean).map(kind => ({ kind, ok: true, evidence: '' }))
  const uncovered = phraseCoverage(question, handled).uncovered.filter(phrase => REQUEST_CUE.test(phrase))
  return uncovered.length ? [`요청하신 내용 중 ${uncovered.map(p => `‘${p}’`).join(', ')}에 대한 조회는 하지 않았어요. 따로 물어봐 주세요.`] : []
}
