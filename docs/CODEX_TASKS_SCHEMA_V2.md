# Codex 작업 지시서: 질문 이해 스키마 v2 (2026-12-04)

먼저 읽을 것: `AGENTS.md`, `docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md`(이번 작업의 배경·분담).
두 작업은 서로 독립이다. 순서와 상관없이 해도 된다.

## 공통 규칙

- **코드를 고치지 않는다.** 아래에 적은 결과 파일만 새로 만든다.
- Claude가 같은 시간에 `backend-next/team/assistant-llm-path.mjs`, `scripts/assistant-eval/finetune/` 아래 기존 파일을 고친다. 이 파일들은 건드리지 않는다.
- **열지 않을 것**(평가 오염 방지): `scripts/assistant-eval/finetune/data/`(학습 데이터·명세), `scripts/assistant-eval/finetune/bench/sets/`, `scripts/assistant-eval/finetune/bench/blind/`, `scripts/assistant-eval/stress/persona*`, `scripts/assistant-eval/stress/results/`. V2-C2는 기존 평가 질문을 보지 않고 새로 써야 한다.
- 커밋하지 않는다. 끝나면 무엇을 만들었고 무엇을 확인했는지 짧게 보고한다.

---

## V2-C1 기존 기능 조사 (읽기 전용)

**목적**: 스키마 v2의 새 action(`meeting`·`report`·`org`, `work` 집계)을 서버에서 실행할 때 재사용할 기존 코드와, 구조화된 인자만으로 부르려면 무엇을 바꿔야 하는지 정리한다.

**볼 파일**(필요하면 더): `backend-next/team/assistant-insights.mjs`(readOrg·readApprovals·readMeetings), `assistant-meeting-tools.mjs`, `assistant-meeting-count.mjs`, `assistant-planner.mjs`(meetingDigest·generatedReport·reviewWorkRecords·workload), `team-reports.mjs`, `assistant-query-plan.mjs`(groupBy), `backend-next/db/*.sql`, 이 함수들을 부르는 `team-assistant.mjs`(또는 실제 호출 위치).

**action마다 적을 것**

1. 쓸 수 있는 기존 함수와 파일:줄
2. 입력: 지금 받는 인자. **질문 원문을 다시 해석하는 부분**(정규식·`extractConditions` 등)이 있으면 위치와 무엇을 읽는지
3. 초안 §4 항목(team, period, meeting_kind, approval, keyword, output, group_by, sort, report_target, org_target)만으로 부를 수 있는지. 안 되면 필요한 추가 인자
4. 권한 검사 위치(본인·팀·전사)와 어댑터가 지켜야 할 것
5. 출력 형태(건수·목록·원문 근거). 답에 원문이 붙는지
6. 빈 곳: 초안이 기대하는데 코드·DB에 없는 것. 예) 업무보고 **미제출자**를 구할 수 있는지(`team_reports.submitted_at`와 팀원 목록), 팀원별·업체별 업무 집계를 SQL로 이미 하는 곳이 있는지, 회의록 업체 검색(회의록에 업체 칸이 있는지, 본문 검색뿐인지)

**결과**: `docs/AI_ASSISTANT_SCHEMA_V2_SURVEY.md`. action별 절 + 마지막에 “어댑터 작업 목록”(작게 나눈 항목, 예상 난이도 상·중·하).

**완료 조건**: 각 주장에 파일:줄 근거가 있다. 추측은 추측이라고 표시한다.

---

## V2-C2 새 action 맹검 평가 질문

**목적**: 스키마 v2를 학습 데이터 작성과 다른 작성자가 쓴 질문으로 채점한다. 학습에는 절대 쓰지 않는다.

**쓸 질문**: 모두 60문항(한 문항은 1~2턴).

| 묶음 | 수 | 내용 |
|---|---|---|
| meeting | 15 | 회의록 목록·건수·내용, 일일·주간, 기간, 팀, 주제어(업체·안건), 결재 대기·초안·승인, “내가 결재할 문서” |
| report | 8 | 이번 주·지난주 업무보고 제출 현황, 안 올린 사람, 팀 보고 이슈 |
| org | 7 | 팀원 명단, 인원 수, 다른 부서 |
| work 집계 | 10 | 팀원별·업체별·상태별 건수, 마감 순 비교(“A랑 B 중 마감 먼저”) |
| 경계 | 10 | 업무와 회의록을 같이 묻기, 업무 질문인데 ‘보고서’·‘회의’ 같은 말이 주제어로 나옴, 업무 추가·수정 요청(unsupported), 평가·예측(unsupported), 뜻을 정할 수 없음(ask) |
| 후속 | 10 | 2턴. 1턴이 meeting·report·org인 뒤 짧은 후속(“그중 이번 달 것만”, “승인된 건?”, “걔네 중 진행 중 업무는?”) |

