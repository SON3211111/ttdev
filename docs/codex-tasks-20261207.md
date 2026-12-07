# Codex 작업 지시서 (2026-12-07, AI 비서 LLM 중심 구조 개선 병행 작업)

배경: `docs/AI_ASSISTANT_ARCHITECTURE_V3.md`를 먼저 읽는다. 서버 구조 개선(A1~A5)은 Claude가 `assistant/llm-architecture` 브랜치에서 진행 중이다.
Codex는 아래 세 가지를 **서버 코드를 고치지 않고** 맡는다.

## 공통 규칙 (모든 작업)

- **수정 금지**
  - `backend-next/` 아래 전부(서버 코드)
  - `scripts/assistant-eval/finetune/bench/gold-exec.mjs`, `grade-exec.mjs`, `gold-exec-run.sh`, `GRADER-VERSION.txt`(고정 채점기)
  - `rounds/*/gold.json`
  - e2 모델과 학습 데이터(`finetune/v2/data/`)
- **H1 사용 금지**: `scripts/assistant-eval/finetune/bench/rounds/H1/`은 최종 검증 전용이다. 읽지도, 예시로 쓰지도 않는다.
- **운영·시연본 보호**
  - 운영 환경을 건드리지 않는다.
  - 시연본(git 태그 `demo-20261208`)을 바꾸지 않는다.
  - 커밋은 별도 브랜치 `codex/assistant-eval-tools`에만 한다(`assistant/llm-architecture`에서 분기).
- **환경**
  - Ollama는 `http://127.0.0.1:11434`를 쓴다. 모델은 `qwen2.5:7b`(학습 전)와 `ttech-planner-v2-e2`(학습됨)다.
  - Claude가 같은 Ollama로 채점을 돌릴 수 있으니, 실행 전에 사용자에게 확인을 받는다.
- **원문 보존**: 결과 파일에는 입력, 모델 출력 원문, 판정 근거를 모두 남긴다.
- **기준 날짜**: 2026-12-04로 고정한다.

---

## 작업 1. LLM 답변 생성 평가 도구 (A6 준비)

**목적**
- 서버가 확정한 사실(Fact Object)을 LLM에 직접 넣었을 때, 답변 문장을 얼마나 정확하고 자연스럽게 쓰는지 잰다.
- 학습 전 7B(`qwen2.5:7b`)와 학습된 e2(`ttech-planner-v2-e2`)를 비교한다.
- 질문 이해와 서버 실행이 정답이라는 전제에서 답변 생성만 독립적으로 잰다.

**입력: Fact Object (임시 형식, A5에서 확정되면 어댑터만 바꾼다)**
```json
{
  "question": "사용자 질문 원문",
  "conditions": {
    "scope": "self|my_team|company",
    "team": "", "person": "", "status": "all|open|progress|waiting|done", "overdue": false,
    "range": { "start": "2026-12-01", "end": "2026-12-31" }, "date_field": "due|completed|overlap",
    "companies": [], "excludeCompanies": [], "keyword": "",
    "output": "list|count|group_count", "group_by": "none|person|company|status"
  },
  "result": {
    "total": 8, "byStatus": { "progress": 5, "waiting": 3, "done": 0 },
    "items": [{ "title": "...", "company": "...", "assignee": "...", "due": "2026-12-07", "status": "진행 중" }],
    "groups": [{ "key": "강도윤", "total": 5 }]
  },
  "applied": ["서버가 적용한 정책·기본값 설명(있으면)"],
  "warnings": []
}
```

**평가 입력 만들기**
- 원천: `scripts/assistant-eval/finetune/bench/results/gold-exec-{persona,R1,R2,R3}-base.json`. 정답 요청을 고정해 서버가 실행한 결과이고, `gold`, `range`, `truth`, `answer`가 들어 있다.
- 여기서 Fact Object 약 80개를 만든다.
  - 건수(`truth`)가 서버 결과(`total`)와 같은 턴만 쓴다.
  - 조건 종류(상태, 기간, 업체, 제외 업체, 담당자, 검색어, 0건, 집계)를 고르게 섞는다.
- `items`가 원천에 없으면 `ttech_eval` DB를 읽기 전용으로 조회해 채운다(SQL Server 컨테이너 `dev-sqlserver`, DB `ttech_eval`). 쓰기는 금지한다.
- 저장 위치: `scripts/assistant-eval/finetune/answer-eval/facts.jsonl`

**생성**
- 같은 시스템 프롬프트를 두 모델에 쓴다.
  - 사실 객체만 근거로 한국어 존댓말 1~4문장으로 쓴다.
  - 적용된 조건(범위·상태·기간·업체·제외·담당자·검색어)을 밝힌다.
  - 사실에 없는 숫자, 이름, 날짜, 추측은 쓰지 않는다.
  - 0건이면 어떤 조건으로 찾았는지 밝힌다.
- `temperature 0`, `seed 1`로 고정한다. 출력 JSON은 `{"answer": "..."}`이다.
- 저장 위치: `answer-eval/out-<model>.jsonl` (사실 id, 원문, 걸린 시간)

**채점 (항목별 통과/실패와 근거)**

