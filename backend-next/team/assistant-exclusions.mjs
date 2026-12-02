// 제외(부정) 절 파서. 검증 쪽 전용(assistant-agent.mjs의 analyzeRequest·assistant-polarity.mjs·assistant-requirements.mjs).
// 의존성이 없는 모듈로 둬서 agent ↔ polarity ↔ requirements 사이의 순환 import를 없앴다.
// 해석 쪽(assistant-frame.mjs·assistant-work-query.mjs)은 이 파서를 쓰지 않는다(경계는 assistant-work-definitions.mjs 머리말).

const josa = /(?:을|를|은|는|이|가|와|과|랑|이랑|하고|도|만|의|에|로|으로|까지|부터|및)$/u
export const stripJosa = word => String(word ?? '').replace(josa, '')

// ── 1) 제외(부정) 절: "<대상>(을/는) 제외하고·빼고·말고·제외하면·아닌·외에" ──
// 모든 조건 종류(업체·검색어·담당자·상태·기간·기한)에 같은 연산자를 쓴다. 극성 검사는 assistant-polarity.mjs.
// 대상 구는 앞쪽의 가장 가까운 절 경계(“중”, “에서”, 쉼표, 문장 시작) 뒤부터 연산자 앞까지다.
const exclusionOperator = /\s*(?:은|는|을|를|이|가|도)?\s*(?:제외(?:하고|하면|한|해서|해|하여|시키고)?|빼고|빼면|빼서|빼줘|뺀|빼|말고|필요\s*없(?:어(?:요)?|습니다|는|고)|아닌|아니고|아니라|외(?:에|의)?(?!도)|이외(?:의|에)?)(?=$|[\s?!.,]|하고|하면|한)/gu
// 조회 동사 + 연결 어미(“만 보되”, “조회하면서”, “만 보고”)도 절 경계다: 그 앞은 포함 대상, 뒤가 제외 대상이다.
const clauseBoundary = /(?:\s중(?:에서|에)?\s|가운데\s|에서\s|,\s*|\.\s*|\s그리고\s|(?:싶은데|싶지만|싶고|하되)\s+|(?:보|찾|조회하|확인하)(?:되|면서|며)\s+|만\s*(?:보|찾|조회하|확인하)고\s+)/gu
export function exclusionClauses(question) {
  const text = String(question ?? '')
  const clauses = []
  for (const match of text.matchAll(exclusionOperator)) {
    const before = text.slice(0, match.index)
    let start = 0
    for (const boundary of before.matchAll(clauseBoundary)) start = boundary.index + boundary[0].length
    const phrase = before.slice(start).trim()
    if (phrase) clauses.push({ phrase, start, end: match.index + match[0].length })
  }
  return clauses
}
// 제외 절을 뺀 나머지(범위·포함 조건 판단용). "회사 공개 업무는 제외하고"의 '회사'가 회사 전체 요청으로 읽히지 않게 한다.
export function withoutExclusions(question) {
  let text = String(question ?? '')
  for (const clause of exclusionClauses(text).reverse()) text = text.slice(0, clause.start) + ' ' + text.slice(clause.end)
  return text.replace(/\s+/gu, ' ').trim()
}
