// 평가 전용 해석 결함 주입(P0-SPEC-SPLIT-01). 검증기가 해석기 없이도 원문 기준으로 보정하거나 확답을 막는지 실제 API 경로에서 잰다.
// 개발 서버(NODE_ENV=development|test)에서만 동작한다. 운영 빌드(production)에서는 헤더를 무시한다.
// 헤더 X-Assistant-Eval-Fault: 쉼표로 구분한 결함 목록. 실행 직전 검증(verifyCandidate) 바로 앞의 업무 Query Plan에만 적용한다.
//   status:open | status:all  — 해석이 상태를 넓힌 경우(J05: 진행 중 → 미완료)
//   period:drop | period:today — 해석이 기간을 빠뜨리거나 오늘 하루로 줄인 경우(C02)
// 권한·SQL 집계·독립 검산은 바꾸지 않는다. 결함이 있는 계획도 같은 검증과 실행을 거친다.
//   verifier:off — 실행 전 검증기의 보정·확인을 끄고 해석기 계획 그대로 실행한다(불필요한 보정 측정용: 해석기 계획이 이미 맞았는지 본다).
const FAULTS = new Set(['status:open', 'status:all', 'period:drop', 'period:today', 'verifier:off'])

export function evalFaults(request) {
  if (!['development', 'test'].includes(process.env.NODE_ENV)) return []
  const raw = request?.headers?.get?.('x-assistant-eval-fault')
  if (!raw) return []
  return String(raw).split(',').map(item => item.trim()).filter(item => FAULTS.has(item))
}

export function applyEvalFaults(filters, faults, today) {
  let f = { ...filters }
  for (const fault of faults) {
    if (fault === 'status:open') f = { ...f, status: 'open' }
    else if (fault === 'status:all') f = { ...f, status: 'all' }
    else if (fault === 'period:drop') f = { ...f, period: null }
    else if (fault === 'verifier:off') continue
    else if (fault === 'period:today') f = { ...f, period: { start: today, end: today, field: f.period?.field ?? 'due' } }
  }
  return f
}
