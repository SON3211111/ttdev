// 요청 분석 조정 모듈(로드맵 4단계, 2026-12-02). 검증 쪽 요청 분석(analyzeRequest)과 해석 쪽 하위 요청 분해(explicitWorkRequests)를
// 한 요청 객체로 묶고, 실행 전 검사(checkCandidate)를 한다. 두 쪽 코드를 모두 부르는 곳은 이 모듈과 team-assistant.mjs뿐이다.
// 해석 쪽(explicitWorkRequests)은 검증 쪽 판독 결과를 코드가 아닌 데이터(excluded·remainder·includedCompanies)로만 받는다.
import { analyzeRequest, verifyCandidate } from './assistant-agent.mjs'
import { explicitWorkRequests, verifyWorkRequests } from './assistant-work-requests.mjs'

// 검증 쪽 요청 분석 위에 하위 요청 분해를 붙인다. team-assistant.mjs가 쓰는 요청 객체의 모양은 그대로다.
export function analyzeWorkRequests(question, options = {}) {
  const request = analyzeRequest(question, options)
  return { ...request, workRequests: explicitWorkRequests(request.question, { today: options.today, viewerName: options.viewerName, companies: options.companies ?? [],
    includedCompanies: request.includedCompanies, excluded: request.excluded, remainder: request.remainder, previous: options.previous }) }
}

// 실행 전 검사: 하위 요청 분해와 실행 계획이 어긋나면 확인을 받고(REQUEST_COVERAGE), 아니면 검증기(verifyCandidate)의 원문 대조를 따른다.
export function checkCandidate(request, candidate) {
  if (request.workRequests?.length && verifyWorkRequests(request.workRequests, candidate.tool === 'work' && candidate.plan ? [candidate.plan] : []).length) {
    return { status: 'CLARIFY', issues: [{ code: 'REQUEST_COVERAGE', detail: '실행 계획이 요청한 모든 결과와 조건을 충족하지 않습니다.' }], repair: null, ask: null }
  }
  return verifyCandidate(request, candidate)
}

export { verifyWorkRequests }