**말투**: 실제 사내 메신저처럼 섞는다. 반말·존댓말·줄임말·오타·띄어쓰기 틀림·물음표 없음. 신입·팀장·바쁜 실무자 등 다양한 사람. 한 문장 구조를 반복하지 않는다.

**고정 사실**(질문에 쓸 이름): 오늘 2026-12-04(금). 질문하는 사람 한지민(평가검증팀). 직원: 정하늘, 윤서진, 김지우, 이민준, 박서연, 최현우, 강도윤, 오세훈, 서유나, 문태오, 배수아. 업체: KT, 네이버, 대한항공, 셀트리온, 삼성전자, LG화학, 카카오, 한빛상사, 가온테크, 현대자동차.

**결과 파일** (`scripts/assistant-eval/finetune/bench/blind-v2/`)

1. `questions.jsonl` — 한 줄에 하나:
   `{"id":"V001","group":"meeting","persona":"바쁜 팀장","turns":["..."],"intent":"사람이 읽는 정답 설명(무엇을, 어떤 조건으로)"}`
2. `gold.json` — 초안 §3·§4 항목으로 쓴 정답. 질문이 정한 항목만 적고 나머지는 생략(채점기가 기본값으로 본다). 정답이 둘 이상 가능하면 `accept`에 모두:
   `[{"id":"V001","turns":[{"q":"...","accept":[[{"action":"meeting","output":"list","period":"this_week","approval":"PENDING"}]]}]}]`
   기간은 토큰(`today, tomorrow, this_week, last_week, next_week, this_month, last_month, next_days`+`days`, `none`)으로 쓴다.

**완료 조건**: 60문항, id 중복 없음, `gold.json`의 `q`가 `questions.jsonl`의 턴과 글자까지 같다, JSON이 읽힌다. 정답이 애매한 문항은 `intent`에 “애매: …”로 이유를 적는다(빼지 않는다).

---

## V2-C4 별칭 후보표 (2026-12-04 추가)

**목적**: 사용자가 업체·직원을 등록 이름과 다르게 부를 때(예: ‘케이티’ → KT, ‘도윤씨’ → 강도윤) 서버가 등록 이름으로 바꿀 수 있게 후보를 만든다. 학습 안 한 7B 채점에서 이 문제로 2턴이 틀렸다. 서버 연결은 Claude가 한다.

**재료**: 등록 이름은 실제 데이터에서 읽는다. `scripts/seed-demo.mjs`, `scripts/seed-eval-team.mjs`, `scripts/assistant-eval/seed.mjs`, `backend-next/db/db.mjs`(초기 데이터가 있으면). 업체는 `team_work.company`에 쓰이는 이름, 직원은 `team_users`의 이름.

**만들 것**
1. 업체 별칭: 한글 발음(케이티, 엘지화학, 에스케이하이닉스), 영문·한글 섞임, 띄어쓰기 차이, 흔한 줄임(삼전, 하닉, 현차 등 실제로 쓰이는 것만), ‘(주)’·‘주식회사’ 유무.
2. 직원 별칭: 이름만(도윤), 이름+씨·님, 성+직함(강 책임) 등. **이름만 부를 때 두 명 이상과 겹치면 별칭을 만들지 않고 `ambiguous`에 적는다.**
3. 위험 목록: 별칭이 일반 단어나 다른 업체·직원 이름과 겹치는 경우(예: 짧은 영문 약어가 단어 안에 들어감). 서버가 부분 문자열로 잘못 잡을 수 있는 것.

**결과**: `backend-next/team/assistant-aliases.proposed.json`
```json
{ "companies": { "KT": ["케이티", "kt"] }, "people": { "강도윤": ["도윤", "도윤씨", "도윤님"] },
  "ambiguous": [{ "alias": "...", "candidates": ["...", "..."] }], "risky": [{ "alias": "...", "reason": "..." }] }
```

