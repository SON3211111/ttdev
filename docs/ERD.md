# t&tech 데이터베이스

- [팀 접근](../backend-next/db/team-schema.sql)은 팀원, 세션과 일회용 초대를 저장한다. 세션과 초대 링크의 토큰은 해시로 저장한다.
- [팀 업무](../backend-next/db/team-work.sql)는 시작일·마감일, 등록자·현재 담당자, 상태와 원본 견적을 연결한다.
- [주간보고](../backend-next/db/team-reports.sql)는 팀·월요일·작성자·보고 종류를 키로 사용한다. 개인 보고를 제출하면 당시 완료·예정 업무를 함께 저장한다.
- [조직](../backend-next/db/db.mjs)의 `teams`는 이름·유형·근무지·정렬 순서를 저장한다. `team_users.team_id`는 소속 팀으로, 대표·본부장은 NULL이다. `managed_team_id`는 맡은 팀으로 일반 팀장과 겸임 본부장에게 적용한다. 팀당 한 명은 필터 고유 인덱스 `team_managed_once`, 대표·본부장 각 한 명은 `team_users_unique_title`로 보장한다. `is_admin`은 승인된 회사 관리 권한과 기존 관리자의 이전 상태를 표현한다.
- `team_org_history`는 변경 처리자·대상·시각·이전 값·새 값을 저장한다. 회의 결재는 `approved_by`와 `approved_at`에 기록한다.
- 팀 업무는 `team_id`(팀 업무) 또는 `personal_owner_id`(개인 업무) 중 하나만 가진다. 회의 보고서 키는 (`team_id`, 날짜, 종류)이고, 주간보고·초대도 `team_id`를 저장한다. 초대는 역할(LEAD·MEMBER)을 함께 저장한다.
- `job_titles`는 직급(코드·이름·순서·기본 여부)이고 `team_users.title`이 외래키로 가리킨다. 기본 직급의 코드는 이름을 바꿔도 대표·본부장·팀장·프로 그대로라 제약과 코드가 이 값으로 규칙을 검사한다.
- `work_categories`는 업무구분(코드·이름·색·묶음·순서)이고 `team_work.category`가 외래키로 가리킨다. `team_work.categories`는 고른 코드 전부를 쉼표로 이은 값이다. `team_users.can_manage_org`·`can_manage_work`(관리 메뉴)·`can_manage_team_work`(팀원 업무 수정·삭제)·`can_view_all_teams`·`can_view_all_meetings`·`can_view_all_reports`(다른 팀 업무·회의록·주간보고 조회)는 관리 메뉴 권한이다.
- `companies`는 회사 공용 업체(이름·전화·주소·메모·버전·작성자·수정자), `company_contacts`는 업체 담당자(순서·이름·직급·연락처·이메일)이다. `team_work.company`와는 외래키가 아니라 이름으로 이어지며, 이름을 바꾸면 서버가 업무도 함께 바꾼다.
- 조직 구조 이전의 단일 팀 데이터(사용자·팀 업무·회의·보고서·초대)는 마이그레이션에서 기술영업 1팀으로 옮긴다.

기존 설치에 남아 있는 개인 기록용 테이블은 그대로 보관된다. 새 데이터베이스에는 t&tech 테이블을 생성한다.
- `company_reports`는 주(`week_start`)마다 한 장인 종합 주간보고다. 작성자와 결재자(`approved_by`)는 `team_users`를 가리키고 `approved_at`이 있으면 결재된 것이다. 결재 권한은 `team_users.can_approve_reports`.
- `team_meetings.title`·`summary`는 회의 제목과 내용이다.
