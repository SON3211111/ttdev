# 라벨 검수 표본 (학습 분할 층화 100건, 데이터 v2)

판정 칸에 O/X를 적고, X면 맞는 라벨을 적어주세요. 상태는 실제 적용될 상태 집합입니다(예: "완료 빼고" = 미완료). (문맥) = 이전 대화가 있어야 해석되는 후속 발화.

| # | 문장 | 도메인.의도 | 상태 | 지연 | 범위 | 날짜기준 | 그룹 | 대화 | 대상 span | 판정 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 이번 주 승인된 회의록 몇 건 | approval.count | - |  |  |  |  |  |  | |
| 2 | 음 승인 안 된 회의룩 | approval.list | - |  |  |  |  |  |  | |
| 3 | 좀 퇴근전에 확인할 거 있어? | briefing.summary | - |  |  |  |  |  |  | |
| 4 | 근데 새 업무 만들어줘 | chat.action | - |  |  |  |  |  |  | |
| 5 | 하이 | chat.greeting | - |  |  |  |  |  |  | |
| 6 | 뭘 할 수 있어 | chat.help | - |  |  |  |  |  |  | |
| 7 | 자기소개 해줘 | chat.identity | - |  |  |  |  |  |  | |
| 8 | 혹시 노래 추천해줘 | chat.out_of_scope | - |  |  |  |  |  |  | |
| 9 | 도움 됐어 | chat.thanks | - |  |  |  |  |  |  | |
| 10 | 견적서 작성 관련 자료 찾아줘 | document.search | - |  |  |  |  |  | keyword:견적서 작성 | |
| 11 | 좀 회의 몇 번 열렸어? | meeting.count | - |  |  |  |  |  |  | |
| 12 | 이번쭈 금요일에 한 회의 알려줘 | meeting.list | - |  |  |  |  |  |  | |
| 13 | 현대모비스 언급된 회의 찾아줘 | meeting.search | - |  |  |  |  |  | company:현대모비스 | |
| 14 | 그 기술영업 2팀 주간회의 핵심만 알려줘 | meeting.summary | - |  |  |  |  |  | team:기술영업 2팀 | |
| 15 | 그럼 몇 건이야 | (문맥).count | - |  |  |  |  | followup |  | |
| 16 | 아니 CS팀 | (문맥).- | - |  |  |  |  | correction | team:CS팀 | |
| 17 | 그 중에 지연된 거 | (문맥).- | - | O |  |  |  | followup |  | |
| 18 | 다음 페이지 | (문맥).- | - |  |  |  |  | pagination |  | |
| 19 | 현재 어느 팀이 사람이 제일 많아 | org.aggregate | - |  |  |  | team |  |  | |
| 20 | 음 구매팀 인원수 | org.count | - |  |  |  |  |  | team:구매팀 | |
| 21 | 혹시 부산지사 사람들 알려줘 | org.list | - |  |  |  |  |  | team:부산지사 | |
| 22 | 지난달 보고서 몇 개 제출됐어 | report.count | - |  |  |  |  |  |  | |
| 23 | 저기 업무 보고 확인해줘 | report.list | - |  |  |  |  |  |  | |
| 24 | 지금 구매팀 주간보고 핵심만 정리해줘 | report.summary | - |  |  |  |  |  | team:구매팀 | |
| 25 | 재무팀이 지난달 일감 상태별현황 | work.aggregate | - |  |  |  | status |  | team:재무팀 | |
| 26 | 지금 우리 팀의 다음 주 S-Oil 업체 태스크 누가하고 있어 | work.assignee | - |  | my_team |  |  |  | company:S-Oil | |
| 27 | 지금 고객사 포스코 이번주 진행 중인 거가 저번 주보다 많아? | work.compare | 진행 |  |  |  |  |  | company:포스코 | |
| 28 | 마케팅팀에서 11/3~11/10 업무 중 아직 시작 안 한 일만 총 몇 개인지 | work.count | 대기 |  |  |  |  |  | team:마케팅팀 | |
| 29 | 11월 20일 우리 팀 고객사 카카오 작업 중인 거하고 마무리된 거 업무들 히스토리 보여줘 | work.history | 완료+진행 |  | my_team |  |  |  | company:카카오 | |
| 30 | 음 재무팀이 마감 놓친 업뮤 뭐뭐 있어 | work.list | - | O |  |  |  |  | team:재무팀 | |
| 31 | 좀 개발1팀에서 이번 달 일들 우선순위 알려줘 | work.priority | - |  |  |  |  |  | team:개발1팀 | |
| 32 | 근데 임재현가 맡은 이번달 일감 돌아가는상황 좀 | work.summary | - |  |  |  |  |  | person:임재현 | |
| 33 | 지난달 승인된회의록 몇 건 | approval.count | - |  |  |  |  |  |  | |
| 34 | 그 승인기다리는 회의록 알려줘 | approval.list | - |  |  |  |  |  |  | |
| 35 | 혹시 출근했어 오늘 뭐 챙겨야 돼 | briefing.summary | - |  |  |  |  |  |  | |
| 36 | 이 업무 삭제해줘 | chat.action | - |  |  |  |  |  |  | |
| 37 | 좀 안녕하십니까 | chat.greeting | - |  |  |  |  |  |  | |
| 38 | 어떻게 물어봐야 돼 | chat.help | - |  |  |  |  |  |  | |
| 39 | 음 자기소개 해줘 | chat.identity | - |  |  |  |  |  |  | |
| 40 | 혹시 시한 편 써줘 | chat.out_of_scope | - |  |  |  |  |  |  | |
| 41 | 세금계산서 관련 자료 찾아줘 | document.search | - |  |  |  |  |  | keyword:세금계산서 | |
| 42 | 경영지원팀 회의록 몇 건이야 | meeting.count | - |  |  |  |  |  | team:경영지원팀 | |
| 43 | 저기 금주에 한 회의 알려줘 | meeting.list | - |  |  |  |  |  |  | |
| 44 | 근데 GE 언급된 회의 찾아줘 | meeting.search | - |  |  |  |  |  | company:GE | |
| 45 | 좀 디자인팀 회의 내용 요약해줘 | meeting.summary | - |  |  |  |  |  | team:디자인팀 | |
| 46 | 아니 솔개2팀 말한 거야 | (문맥).- | - |  |  |  |  | correction | team:솔개2팀 | |
| 47 | 부산지사 것만 | (문맥).- | - |  |  |  |  | followup | team:부산지사 | |
| 48 | 더 보기 | (문맥).- | - |  |  |  |  | pagination |  | |
| 49 | 근데 회사 직원 몇 명이야 | org.count | - |  |  |  |  |  |  | |
| 50 | 전체 팀 팀장이 누구야 | org.list | - |  | company |  |  |  |  | |
| 51 | 아 저희 부서 업무보고 확인해줘 | report.list | - |  | my_team |  |  |  |  | |
| 52 | 개발1팀 보고서 정리해줘 | report.summary | - |  |  |  |  |  | team:개발1팀 | |
| 53 | 아 연체된 업무들 사람마다 몇게씩이야 | work.aggregate | - | O |  |  | person |  |  | |
| 54 | 근데 다음 달 제 고객사 동방모터스 일거리 누가맡고 있어? | work.assignee | - |  | self |  |  |  | company:동방모터스 | |
| 55 | 해외영업팀에서 업무 저번 주와 이번주 건수 비교 | work.compare | - |  |  |  |  |  | team:해외영업팀 | |
| 56 | 좀 경영지원팀 10월 한 달 할 일 몇 건인지 궁금해 | work.count | 미완료 |  |  |  |  |  | team:경영지원팀 | |
| 57 | 현재 글로벌건설 업체 완료 안 된 업무 건 수정 기록 알려줘 | work.history | 미완료 |  |  |  |  |  | company:글로벌건설 | |
| 58 | 혹시 나의 일 쭉 보여줘 | work.list | - |  | self |  |  |  |  | |
| 59 | 지금 연구소 팀원들 업무 급한 거 순서대로 | work.priority | - |  |  |  |  |  | team:연구소 | |
| 60 | 근데 11월 연체된 일 상태가 어때? | work.summary | - | O |  |  |  |  |  | |
| 61 | 지금 금주 승인된 회의록 몇 건 | approval.count | - |  |  |  |  |  |  | |
| 62 | 아 아직 승인 안 난 회의록 | approval.list | - |  |  |  |  |  |  | |
| 63 | 음 퇴근 전에 확인할 거 있어? | briefing.summary | - |  |  |  |  |  |  | |
| 64 | 알림 설정해줘 | chat.action | - |  |  |  |  |  |  | |
| 65 | 음 반가워 | chat.greeting | - |  |  |  |  |  |  | |
| 66 | 저기 도움말 | chat.help | - |  |  |  |  |  |  | |
| 67 | 너 누구야 | chat.identity | - |  |  |  |  |  |  | |
| 68 | 환율 얼마야 | chat.out_of_scope | - |  |  |  |  |  |  | |
| 69 | 좀 땡큐 | chat.thanks | - |  |  |  |  |  |  | |
| 70 | 그 미래전자 장비 반입 이유가뭐야 | document.search | - |  |  |  |  |  | company:미래전자, keyword:장비 반입 | |
| 71 | 저기 물류센터 회의록 몇 건이야 | meeting.count | - |  |  |  |  |  | team:물류센터 | |
| 72 | 혹시 이번 달에 한 회의 알려줘 | meeting.list | - |  |  |  |  |  |  | |
| 73 | 그 회의에서 점검 다룬 거 있어? | meeting.search | - |  |  |  |  |  | keyword:점검 | |
| 74 | 그거 말고 솔루션개발 2팀 | (문맥).- | - |  |  |  |  | correction | team:솔루션개발 2팀 | |
| 75 | QA팀 것만 | (문맥).- | - |  |  |  |  | followup | team:QA팀 | |
| 76 | 이어서 보여줘 | (문맥).- | - |  |  |  |  | pagination |  | |
| 77 | 팀장 빼고 몇 명 | org.count | - |  |  |  |  |  |  | |
| 78 | 음 마케팅팀 구성원 알려쥬 | org.list | - |  |  |  |  |  | team:마케팅팀 | |
| 79 | 혹시 우리 팀 주간 보고 몇 건이야 | report.count | - |  | my_team |  |  |  |  | |
| 80 | 현재 주간 업무보고 보여 주세요 | report.list | - |  |  |  |  |  |  | |
| 81 | 혹시 전사 10월 한 달 보고서 정리해줘 | report.summary | - |  | company |  |  |  |  | |
| 82 | 음 회사 차원에서 이번 달 고객사 케이푸드 대기 빼고 일거리 사람별 업무량 알려줘 | work.aggregate | 완료+진행 |  | company |  | person |  | company:케이푸드 | |
| 83 | 내 앞으로 된 이번 달 현대오토에버 프로젝트 일거리 담당이 누구예요? | work.assignee | - |  | self |  |  |  | company:현대오토에버 | |
| 84 | 좀 회사 차원에서 신한솔루션 업체 고객 미팅 쪽 연체된 작업 지난달보다 이번달에 늘었어? | work.compare | - | O | company |  |  |  | company:신한솔루션, keyword:고객 미팅 | |
| 85 | 좀 솔루션개발 2팀이 10월 마친 거를 뺀 작업 몇건 정도야 | work.count | 미완료 |  |  |  |  |  | team:솔루션개발 2팀 | |
| 86 | 지금 서다은씨가 하는 견적 요청 쪽 아직 시작 안 한 일이나 진행 중인 업무 말고 마감이 저번 주인 건 변경 이력 보여줘 | work.history | 완료 |  |  | due |  |  | person:서다은, keyword:견적 요청 | |
| 87 | 저기 지난주 저희부서 제이시스템 쪽 일들 나열해줘 | work.list | - |  | my_team |  |  |  | company:제이시스템 | |
| 88 | 황보람님 고객사 코리아메디칼 설치 쪽 작업 중인 거와 착수 안 한 것 중에 오늘 뭐부터 하지 | work.priority | 미완료 |  |  |  |  |  | person:황보람, company:코리아메디칼, keyword:설치 | |
| 89 | 요즘 회사 전체 기준 홈페이지 개편 쪽 전체 업무 건 잘 되고 있어? | work.summary | 전체 |  | company |  |  |  | keyword:홈페이지 개편 | |
| 90 | 좀 회사 전체 결재 대기 건수 | approval.count | - |  | company |  |  |  |  | |
| 91 | 현재 결재 대기 중인 회의록 보여줘 | approval.list | - |  |  |  |  |  |  | |
| 92 | 음 오늘 일정 브리핑 좀 | briefing.summary | - |  |  |  |  |  |  | |
| 93 | 반가워 | chat.greeting | - |  |  |  |  |  |  | |
| 94 | 할수 있는 거 알려쥬 | chat.help | - |  |  |  |  |  |  | |
| 95 | 요즘 너이름이 뭐야 | chat.identity | - |  |  |  |  |  |  | |
| 96 | 고마워 | chat.thanks | - |  |  |  |  |  |  | |
| 97 | 저기 예산 편성 관련 자료 찾아줘 | document.search | - |  |  |  |  |  | keyword:예산 편성 | |
| 98 | 아 회의 몇 번 열렸어? | meeting.count | - |  |  |  |  |  |  | |
| 99 | 현재 지난달에 한 회의 알려줘 | meeting.list | - |  |  |  |  |  |  | |
| 100 | 지금 하나엔지니어링 관련 회의록 있어? | meeting.search | - |  |  |  |  |  | company:하나엔지니어링 | |
