# EXPERIMENT_PLAN — Oracle 평가 실행 계획 (첫 승인 지점)

상태: **승인 대기. A0/A를 포함한 본 실험은 실행하지 않았다.** 기준 문서는 `AI_DOCS/SPEC.md`다. 요청에는 `AI_DOCS/oracle_eval/SPEC.md`로 적혀 있지만 실제 파일은 `AI_DOCS/SPEC.md`에 있다. 경로·주입 지점은 PIPELINE.md, 정답 판단 항목은 GOLD_REVIEW.md에 정리했다.

## 1. 실제 구조에 맞춰 재정의한 실험

활성 경로에는 독립된 도메인·의도 분류기도, 전 도메인 공통 Query Plan도 없다. 정규식 분기가 순서대로 이어지고, 업무 도메인에서는 work filters가 Plan 역할을 한다. LLM은 RAG로 넘어간 질문에서만 호출된다. 이에 따라 SPEC 6절의 실험을 다음과 같이 바꾼다.

| ID | 실제 개입(실험 하네스 전용, 원본 무수정) | 바뀐 점과 한계 |
|---|---|---|
| A0-iso | **이미지 p1-a4의 코드**와 eval-ai 이미지 프롬프트(:8000)로 실행. 프로세스 안에서 실행하고 시각 고정 | HTTP 서비스와 같지 않다. 세션 검증은 대체한다(§3). ‘실제 서비스 그대로’라고 표현하지 않는다. |
| A | **현재 소스**와 소스 프롬프트(p0_eval_main, :8001)로 실행. 나머지 통제는 A0-iso와 같다 | 비교 기준 |
| ROUTE (B+R 통합) | `classifyIntent`, `smallTalkKind/Reply`, `orgQuestion`·`meetingQuestion`·`approvalQuestion`, `assigneeWorkQuestion`을 정답 분기로 고정 | 도메인 분류와 라우팅이 같은 술어라서 분리할 수 없다(복합 개입). 내부 분기(보고서·분해·인원수·권한 질문)가 먼저 가로채면 `INJECTION_PREEMPTED`로 기록한다. |
| C | `extractConditions`·`workQuestion` 출력의 팀·사람·업체(keyword), `resolveTeam`·`resolveWorkSubject`를 정답 값으로 교체 | 원래 출력을 구한 뒤 개체 필드만 바꾼다 |
| D | C에 더해 period·dateField·status·exclude 교체 | |
| E | 업무: `workQuestion`이 정답 filters를 반환하고 분류는 work 경로로 보낸다. 회의·결재: `execute` 경계에서 정답 v1 plan을 주입하고, 하네스가 `validateQueryPlan(gold)`를 따로 호출해 `PLAN_VALIDATOR_REJECTED_GOLD`를 기록한다 | 조직·보고서·인원수에는 Plan 구조가 없어 해당 없음(N/A) |
| F-SQL | db `query` 래퍼가 해당 실행기의 주 SELECT 결과를 정답 행(같은 projection)으로 대체한다. 회의는 execute 출력을 대체한다 | 주입 뒤에도 행 검증·집계·답변 생성은 남는다. 업무 행 projection을 맞추는 일은 하네스 구현 위험이다. |
| F-RAG | `vectorHits`·`rerankScores`를 정답 원문의 경로·지문·순위로 대체한다 | 키워드 SQL은 그대로라서 복합 개입이다. Q26은 근거 변별력이 없어 경로·인용만 본다. |
| DIALOGUE | 요청 본문의 `context`·`clarification`·`references`에 정답 이전 상태를 넣는다 | 서비스 계약 그대로의 주입이다. 실제 이전 상태(A에서 앞 턴 응답으로 만든 값)와 비교한다. |
| 단독 Oracle | 누적 개선이 +3문항 이상인 단계 또는 상위 2단계를 단독으로 실행한다. ROUTE 단독이 분류만 바꾸는지 확인한다 | |

## 2. 표본과 반복