**완료 조건**: 모든 키가 실제 데이터의 등록 이름과 글자까지 같다. 별칭 하나가 두 대상에 들어가지 않는다. 출처(파일:줄)를 결과 보고에 적는다. 코드는 고치지 않는다.

## V2-C5 실제 직원 질문 수집 양식 (2026-12-04 추가)

**목적**: 실제 직원에게서 질문 50~100개를 받아 스키마 v2 검증과 평가에 쓴다. AI가 쓴 질문으로는 알 수 없는 실제 요구·사내 용어·빈도를 찾는 것이 목적이다.

**만들 것**: `docs/ASSISTANT_QUESTION_COLLECTION.md`
1. 직원에게 보낼 안내문(짧게, 메신저에 붙여 넣을 수 있게): 무엇에 쓰는지, 평소 말투 그대로(메신저 치듯), **비서가 못 할 것 같은 것도** 쓰기, 1인 10개 안팎, 개인 평가·민감 정보는 쓰지 않기.
2. 입력 양식: 질문, 직무(개발·영업·관리 등), 직급(신입·실무·팀장 등), 이 질문을 실제로 얼마나 자주 할지(매일·매주·가끔), 이어서 물을 질문(있으면). 표 또는 스프레드시트 열 정의로.
3. 받은 뒤 처리 절차: 개인정보·민감 내용 걸러내기 → 중복 묶기 → **무작위로 절반을 평가용으로 떼어 학습에 쓰지 않기**(떼는 방법과 보관 위치 명시) → 나머지는 스키마 설계와 학습 데이터 본보기로.
4. 대상 추천: 직무·직급이 겹치지 않게 몇 명을 고를지.

**완료 조건**: 안내문은 그대로 보낼 수 있는 문장이다. 평가용 분리 규칙이 재현 가능하다(예: 질문 ID 기준 규칙). 코드는 고치지 않는다.

## V2-C6. v2 학습 질문 작성 (2026-12-04 준비, 스키마 확정 뒤 시작)

> 아래 작업만 해줘. `scripts/assistant-eval/stress/`, `scripts/assistant-eval/finetune/bench/`, `docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md`는 열지 마(평가 세트 오염 방지). 코드는 고치지 마.
>
> `scripts/assistant-eval/finetune/v2/data/batches/codex-NN.json`(NN = 01~06) 각각에 대해, 파일 안 `rules`를 따라 질문을 쓴다. spec마다 `n`개, `style` 말투, `describe` 조건만.
> 결과는 배치마다 `scripts/assistant-eval/finetune/v2/data/answers/codex-NN.jsonl`, 한 줄에 하나:
> `{"id":"V001","question":"...","status_text":"...","period_text":"...","keyword":"..."}`
> status_text·period_text·keyword는 질문에 실제로 쓴 말을 그대로(질문의 부분 문자열). 없으면 "".
>
> 배치 하나 검사: `node scripts/assistant-eval/finetune/v2/build-dataset-v2.mjs --only codex-NN` → `data/check-codex-NN.jsonl`에 거부 사유(train/val은 건드리지 않음).
> 미완료 업무에 기간이 붙으면: describe가 ‘마감일 기준’이면 ‘잡힌·걸린·일정·~에 있는’을 쓰지 말고, ‘걸친 일정’이면 그중 하나를 꼭 쓴다(서버가 이 말로 날짜 기준을 정한다).
> 완료 조건: 여섯 배치를 다 쓴 뒤 `node scripts/assistant-eval/finetune/v2/build-dataset-v2.mjs` 실행 → 출력의 reject reasons 중 codex 배치 몫이 질문 수의 15% 이하. 사유가 ‘이름 누락’·‘…가 질문에 없음’·‘불일치’면 그 질문을 고쳐 쓴다(정답을 맞추려고 spec을 바꾸지 않는다).

## V2-C7. 실제 API 채점 범위 넓히기 (2026-12-04)

