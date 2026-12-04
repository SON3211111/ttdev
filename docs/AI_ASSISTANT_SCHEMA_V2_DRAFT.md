# 업무 비서 질문 이해 스키마 v2 초안 (2026-12-04, 초안)

상태: **초안**. 7B 기준점·파인튜닝 7B 채점 결과를 보고 우선순위를 조정한다. 코드는 아직 바꾸지 않았다.

## 1. 왜 바꾸나

- 현재 스키마(`backend-next/team/assistant-llm-path.mjs` `requestSchema`)의 action은 `work · meeting_count · other · ask · unsupported` 5개다.
- persona-1 실패 원인 1위(10건)는 업무가 아닌 대상(회의록·결재·조직)을 업무로 처리한 것, 2위(5건)는 집계·비교였다. 둘 다 **고를 칸이 없어서** 생긴 오답이다.
- 지금은 칸이 없는 질문을 `other`로 받거나 `legacyOnlyRequest`(정규식)로 기존 경로에 넘긴다. 정규식 경로 선택이 남은 실패의 큰 몫이다.
- 학습 데이터 628개 중 `work` 556(88%), `meeting_count` 18, `ask` 6으로 한쪽에 몰려 있다.

목표: 사용자가 실제로 묻는 범위를 **스키마 하나**로 덮고, 경로 선택을 정규식이 아니라 모델의 action 선택으로 옮긴다. 서버는 지금처럼 정의·SQL·권한·검증·경고를 맡는다.

## 2. 원칙 (바꾸지 않는 것)

1. 평평한(flat) 스키마, 모든 항목 필수, 기본값 있음. 작은 모델에서 v2(12-03)가 이 형식으로 크게 좋아졌다.
2. 근거 말을 먼저 옮겨 적고(`*_text`) 그다음 값을 고른다.
3. 날짜 계산·이름 확인·권한·SQL은 서버. 모델은 토큰만 낸다.
4. 고를 수 없는 값은 문법 제약(`planSchemaFor`)으로 막는다.
5. 검증·경고는 모든 action에 붙는다. 경고 없는 오답률이 기준.
6. 평가 세트는 학습에 넣지 않는다. 채점 규칙은 회차 사이에 바꾸지 않는다(바꾸면 이전 회차를 다시 채점).

## 3. action 목록 (안)

| action | 뜻 | 대표 질문 | 서버에서 쓸 기존 코드 | 우선 |
|---|---|---|---|---|
| `work` | 업무 조회(목록·건수) + **집계** | 진행 중인 거 몇 개 / 팀원별 진행 건수 / 업체별 완료 건수 | `workPlanFromRequest` → work-query. 집계는 `assistant-query-plan.mjs` `groupBy` 확장, `assistant-planner.mjs` `workload` | 1 |
| `meeting` | 회의록 목록·건수·내용, **회의록 결재**(대기·초안·승인) | 이번 주 회의록 / 결재 대기 문서 / 셀트리온 회의 기록 / 11월 23일 주간회의 결정사항 | `assistant-meeting-tools.mjs`(get/count_meetings, get/count_approvals), `assistant-insights.mjs` `readMeetings`·`readApprovals`, `assistant-planner.mjs` `meetingDigest` | 1 |
| `report` | 주간 업무보고: 제출 현황, 미제출자, 내용 | 이번 주 업무보고 안 올린 사람 / 지난주 팀 보고 이슈 | `team-reports.mjs`, `team_reports`(개인·팀, `submitted_at`), `assistant-planner.mjs` `generatedReport`·`reviewWorkRecords` | 2 |
| `org` | 조직·인원·명단 | 우리 팀 누구 있어 / 부서 몇 명 / 다른 부서 뭐 있어 | `assistant-insights.mjs` `readOrg` | 3 |
| `ask` | 무엇을 원하는지 정할 수 없음 → 되물음 | 저번 거 다시 | (그대로) | — |
| `unsupported` | 기록 조회로 답할 수 없음(평가·예측·원인·작성·변경) | 제일 일 못하는 사람 / 언제 끝날 것 같아 / 업무 추가해줘 | (그대로) | — |

- `meeting_count` → `meeting`으로 넓힌다(건수만 → 목록·건수·내용).
- `other`는 없앤다. 지금 `other`에 들어가던 것은 `org`·`report`·`meeting`·`work`(집계)로 나뉜다. 그래도 남는 것은 `unsupported`.
- 결재는 이 시스템에서 **회의록 결재**뿐이라 `meeting` 안에서 `approval`로 다룬다(별도 action 없음).

## 4. 항목 (안)

