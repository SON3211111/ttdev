// AI 비서 켜기·끄기(2026-12-14). 서버 환경변수 TEAM_ASSISTANT=off이면 비서를 끈다(기본은 켜짐).
// 꺼져 있으면 화면은 비서 버튼·페이지를 숨기고(세션 응답의 assistant: false), 서버는 비서 요청을 503 ASSISTANT_OFF로 거절한다.
// 아침 브리핑(GET assistant/briefing)은 AI가 아닌 업무 조회라 꺼도 동작한다. 다시 켜려면 값을 지우거나 on으로 바꾸고 백엔드를 재시작한다.
export function assistantEnabled(env = process.env) {
  return String(env.TEAM_ASSISTANT ?? '').trim().toLowerCase() !== 'off'
}
