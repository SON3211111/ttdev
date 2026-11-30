# AI 비서 실사용 자연어 품질 검증

일회성 테스트가 아니라 개선 때마다 다시 돌리는 검증 도구다. API 호출·SQL 정답·채점·실패 분류는 스크립트가 하고, 사람(또는 Claude)은 실패 유형의 대표 사례와 동적 대화만 본다.

| 파일 | 역할 |
|---|---|
| `sets/new.json` | 신규 평가셋 110개(2026-11-26, 코드 수정 전 작성). 기대값은 SQL 정답 사양이며 결과를 보고 바꾸지 않는다. |
| (저장소 밖) `D:/dev-qa-holdout/` | 비공개 검증셋 62개와 그 결과. 개선 담당 세션에 전달하지 않는다. |
| `sql.mjs` | 정답 확인용 읽기 전용 SQL(dev-sqlserver, 비밀번호는 컨테이너 환경변수). |
| `run.mjs` | 실제 API 호출 + 자동 채점(의도 경로·되묻기·수치·원문 조건·환각·권한). 결과를 이어서 기록, `REGRADE=1`은 재호출 없이 재채점. |
| `analyze.mjs` | 실패를 원인 신호·심각도(사실 오류 우선)·계층으로 묶어 건수와 대표 사례만 출력. |
| `semantic-review.mjs` | 자동 통과 중 의미상 실패(답변 없음, 있는데 없다고 함, 동명이인 합산) 의심 사례 표시. 확정 여부는 결과 파일의 `review`에 기록. |
| `session.mjs` | 동적 연속 대화 한 턴 실행·판정 기록(`--verdict n pass|partial|fail "근거" first|followup|retry [repeat]`). 최초 실패 판정은 바꾸지 않는다. |
| `sessions-report.mjs` | 세션 집계: 최초 응답·후속·재질문 복구율, 반복 오류, 사실 오류. |
| `llm-probe.mjs` | LLM 의도 분석 능력 측정(현재 해석 경로 vs 구조화 슬롯 추출). 신규 평가셋 실패 질문만 사용. |
| `suite.mjs` | 기존 회귀 + 신규(+ `--holdout`)를 40개 단위로 실행하고 분석까지 한 번에. |

## 실행

업무 상태 검증은 로컬 데모(`localhost:15174`, `ttech_demo`)를 사용한다. 독립 SQL 정답을 먼저 저장하고 인증 API와 실제 화면을 대조한다. 셸에 Playwright가 설치되어 있거나 `PLAYWRIGHT_MODULE_PATH`가 지정되어 있어야 한다. 기본 브라우저는 Edge이며 데모 시드와 다른 비밀번호는 `STRESS_PASSWORD`로 전달한다.

```text
node scripts/assistant-eval/stress/work-status.mjs a02 db
node scripts/assistant-eval/stress/work-status.mjs a02 api
node scripts/assistant-eval/stress/work-status.mjs a02 browser
```

작업에 따라 `a01`, `a02`, `a03`, `a04`, `b01`, `c01`, `c02`, `d01`, `e01`, `f01`, `g01`을 선택한다. 검증 상세는 시스템 임시 폴더의 `ttech-work-status/<작업>`에 저장한다.

```bash
cd scripts/assistant-eval/stress
export STRESS_URL=http://127.0.0.1:18171 STRESS_PASSWORD=<데모 비밀번호>   # 새 코드 + ttech_demo
export EVAL_URL=http://127.0.0.1:18170 EVAL_PASSWORD=<평가 DB 비밀번호>     # 기존 평가셋(ttech_rag_eval), 선택
node suite.mjs --label 2026-12-01            # 개선 세션: 신규·기존만
node suite.mjs --holdout --label 2026-12-01  # 별도 평가 세션에서만
node sessions-report.mjs --out results/sessions-summary.json
```
기준일이 바뀌면 `STRESS_TODAY`로 고정하거나 정답(상대 날짜)이 자동으로 다시 계산된다. 데모 데이터는 시드 시점 기준 상대 날짜라 시드를 다시 하면 수치가 달라질 수 있다.

## v2 채점과 시험 모드 (2026-11-30, R8)

- v1 채점(`run.mjs`)과 기대값(`sets/new.json`, 비공개 세트)은 그대로 보존한다. 정답 SQL은 `truth.mjs`로 옮겼고 v1 재채점 결과는 110문항 전부 동일했다.
- `run.mjs`는 응답의 `workSummary`(전체·상태별 건수), 모든 결과 페이지의 원문 경로(`allRoutes`), 엔진·결정 헤더를 함께 저장한다. 응답 시간은 첫 응답만 잰다.
- `grade-v2.mjs`: 저장된 응답을 다시 채점한다. 구조화 전체 건수와 독립 SQL 비교, 0건의 구조 판정, 자연어와 구조화 결과의 모순 검사, 사실 검사가 없는 문항은 `review`로 분리.
  `STRESS_TODAY=<기준일> node grade-v2.mjs sets/new.json <결과.json> --overlay sets/new.v2.json --out <v2.json>`
- `sets/new.v2.json`: 공개 110문항의 고정 날짜·고정 수치·검사 누락을 문항별 사유와 함께 보정한 오버레이. 비공개 세트에는 오버레이를 만들지 않고 공통 규칙만 적용한다.
- 백엔드 시험 모드(`backend-next`): `npm test`(legacy), `npm run test:trained`(학습 모델 D, 기록된 실제 BGE-M3 벡터 `testing/fixtures/nlu-embeddings.json`, 알려진 결함 목록 `testing/trained-baseline.json` 대비 새 실패 차단), `npm run test:fallback`(임베딩 없음, 모델 C). 새 시험 문장의 벡터는 `node testing/run.mjs record`로 모은 뒤 `testing/record-embeddings.mjs`로 기록한다.
- 구조 검증(`expect.work`): `{ spec: truth 조건(team, company, companies, excludeCompany, status, range, field, personal: exclude|own|only), conditions: { team, companies, keyword, exclude, status, period, field } }`.
  정답 업무 ID·상태별 건수(`truth.mjs` `expectedWork`)와 모든 결과 페이지의 ID, 실제 실행 조건(`context`)을 비교한다. 모든 응답의 반환 ID는 인증 계정의 열람 가능 집합(`visibleWork`)과 개인 업무 소유자를 확인한다.
  페이지 수집 오류·건수 불일치는 fail, 수집 한도 초과·구조화 결과 없음·건수 전용 응답의 ID·의미 검토는 review.
- 채점기 자체 검증: `sets/v2-verify.json`(공개 사례)을 데모에서 수집(`run.mjs`)한 뒤 `STRESS_TODAY=<기준일> node verify-v2.mjs`가 정상 응답과 의도적 변형 오답의 기대·실제 판정을 비교한다.