기존 항목은 그대로 두고, 아래를 더한다. 해당 없는 action에서는 기본값.

| 항목 | 값 | 기본 | 쓰는 action | 비고 |
|---|---|---|---|---|
| `output` | `count · list · detail · group_count` | `list` | 전부 | `detail` = 회의록 결정·후속·보고 내용 원문. `group_count` = 집계 |
| `group_by` | `none · person · company · status · team` | `none` | work, meeting | `output=group_count`일 때만 none이 아님 |
| `sort` | `none · due_asc · due_desc · recent` | `none` | work, meeting | “마감 먼저 오는” = due_asc |
| `team` | 문자열 | `""` | 전부 | 질문에 나온 팀 이름(서버가 등록 팀만 허용). `""` = 우리 팀 |
| `meeting_kind` | `any · daily · weekly` | `any` | meeting | |
| `approval` | `any · PENDING · DRAFT · APPROVED · MINE` | `any` | meeting | MINE = 내가 결재할 대기 회의록(서버가 결재 자격으로 거름) (§9) |
| `report_target` | `none · missing · submitted · content` | `none` | report | missing = 안 올린 사람. content면 output은 detail로 본다(§9) |
| `org_target` | `none · members · teams` | `none` | org | 인원수는 members + output=count. teams는 항상 회사 전체(scope 무시) (§9) |

비교 규칙(§9): “A랑 B 중 …”처럼 두 대상을 비교하면 대상마다 요청 하나(사람·업체 모두). 서버가 두 결과를 나란히 비교한다.

후속 질문: “이전 조건”에 **이전 action**을 넣는다. 회의록 답 다음의 ‘그중 이번 달 것만’, ‘승인된 건은?’이 업무로 가던 문제(persona-2 P5-04·P5-06)를 막는다.

## 5. 경로 선택

- 지금: `legacyOnlyRequest`(정규식)가 먼저 기존 경로로 보낼지 정한다.
- v2: 모델이 action을 고르고, 서버가 action별 도구를 실행한다. 정규식은 **검증 쪽에만** 남긴다(예: 질문에 ‘회의록’이 있는데 action이 work면 경고·되물음).
- 기존 경로 함수(`readMeetings`·`readApprovals`·`readOrg`)는 질문 원문을 다시 해석한다. v2에서는 **구조화된 인자**를 받는 얇은 어댑터를 만들어 원문 재해석을 없앤다.

## 6. 학습 데이터 (v2)

- action별로 고르게: 대략 work 150(집계 40 포함), meeting 80, report 50, org 40, ask 40, unsupported 50, 후속 질문 60(이전 action이 다양하게).
- 명세(spec) → 작성자 질문 → 서버 코드로 검증 → train/val(명세 단위 분리)은 지금 방식 그대로(`make-specs.mjs`, `build-dataset.mjs`).
- 학습 설정: `packing=False` 검토(시스템 프롬프트가 손실에 섞였는지 확인 뒤).

## 7. 평가 (v2)

- 채점기 `scripts/assistant-eval/finetune/bench/score.mjs`의 정답 형식에 새 action·항목을 더한다. 기존 persona·e2e·blind 문항의 정답은 바꾸지 않는다(새 항목은 기본값으로 비교).
- 새 action용 맹검 질문은 학습 데이터 작성과 **다른 작성자**가 쓴다(아래 분담).

## 8. 작업 분담 (Claude · Codex)

파일이 겹치지 않게 나눈다. 같은 파일을 둘이 동시에 고치지 않는다.

| ID | 작업 | 담당 | 결과물 | 선행 |
|---|---|---|---|---|
| V2-C1 | 기존 회의록·결재·조직·보고·집계 코드 조사: 각 함수의 입력, 원문을 다시 해석하는 부분, 권한 검사, 빈 곳 | **Codex** | `docs/AI_ASSISTANT_SCHEMA_V2_SURVEY.md` | 없음 |
| V2-C2 | 새 action용 맹검 평가 질문(+정답 토큰) | **Codex** | `scripts/assistant-eval/finetune/bench/blind-v2/` | 이 초안 §3·§4 |
| V2-A1 | 스키마·시스템 프롬프트 v2, `planSchemaFor` | Claude | `assistant-llm-path.mjs` | 채점 결과, C1 |
| V2-A2 | action별 어댑터(구조화 인자 → 기존 도구), 후속 질문 이전 action | Claude | `assistant-llm-path.mjs`, 새 어댑터 파일 | A1, C1 |
| V2-A3 | 채점기 v2(새 action·항목) | Claude | `bench/score.mjs` | A1, C2 |
| V2-A4 | 명세 v2·배치 생성 | Claude | `make-specs.mjs` | A1 |
| V2-C3 | 배치 질문 작성(이전과 같은 방식, codex-NN 배치) | **Codex** | `data/answers/codex-*.jsonl` | A4 |
| V2-A5 | 조립·Kaggle 재학습·채점·HANDOFF | Claude | | 전부 |

