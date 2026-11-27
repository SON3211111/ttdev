# PHASE 1A — 회의·결재 Tool 계약

## 분석 근거
기존 ttech-ai-analysis.zip의 assistant-insights.mjs(readMeetings/readApprovals), team-assistant.mjs(assistantSourceRows, assignedWork, aggregateWork, headcountResult, readWeeklyReport, findSources), assistant-decision-history.mjs(readDecisionHistory), assistant-smalltalk.mjs와 기존 assistant-query-plan.mjs를 확인했다.

- readMeetings는 TOP 5/30 목록 조회 후 rows.length를 표시하므로 전체 건수 전용 도구로 사용할 수 없다.
- readApprovals는 자연어를 다시 파싱하고 DRAFT 또는 PENDING을 선택한다. 구조화된 승인 완료 조건을 명시적으로 처리할 새 경로가 필요하다.
- readOrg는 구조화 target을 받지만 결과가 자연어 답변 중심이다.
- assignedWork, aggregateWork, headcountResult, readWeeklyReport, findSources는 team-assistant.mjs 내부 함수다. 기존 라우터 전체를 도구처럼 재호출하지 않는다.

## 설치
assistant-meeting-tools.mjs 및 assistant-meeting-tools.test.mjs를 D:\dev\backend-next\team 에 추가. 기존 파일 변경 없음. assistant-query-plan.mjs 필요.

```
node --test team/assistant-meeting-tools.test.mjs
npm.cmd test
```

## 도구
get_meetings / count_meetings / get_approvals / count_approvals.
createMeetingTools({query, canViewAll})는 신뢰 가능한 서버 함수만 받는다. execute(db,user,name,plan)의 user는 서버에서 인증한 객체여야 한다. 모델이나 요청 body로 사용자 객체를 받으면 안 된다. 실제 query/auth 모듈 연결 및 재인증은 아직 수행하지 않았다.

- 기존 Query Plan v1 검증 재사용. 지원하지 않는 필터, 개인 범위, 그룹, 정렬은 거부. 결재 도구는 상태 필수.
- authorized는 열람 범위, company는 전사 권한 필요, team은 정확한 팀명 또는 우리팀만 허용. 약칭/그룹 매칭은 후속 단계. 접근 불가 및 찾지 못한 팀의 존재를 노출하지 않는다.
- 기간 null은 제한 없음(기존 최근 회의 기본값과 다름). 상대 날짜 및 기본 기간 결정은 오케스트레이터의 책임. 명시한 한쪽 또는 양쪽 날짜 적용.
- list는 최대 100개 메타데이터만 반환(truncated 명시). 본문 요약/검색 미지원. count는 COUNT(*)이며 목록 수와 독립. 목록/집계를 다른 시점에 실행하면 실제 데이터 변경으로 값이 달라질 수 있다.
- SQL은 고정 템플릿과 바인딩 파라미터. 정렬은 허용값만 사용. 기존 team_meetings/teams 스키마 기반. 원본을 수정하지 않는다.

## 다음 검증
현재 검증은 원본 Query Plan을 사용한 모의 DB 테스트 18개. 실제 SQL Server 문법/타입, canViewAll 반환 형식, 실제 데이터 및 접근 권한은 미검증. 실제 연결 전 db/db.mjs와 team/team-auth.mjs를 확인하고 데모 DB만 대상으로 읽기 전용 실제 검증 필요. 운영 DB 및 컨테이너 설정 변경 없음.