- Stage 1(A0-iso, A): 46턴 전부. 결정론적 경로는 1회, LLM 경로 후보 10턴(Q08, Q10, Q13, Q20, Q23, Q24, Q26, Q30, Q31, C2T2 — 과거 rag 경로 기록 기준 예측)은 3회씩 실행한다. 실제 LLM 도달 여부는 trace로 확정한다.
- Stage 2(누적 Oracle): A 실패 문항과 사전 지정 대조군 6개(Q03, Q05, Q15, Q16, Q25, C2T1). 표본은 A 실패 수에 따라 정하며 추정 24문항이다(과거 정밀 리뷰 실패·부분 비율 약 40% 기준). 대화 턴은 DIALOGUE에서만 쓴다.
- Stage 3: 단독 Oracle 2개와 ROUTE 단독 확인.
- 정답셋은 실험 전에 고정한다(v1.0 승인 시 버전명 `-draft` 제거, 해시 재기록).

## 3. 통제와 안전 설정

- 시각: 하네스 프로세스 안에서만 `Date`를 2026-11-26T10:00+09:00으로 고정. OS 시간은 바꾸지 않는다.
- DB: `ttech_demo`. db 래퍼가 SELECT/WITH가 아닌 문장과 DDL·DML을 차단한다. `SQLSERVER_AUTO_MIGRATE=false`, `ASSISTANT_QUERY_LOG=false`. 실험 전후 데이터 스냅샷(건수 5종)을 비교한다.
- 인증: HTTP 로그인을 하지 않는다(세션 INSERT/DELETE가 발생한다). `requireUser`·`currentUser`는 SELECT로 읽은 동일 사용자 레코드를 반환하도록 대체한다. 권한 판정(`canViewAll`·`viewerScope`·`resolveTeam`)은 원본을 그대로 쓴다. 기존 `p0-bridge.mjs`는 세션을 쓰므로 재사용하지 않는다.
- 모델: qwen2.5:1.5b(dev-ollama), temperature 0(interpretation·evidence). seed는 미지원(호출에 없음)이다. 모델 digest·양자화·컨텍스트 길이는 기동 뒤 `/api/show`로 읽어 기록한다. 리랭커 bge-reranker-v2-m3 int8 ONNX, 임베딩 bge-m3.
- 기록: 코드·이미지 해시, 프롬프트 해시(main.py), CPU·RAM·Docker 제한, 단계별 시간(timing.measure: scope·sql·vector·keyword·retrieval·interpretation·generation·recheck), LLM 호출 수(fetch 래퍼에서 계수). 첫 호출과 모델 적재 이후를 구분한다.
- 채점: `stress/run.mjs`의 규칙 채점(건수·근거 조건·누출·환각 패턴)을 재사용한다. Plan 필드 비교(status·dateField·period·team·exclude)를 추가한다. 의미가 애매한 경우는 수동 검토 목록으로 분리한다. LLM 채점은 쓰지 않는다.

## 4. 예상 실행량과 시간 (추정, 근거: 07·09 기록)

| 단계 | 실행 수 | LLM 생성 호출(상한) | 예상 시간 |
|---|---|---|---|
| Stage 0 준비·스모크 | 3 | ≤4 | 5–10분(모델 적재 19–47초 포함) |
| Stage 1 A0-iso + A | 2×(36+10×3)=**132** | ≤120 (실행당 해석 1+인용 1) | 10–40분 |
| Stage 2 ROUTE·C·D·E·F-SQL | 5×(16+8×3)=**200** | ≤240 (주입으로 SQL로 전환되면 감소, 실제 예상 60–120) | 15–60분 |
| Stage 2 F-RAG | ≈6×3=**18** | ≤36 | 3–10분 |
| Stage 2 DIALOGUE | ≈**14** | ≤8 | 2–5분 |
| Stage 3 단독 Oracle | ≈2×40=**80** | ≤96 | 6–28분 |
| **합계** | **≈447 실행** | **≤504, 예상 150–250** | **≈40분–2.5시간** |