Codex 지시서: `docs/CODEX_TASKS_SCHEMA_V2.md`.

## 9. 교차 정답 검증 1차 (2026-12-04)

blind-v2 70턴에 Claude가 Codex 정답을 보지 않고 따로 정답을 달았다(`bench/blind-v2/claude-gold.mjs`, 비교 `compare.mjs`). **일치 57/70(81%)**. 불일치 13턴은 모두 질문 이해 차이가 아니라 초안의 애매함이다.

| 원인 | 턴 | 고칠 것 |
|---|---|---|
| **같은 뜻을 두 칸이 표현**: 인원수를 `org_target=headcount`로도, `output=count`로도 쓸 수 있음. 보고 원문을 `report_target=content`로도, `output=detail`로도 | 10 | 중복 제거. `org_target`은 `members · teams`만 두고 인원수는 `output=count`. `report_target`은 `submitted · missing · content`로 두고 `content`면 output은 detail로 고정(서버가 무시). 원칙: **한 가지 뜻은 한 칸에만** |
| ‘내가 결재할’ 표현 방법 없음 | 1 | `approval`에 `MINE`(내가 결재할 대기 문서) 추가 또는 별도 칸. 서버는 결재 자격(팀장·관리자)으로 거른다(조사서 meeting 권한 절) |
| `org` 부서 목록의 scope | 1 | `org_target=teams`는 항상 회사 전체. scope는 무시(서버) |
| 두 대상 비교(“A랑 B 중 마감 먼저”) | 1 | 규칙: 비교 대상마다 요청 하나(person이 한 명만 담으므로 업체도 같게). Codex 방식 채택 |

다음: 위를 반영한 초안으로 두 정답을 고친 뒤 다시 비교(목표 95% 이상). 남는 불일치는 시스템 프롬프트 설명에 경계 규칙으로 적는다.

## 10. 사용자 결정 (2026-12-04)

- **업무보고 제출 현황은 전 직원이 본다.** `report_target=submitted·missing`(제출자·미제출자 명단과 인원)은 일반 팀원도 조회할 수 있다. 다른 팀도 조직 명단과 같은 범위(전사 디렉터리)로 본다. 보고 **내용**(`content`)은 화면과 같은 기존 권한이다(같은 날 최종 결정, 한때 전체 공개로 정했다가 화면 권한과 어긋나 되돌림): 본인 개인 보고는 본인, 팀원 개인 보고는 그 팀 팀장·관리자(제출본), 팀 보고는 게시본(팀장은 초안 포함). `team-reports.mjs` readReports와 같은 규칙.
  - 조사서 report 절의 ‘기존 제출 목록 권한 유지’ 제안은 이 결정으로 대체한다. 어댑터는 제출 여부만 읽는 구조화 쿼리(본문·스냅샷을 가져오지 않음)로 만든다.
  - 미제출 모집단: 해당 주차 기준 팀의 활성 팀원 중 `kind='personal' AND submitted_at IS NOT NULL` 행이 없는 사람(초안 저장·미작성 포함). 과거 주차는 현재 소속 기준이라 오차가 있을 수 있음을 답에 밝힌다.

§9 반영 결과(같은 날): 위 4가지를 §4 표에 반영하고 두 정답에 같은 규칙을 적용(`bench/blind-v2/migrate-v2.mjs`, Codex 원본 `gold.json`은 그대로) → **일치 70/70**. 단 이 규칙은 같은 60문항의 불일치를 보고 만든 것이라 이 세트의 100%는 당연한 결과다. 설계 검증은 **새 문항**으로 다시 해야 한다(다음 교차 정답 세트에서 Claude·Codex가 각자 v2 정답을 달고 비교).


## 11. 후속 질문 (2026-12-04)