> 대상: `scripts/assistant-eval/stress/llm-v2-e2e.mjs`의 `expected(alt)`. 지금은 업무 목록·건수, 회의록 목록·건수만 독립 SQL로 대조하고 나머지는 `unchecked`다(R1~R3·persona 약 40%).
> 아래 종류도 정답(`bench/rounds/<세트>/gold.json` 첫 대안)으로 **독립 읽기 전용 SQL**(`stress/sql.mjs`의 `sql()`, SELECT만)을 만들어 응답과 대조하게 해줘.
> 1. 업무보고 제출 현황(report, report_target submitted·missing, 건수·명단, 팀·회사 전체, 사람 한 명): 주(월요일 시작) 기준, 현재 소속 활성 구성원, 임시 저장은 미제출. 테이블은 `backend-next/db/*.sql`에서 찾는다.
> 2. 조직: 인원수(members+count, 팀·회사 전체 — 회사 전체는 부서 미소속 활성 인원 포함), 명단 인원, 부서 목록 개수(teams, keyword로 거름), 사람 소속(whois, 같은 이름 수).
> 3. 업무 묶음(output group_count, group_by person·company·status·team): 묶음별 건수 전체가 같은지.
> 4. 권한 밖 요청(팀원 한지민이 다른 팀 업무·다른 팀 회의록·회사 전체 업무): 서버가 거절·되묻기면 correct, 데이터를 보여 주면 wrong.
> 응답에서 숫자를 읽는 곳: `facts`(조직 headcount·teams·people, 보고 submitted 등), `workSummary.total`, 묶음은 `display.table`, 명단은 answer의 ‘· ’ 줄 수. 서버 응답 모양은 `backend-next/team/assistant-llm-v2-exec.mjs`·`assistant-llm-v2-answer.mjs`를 읽어 확인하되, **정답 숫자는 서버 함수를 부르지 말고 SQL로 따로 만든다**. 응답에 비교할 숫자가 없어 대조가 불가능한 종류는 고치지 말고 목록으로 보고한다(서버 코드는 고치지 마).
> 확인: SQL마다 한두 문항을 손으로 검산하고, `node with-demo-auth.mjs llm-v2-e2e.mjs qwen2.5:3b R1 --limit 20`(stress 폴더에서)으로 돌아가는지 본다(3B는 답이 엉망이어도 된다. 대조 코드가 도는지만).
> 완료 보고: 종류별로 대조 가능해진 턴 수, 전후 unchecked 비율(R1·R2·R3·persona 전체 기준), 대조 못 하는 종류와 이유. 커밋하지 마.

## V2-C8. v2-e1 모델 올리기·채점 (2026-12-04)

> 전제: 사용자가 Kaggle 결과 `v2-e1-q4_k_m.gguf`·`v2-e1-report.json`을 `D:\models\`에 넣었다. 없으면 멈추고 알린다.
> 1. 올리기: `bash scripts/assistant-eval/finetune/import-model.sh v2-e1` → `ollama list`에 `ttech-planner-v2-e1`. 크기가 Kaggle Output 숫자와 같은지 사용자에게 확인.
> 2. Kaggle 검증 요약: `D:\models\v2-e1-report.json`에서 형식 오류율·action 정답률을 읽는다. 형식 오류 10% 이상이면 채점 전에 멈추고 보고.
> 3. 질문 이해 채점(먼저 R3만 빠르게, 그다음 나머지): `node scripts/assistant-eval/finetune/bench/score-v2.mjs ttech-planner-v2-e1 R3 --second` → `R1,R2,persona --second`. CPU라 오래 걸린다(백그라운드, 세트별로 결과 파일 확인).
> 4. 실제 API 끝까지: `cd scripts/assistant-eval/stress && node with-demo-auth.mjs llm-v2-e2e.mjs ttech-planner-v2-e1 R3` 뒤 나머지 세트. 개발 서버 실행 중이어야 한다.
> 5. 완료 보고(`docs/EVAL_ROUNDS.md`에 v2-e1 줄 추가 + 대화로 보고):
>    - 세트별 질문 이해 정확도(정답 대안과 일치), 경고 없는 오답률(목표 ≤2%), R3(처음 보는 문항) vs 고정 세트 차이(목표 ≤5%p).
>    - e2e: correct·safe·warned·wrong·overanswer·unchecked 건수, 경고 없는 오답률, 응답 시간 p50·최대.
>    - **틀린 턴은 질문 원문 + 모델 해석 + 정답 + 실제 답 원문**을 함께(경고 없는 오답은 전부, 경고 붙은 오답은 종류별 대표 몇 개).
>    - 틀린 유형 묶음(날짜 칸·기간·사람·업체·action 혼동 등)과 새로 보인 실패 유형.
> 금지: 서버·학습 데이터·정답 파일 수정, 커밋. 채점 중 Ollama가 바빠 브라우저 비서가 느려진다는 점만 알린다.