호출당 시간 근거: 해석 프로브 p50 1.06초·p95 1.59초·첫 호출 19.1초. 1.5B 슬롯 프로브 p50 5.6초. 근거 인용 프로브는 24.7–29.6초로 12초 제한을 넘었다(07, AI_QA_PROGRESS). 그래서 인용 생성은 대부분 12초에 시간 초과로 끝날 가능성이 높다. 상한은 실행당 임베딩 3초 + 리랭크 4초 + 해석 16초 + 생성 12초, 약 35초다. 구조화 경로는 실행당 1초 미만이다(A3 P50 29ms). 같은 PC에서 운영 스택이 돌고 있어 시간은 참고값이다.

**축소안**(약 250회, 20–75분): A0-iso의 LLM 턴은 1회만, C는 D에 통합, 단독 Oracle은 상위 1개, F-RAG는 실패 RAG 문항만. 3회 반복은 A와 Stage 2의 LLM 경로 실패 문항에만 적용한다.

## 5. 승인이 필요한 항목

1. **정답 정책 4건**(GOLD_REVIEW §1: Q01 예정, Q22 점심 미팅, Q24 보고서 범위, C1T2 이번 주 기한 초과)과 복수 허용 8건의 허용 범위.
2. **환경 변경**: 정지된 `dev-ollama`, `dev-qdrant`를 `docker start`로 기동(재생성 아님). 데모 인덱서는 paused 유지. Qdrant 컬렉션 존재·건수를 읽기 질의로 확인한다. RAM 위험: Docker 한도가 약 7.6GiB이고 Ollama 4GiB에 운영 스택이 함께 실행 중이다.
3. **eval-ai 소스 프롬프트 프로세스**: 기존 `ttech-rag-eval-ai` 안에서 `/app/p0_eval_main.py`(소스와 해시 동일)를 :8001로 실행한다. 승인하지 않으면 A가 이미지 프롬프트를 써서 A0-iso와의 차이가 dialogue·team-assistant 두 파일로 줄어든다.
4. **임시 하네스 컨테이너**: `docker run --rm --network dev_default`, 이미지 `ttech-demo-backend:p1-a4`. 소스·하네스는 읽기 전용으로 마운트하고 출력은 private 경로로만 보낸다. DB 연결값은 데모 백엔드 env에서 출력 없이 전달한다. 호스트에서는 DB에 접근할 수 없다(포트 미게시).
5. **세션 검증 대체**(§3 인증)와 **프로세스 내 시각 고정**.
6. HTTP 원형 A0(18160 로그인)은 세션 쓰기가 생기므로 **실행하지 않기를 권고**한다. 대신 A0-iso를 쓴다.
7. private 경로 권한: `D:\AI_LAB_PRIVATE\oracle_eval`은 상속 ACL이라 로컬 Authenticated Users가 수정 권한을, Users가 읽기 권한을 가진다. 접근을 제한하려면 icacls 변경 승인이 필요하다. 현재 원본에는 데모용 가상 데이터(업무 ID·제목·가상 인명)만 있다.

## 6. 저장 위치와 Git

- 원본 정답·trace: `D:\AI_LAB_PRIVATE\oracle_eval\`(저장소 밖). 마스킹본: `AI_DOCS/oracle_eval/`.
- `AI_DOCS/`와 `scripts/assistant-eval/`은 **미추적이고 .gitignore에도 없다**(`git check-ignore` 결과 제외 아님). 마스킹 파일만 두지만 커밋 시 함께 올라갈 수 있다. .gitignore는 바꾸지 않았다.
- 하네스 코드는 승인 뒤 `D:\AI_LAB_PRIVATE\oracle_eval\harness\`에 만든다(서비스 코드와 분리).

## 7. 미검증 범위

dev-qdrant 인덱스 상태, dev-ollama 모델 적재, I-02가 이미지에서 재현되는지, 하네스의 F-SQL projection 정합성, 브라우저 상태 유지 동작, LLM 결정성(seed 없음). 정답셋은 데모 데이터 한 시점 기준이라, 시드를 다시 하면 무효가 된다.