- 이전 조건은 서버가 실행한 v2 요청 그대로다(근거 말·clarify 제외). action도 이어받는다. 실제 날짜 범위는 서버만 갖고(`period_range`), LLM은 기간을 이어받을 때 `period: previous`를 쓴다.
- 이전 턴이 비교(요청 여러 개)였으면 이전 조건이 배열로 보인다. 같은 수·순서로 요청을 만들고 각각 바뀐 부분만 바꾼다. 질문이 대상을 하나로 좁히면 그 요청 하나.
- 확인 질문(ask)·지원 밖(unsupported)·실행 실패 턴은 새 기록을 만들지 않고 그 전 기록을 그대로 넘긴다(사용자 결정: 잡담 뒤 원래 질문으로 돌아오는 경우를 위해, `nextTurnRecordV2`).
- 화면이 돌려보내는 기록은 사용자 입력으로 보고 스키마 값만 받아들인다(`readTurnRecordV2`).

## 12. R1 교차 정답 결과와 확정 규칙 (2026-12-04)

R1(83문항 96턴, Codex 작성)에 Claude·Codex가 따로 정답을 달아 비교(`bench/rounds/compare-round.mjs R1`).
- 표기 그대로 일치 **73/96(76.0%)**. 기간을 실제 날짜로 풀어 비교(‘12월’=this_month 날짜, 후속 previous=앞 턴 날짜) **87/96(90.6%)**. 기준(95%) 미달.
- 갈린 9턴은 모두 아래 규칙으로 정리했고 `R1/gold.json`(채점용, `finalize-gold.mjs`)에 반영. 1턴은 Claude 날짜 계산 실수(11월 마지막 월요일 = 11-30).

| 규칙 | 근거 턴 | 서버 |
|---|---|---|
| 회의록 작성자·결재자·결재 진행을 물어도 meeting `output=detail`. 내용 보기 답에 작성자·결재자를 보인다 | 034·037·064#2 | `runMeetingContent` 작성·결재 줄 |
| 업무보고 제출률·전체 인원은 report 요청 하나(제출 현황 답에 전체 인원이 나온다) | 047 | 기존 |
| org에 직원 이름이 있으면 그 사람의 소속·직책 조회(범위 무시, 같은 이름이 여럿이면 모두) | 054·066 | `orgCall` → `whois`, `runOrg` |
| 부서 이름 일부로 부서 거르기 = `org_target=teams` + `keyword` | 058(Codex 주석 056도) | `runOrg` teams keyword |
| 업체처럼 보여도 등록 업체가 아니면 `keyword`(서버가 ‘찾지 못함 0건’으로 답한다). include_companies에 넣지 않는다 | 075 | 기존 검색어 경로 |
| ‘제일 ~한 것 하나·가장 최근 것’은 sort로(개수 제한 칸 없음). 묶음 건수는 늘 많은 순 | Codex 주석 011·016·020·025·028·059·060 | 기존 |
| 팀 업무보고 내용 = report content에 사람 없음(팀 보고). 직책(팀장 이름)은 명단 답에 직책이 함께 나온다 | Codex 주석 046·049·053 | 기존 |
| 한 사람 제출 여부 답에 제출 시각을 함께 | Codex 주석 050 | `runReport` |

남은 표현 불가(학습·채점에서 note로 둔다): 두 부서 인원 합(062#3, 요청 둘로), 팀 인원에서 한 사람 빼기(066#2), 답에만 나온 대상을 가리키는 후속(‘그 팀은?’), 공개 범위·초안 열람(077·079, 권한은 서버가 판단).

교차 일치 기준 미달이므로 **R2에서 다시 교차 비교**한다(규칙 반영 뒤 새 문항으로). 스키마 칸은 바뀌지 않았고 규칙(설명)만 늘었다 → 학습 데이터는 이 규칙으로 만들고, R2 결과에 따라 시스템 프롬프트 설명만 고친다.

## 13. 미완료 업무의 날짜 기준 (2026-12-04 사용자 결정)

미완료(안 끝난·남은·미완료·해야 할) 업무에 기간이 붙으면 날짜 기준은 상태 말이 아니라 기간에 붙은 말로 서버가 정한다(`openDateField`, assistant-llm-path.mjs).

- ‘마감·까지·기한’ → 마감일(due)
- ‘잡힌·잡혀 있는·걸린·걸려 있는·일정·~에 있는’ → 그 기간에 걸친 일정(overlap)
- 둘 다 없으면 → 마감일(due). 예: ‘이번 주 남은 업무’, ‘지난주 미완료 업무’
- 검색어 안의 말(‘일정 조율’)은 보지 않는다. ‘해야 하는 일’ 검증 경고도 같은 규칙을 따른다.

이전에는 ‘안 끝난·아직 안 한’만 마감일, ‘남은·미완료’는 걸친 일정이어서 같은 뜻의 질문이 다른 답을 냈다. 바꾼 뒤 Claude 학습 답 709개 중 3개가 spec(걸친 일정)과 어긋나 빠졌다(705개 남음).
