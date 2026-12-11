// 서버 보조 규칙 스위치(2026-12-11, 사용자 결정: 모델이 할 수 있는 건 모델이, 안 되면 서버가).
// 질문 원문을 읽고 모델 요청을 바꾸는 서버 규칙을 하나씩 끌 수 있게 하고, 켜져 있을 때 실제로 요청을 바꿨는지(=모델이 못 한 것)를 기록한다.
// e4 학습 뒤 규칙을 끄고 측정해 모델이 해내면 규칙을 지우고, 못 하면 서버에 남긴다.
// 끄기: ASSISTANT_ASSIST_OFF=team-ground,scope-default (쉼표로 여럿, all = 전부). 기록: 응답 헤더 X-Assistant-Server-Assists.
// 서버 몫으로 남기는 것(날짜 계산·이름 표준화·근거 확인·권한·화면 버튼)은 여기 넣지 않는다.
export const SERVER_ASSISTS = {
  'team-ground': '질문에 나온 등록 부서 이름으로, 모델이 비운 부서 칸을 채움(groundTeams)',
  'scope-default': '회사·전체 같은 말 없이 고른 회사 전체 범위를 우리 팀으로(scopeDefault)',
  'soon-due': '‘곧 마감’을 미완료 · 7일 안 마감으로(soonDefault)',
  'follow-up-period': '‘그럼·거기’로 시작하는 회의록·업무보고 후속에 앞 기간을 이음(canonicalPeriod FOLLOW_UP_CUE)',
  'per-team': '‘부서별·팀별 인원’을 부서 목록으로(orgCall perTeamCue)',
  'include-zero': '‘0건도 넣어서’를 0건 줄 포함으로(includeZero)',
  'action-guard': '등록·수정·삭제·승인 요청을 모델 판단과 상관없이 막음(actionRequest)',
  'forecast-guard': '예측·전망 요청을 모델 판단과 상관없이 막음(forecastRequest)',
}
export function assistOn(id) {
  const off = String(process.env.ASSISTANT_ASSIST_OFF ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return !off.includes('all') && !off.includes(id)
}