| 항목 | 판정 |
|---|---|
| 숫자 | 문장 속 모든 숫자가 사실에 있는가(총계·상태별·날짜 부분·제목 속 숫자 허용) + 총계를 말했는가 |
| 기간 | range가 있으면 기간을 밝혔는가(날짜 또는 그 범위와 같은 상대 표현), 없는데 기간 말을 쓰지 않았는가 |
| 상태 | status가 all이 아니면 그 상태를 밝혔는가, 조회하지 않은 상태 건수를 지어내지 않았는가 |
| 담당자 | person이 있으면 이름을 밝혔는가, 사실에 없는 사람 이름이 없는가 |
| 업체 | companies·excludeCompanies를 모두 밝혔는가(제외는 ‘제외/빼고’ 뜻과 함께), 사실에 없는 업체가 없는가 |
| 범위 | scope·team을 밝혔는가 |
| 누락 | 위 조건 중 빠진 것의 수 |
| 환각 | 사실에 없는 항목·숫자·날짜·업체·사람의 수(자동 + 모호한 경우 표시) |
| 자연스러움 | 1~5점. 자동 판정이 어려우므로 두 모델 문장을 섞어 블라인드로 표시하고 근거 메모를 남긴다. 사람 검토용 표도 만든다 |
| 언어 | 한자·중국어·영어 문장이 섞였는가 |

- 출력
  - `answer-eval/report.md`: 모델별 항목 통과율, 실패 예시 원문 10개씩
  - `answer-eval/review.csv`: 사람 검토용, 블라인드
- 스크립트: `answer-eval/make-facts.mjs`, `answer-eval/generate.mjs`, `answer-eval/grade.mjs`. 채점기는 완성 후 sha256으로 고정해 `answer-eval/VERSION.txt`에 적는다.

**완료 기준**
- 사실 80개, 두 모델 생성, 보고서와 블라인드 검토 표가 나온다.
- 채점기 단위 테스트가 있어야 한다: 일부러 틀린 문장 10개가 각 항목에서 걸린다.

---

## 작업 2. 답변 검증 평가 세트 (A4 준비)

**목적**
- 서버의 검증 계층이 틀린 계획과 틀린 답변을 얼마나 잡는지(검출률), 맞는 것을 틀렸다고 하는지(오탐률) 재는 세트를 만든다.

**만들 것**
1. **틀린 계획 세트** `verify-eval/plans.jsonl`
   - persona·R1~R3 정답 요청(`rounds/*/gold.json` 첫 대안)에서 시작한다.
   - 한 칸씩 일부러 바꾼다.
     - 상태 바꾸기: open↔all↔progress↔waiting
     - 기간 지우기·밀기
     - 업체 넣기·빼기, 포함↔제외 뒤집기
     - 담당자 바꾸기
     - 범위 self↔my_team↔company
     - 검색어 지우기
     - 출력 list↔count
   - 줄마다 `{id, question, gold, mutated, field, kind}`를 적는다. 원본(바꾸지 않은 정답)도 같은 수만큼 넣는다(오탐 측정용).
   - 약 300줄.
2. **틀린 답변 세트** `verify-eval/answers.jsonl`
   - 작업 1의 facts.jsonl과 서버가 만든 맞는 답(`gold-exec-*-base.json`의 answer)을 쓴다.
   - 숫자 바꾸기, 기간 말 넣기, 업체 이름 바꾸기·넣기, 제외 업체 빼먹기, 상태 바꾸기, 없는 업무 이름 넣기로 틀린 문장을 만든다. 맞는 문장도 같은 수만큼 넣는다.
   - 약 200줄.
3. **실행기** `verify-eval/run.mjs`
   - 검증 함수를 주입받는 구조로 만든다(서버 코드를 import하되 수정하지 않는다).
   - 지금 있는 함수로 기준선을 잰다.
     - 계획 쪽: `backend-next/team/assistant-llm-path.mjs`의 `planDoubts`
     - 답변 쪽: `backend-next/team/assistant-llm-v2-answer.mjs`의 `phraseProblems`
   - 종류별 검출률과 오탐률을 표로 낸다.
   - A4 이후 새 검증 함수가 생기면 같은 실행기로 다시 잰다.

**완료 기준**
- 두 세트와 실행기가 있다.
- 기준선 보고 `verify-eval/report-base.md`가 있다.
- 실행기 VERSION 해시가 고정돼 있다.

---

## 작업 3. 단계별 교차 검토 (Claude가 단계를 끝낼 때마다)

**입력**: Claude가 알려 주는 커밋 범위 (예: `git diff <이전>..<이후> -- backend-next/`)

**검토 관점** (근거는 파일과 줄 번호로)
1. 서버가 질문 원문을 읽어 조건을 만들거나 바꾸는 코드가 새로 생겼는가 (근거 확인, 즉 LLM이 댄 말이 질문에 있는지만 보는 코드는 허용)
2. 특정 문장·단어·업체명·사람 이름을 위한 하드코딩이나 예외 규칙이 있는가
3. 권한·보안·실행 정책 검증이 빠지거나 약해졌는가
4. 스위치(`ASSISTANT_V2_ARCH`)를 껐을 때 기존 동작이 바뀌는 경로가 있는가
5. 확정 실행 계획(Canonical Plan)이 아닌 다른 값으로 조회·검증·문맥·답변을 하는 곳이 남았는가
6. 테스트가 동작이 아니라 특정 평가 문장에 맞춰져 있는가

**출력**: `docs/codex-review-<단계>.md`. 문제마다 심각도(차단/주의/참고), 위치, 이유, 제안을 적는다. 코드는 고치지 않는다.
