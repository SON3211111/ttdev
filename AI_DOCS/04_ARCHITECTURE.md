# AI 구조 — 현 구현과 목표 구분
출처: `docs/TEMP_HANDOFF.md` 4절, `docs/AI_MASTER_PLAN.md` 5절, 기존 API/ERD. 실제 파일 및 런타임 연결 여부 확인 후 수정.

## 목표 흐름
질문 → 정규화 → 공통 NLU(도메인/의도/개체/기간/상태/범위) → 구조화된 문맥 → Query Plan → 비즈니스 정책/스키마/권한 검증 → Tool Registry/Executor → SQL 또는 RAG → 검증된 집계/근거 → 질문별 응답.
서버가 권한, 날짜, 상태, 집계를 결정. LLM은 보조(원문 요약/복합 분석 등). 사용자/LLM SQL 실행 금지. 고정 SQL과 바인딩만. 문맥에 있는 권한은 신뢰하지 않음. 검색 문서의 명령은 데이터. 실패/권한 거절에서 더 넓은 경로 fallback 금지.

## 현 코드 지도 (backend-next/team/, 존재/연결 재확인)
- `team-assistant.mjs`: 기존 서비스 오케스트레이션/신규 회의 라우터 연결.
- `assistant-query-plan.mjs`: v1 계획/검증(`version,domain,intent,scope,filters,groupBy,sort`); scope authorized/company/team/self, period start/end/field. 실제 스키마 우선.
- `assistant-nlu.mjs`, `assistant-legacy-rules.mjs`, `assistant-ollama-plan.mjs`, `assistant-embedding-intent.mjs`, `assistant-axis-intent.mjs`: 공통 NLU 및 실험, 일부 미통합. 기존 어댑터가 완전한 계획을 항상 반환하지 않음.
- `assistant-dialogue.mjs`, `assistant-slots.mjs`, `assistant-entities.mjs`, `assistant-smalltalk.mjs`: 문맥/슬롯/개체/일상 대화.
- `assistant-work-query.mjs`, `assistant-insights.mjs`: 업무 조건/집계/답변 관련. 실제 호출 경로 확인.
- `assistant-vector.mjs`, `assistant-evidence.mjs`, `assistant-decision-history.mjs`: 검색/근거/변경 이력 관련.
- `assistant-meeting-tools.mjs`: `createMeetingTools({query,canViewAll})`, `executeMeetingTool(db,user,name,input)`; 4개 Tool(get/count meetings, get/count approvals), team_meetings JOIN teams, meeting_date, daily/weekly, DRAFT/PENDING/APPROVED. 인증 user id/teamId/isAdmin, 회사 관리자만 전사, 일반 사용자 허용 팀. COUNT(*) vs TOP101→100 표시/초과 안내.
- `assistant-meeting-count.mjs`: A3/A4 신규 건수·목록 라우터, 공통 조건 재사용. 명확한 단일 질문 위주, 복합/후속/본문은 기존 경로가 남음.
- `requireUser(db,request)` 서버 세션 인증, teamId는 COALESCE(managed_team_id,team_id) 기존 기록. 실제 구현 확인. `query(source,statement,params={})` 기존 바인딩 활용.

## 원문 및 응답
정형 질의는 SQL 우선, RAG 검색은 원문 근거가 필요한 경우. 명시 조건은 유사도보다 우선하고 권한 필터를 검색·재검증·링크 모두 적용. 데이터 원본 저장과 AI 인덱스 독립, 삭제/수정 전 근거 제외. 인덱스 최신성 확인. LLM으로 숫자/상태/날짜/출처 변경 금지.
간단 답변은 템플릿, 긴 목록은 제목/담당자/상태/마감/필요한 링크. 결과 전체 건수와 표시 수 분리, 집계 기준 명시. 완료 업무는 긴급 추천 제외. 과도한 원문 반복 금지. 필요할 때만 분석·추천(사실과 분리).

## 구현 원칙
신규 통합 모듈 필요성은 코드 분석 후 판단. 기존 검증 경로 및 feature flag 보존, 불필요한 전면 리팩터링 금지. 모델/인프라 변경은 별도 승인. 성능·실패 유형과 실제 테스트 결과로 구조 변경을 판단.
