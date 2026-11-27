# V1 / PHASE 1-A-3 — 회의·결재 건수 연결 후보 (2026-11-26)

## 변경 범위
- 기존 assistant() 핸들러에 기본 OFF인 `ASSISTANT_MEETING_COUNT_V1=true` 경로를 추가한다. 인증 및 API route 파일은 그대로 유지한다.
- `assistant-meeting-count.mjs`: 기존 날짜/팀/표현 파서 및 Query Plan 검증 재사용, 제한된 슬롯 조합 문법. 입력 전체가 지원 문법에 맞을 때만 신규 경로를 선택한다. 복합/후속/키워드/요약/팀 약칭 등은 기존 경로에 남긴다. 신규 경로에서 선택된 권한 오류/DB 오류는 fallback하지 않는다.
- 집계 대상은 저장된 회의록 행이며 회의일 기준이다. 실제 참석 횟수/예정/승인 처리일 기준이 아니다. 기간 생략 시 전체 기록 기간. 기본 범위는 계정의 열람 가능 범위, 명시 전사는 관리자만. 명시 팀은 정확한 팀명 또는 우리팀. 결재 상태는 명시해야 하며 날짜 오류는 지원 문법 내에서 되묻는다. 숫자 LLM 생성 없음. 집계 응답은 기존 kind/answer/criteria/sources 계약 사용; 가짜 출처 없이 sources 빈 배열.
- 신규 경로 판별: `X-Assistant-Intent: count_meetings` / `count_approvals`, `Server-Timing: meeting_count`, outcome answered/permission/unavailable/clarify.

## 검증 결과와 제한
- 실제 파일 직접 실행: 새 parser/실행 테스트 49/49, 기존 도구 18/18 (총 67/67). 실제 assistant 핸들러 모의 테스트 6/6 (임시 mssql 타입 shim 사용). shim은 배포 파일에 없음.
- 동일 Node 22.16.0 + 임시 타입 shim 환경에서 기존 원본 175개 중 167 pass/6 fail/2 TODO, 변경본 230개 중 222 pass/6 fail/2 TODO. 실패 6개는 동일한 기존 RegExp.escape 미지원 오류. 실제 mssql 패키지 없는 환경이라 전체 정식 검증은 사용자 PC에서 실행 필요. Docker의 Node 22에서도 기존 런타임 호환성을 확인할 것. 이번 패키지에서 기존 호환성 코드는 수정하지 않는다.
- 실제 로그인/DB/Next.js 빌드/데모 API 검증은 아직 하지 않았다. 기존 DB probe 18/18은 이전 사용자 실행 결과이며 이번 통합 결과가 아니다.

## 적용 및 다음 단계
1. apply.ps1은 원본 SHA256 검증 후 기존 파일 1개 백업·교체, 신규 파일 4개 추가만 수행. Docker/DB/Git 변경 없음. 동일 파일이 존재하면 중단한다.
2. backend-next에서 `npm.cmd test` (기대: 230 tests, 228 pass/0 fail/2 TODO; 환경에 따라 결과 확인), `node team/assistant-meeting-db-probe.mjs` 실행. 로그 확인 전 데모 재배포 금지.
3. 사용자 승인 및 현재 데모 설정 확인 후 별도 빌드와 데모 컨테이너에서만 flag 활성화. 실제 관리자/일반 사용자 로그인으로 독립 DB 정답 비교 및 회귀 테스트.
4. E2E 통과 이후 docs/HANDOFF.md 및 AI_HANDOFF 갱신. 기존 HANDOFF는 이번 후보 패키지에서 덮어쓰지 않는다.
