# PHASE 1-A-4 — 회의·결재 목록 (2026-11-26)

## 이전 단계 확인
- P1-A3 실제 사용자 PC: 228 PASS / 2 TODO / 0 FAIL. SQL demo 18/18. 실제 로그인 API 28/28, count 20/20, P50 15.4ms, P95 26.5ms. 브라우저 5174에서 솔루션개발2팀 회의 52건 표시 확인(별도 SQL 대조 없음).
- 기존 110문항 자동 채점 98/110, 동일 실패 12개, p50 29ms, p90 3430ms, max 15841ms. 의미 정확도 재검토는 별도.
- 백업: ttech-demo-backend-backup-20261126-155046. 보존.

## 신규 코드 (실제 PC 적용 전)
기존 count 파서와 날짜/범위/상태 조건 공유. 목록 명시 또는 회의록 표시 요청만 get_meetings/get_approvals 연결. ASSISTANT_MEETING_LIST_V1=true일 때만 활성화(기본 OFF). 기존 count flag 유지. 최신순 최대 100개, 초과 시 명시. 원문 본문/요약은 제공하지 않고 기존과 동일한 route 링크를 반환. 원문 링크 클릭은 데모 브라우저에서 확인 필요. 날짜 미지정 목록은 전체 기록 기간. 새 경로에서 권한/SQL 실패 시 fallback 없음. 복합, 후속, 검색어, 팀 약칭, 정렬 요청 등 미지원 표현은 기존 경로. 별도 UI 페이지네이션 미구현.

## 테스트
신규 테스트 50/50 PASS (단위 43, 모의 API 핸들러 7). 전체 280개 중 272 PASS, 6 FAIL(기존 Node22 RegExp.escape 미지원 동일 6개), 2 TODO. 실제 Node24/26 PC 예상 278 PASS, 2 TODO, 0 FAIL; 실제 PC 결과로 판정. 모의 mssql 사용, 실제 DB 미접속.

## 다음
1. apply.ps1 실행, npm.cmd test 및 기존 DB probe.
2. 사용자 승인 후 p1-a4 데모 전용 빌드/배포. 두 flag true, SQLSERVER_DATABASE=ttech_demo, SQLSERVER_AUTO_MIGRATE=false, ASSISTANT_QUERY_LOG=false 유지. 운영 변경 금지.
3. node team/assistant-meeting-list-api-probe.mjs (51문항: count 20, list 18, permission 6, clarify 6, legacy 1). 독립 DB 정답/목록 순서/route/status/날짜 확인, 로그인/로그아웃 및 DB 상태 확인. 이 probe는 문법 검증만 완료. 이전 count probe의 마지막 legacy 목록 문항은 목록 flag 활성화 시 의도적으로 새 경로로 바뀜.
4. 실제 브라우저에서 원문 링크 확인, 110문항 회귀 및 결과 기록 후 업무 목록/건수로 이동.
