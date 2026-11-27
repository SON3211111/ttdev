# PIPELINE — 실제 AI 비서 처리 경로와 주입·쓰기 지점

기준: 2026-11-27 KST, 읽기 전용 확인. 소스는 `D:\dev` 작업 트리(미커밋 포함), 실행 대상은 `ttech-demo-backend:p1-a4`와 `ttech-rag-eval-ai`이다. 이 문서는 코드를 읽고 쓴 분석이다. 실험 실행 결과가 아니다.

## 1. 활성 구성과 소스/이미지 차이

| 구성 | 실행 상태(2026-11-27 확인) | 비고 |
|---|---|---|
| ttech-demo-backend (p1-a4) | Up, dev_default | `SQLSERVER_DATABASE=ttech_demo`, `AUTO_MIGRATE=false`, `QUERY_LOG=false`, 회의 건수/목록 V1 플래그 on, `AI_SERVICE_URL=ttech-rag-eval-ai:8000` |
| ttech-rag-eval-ai | Up | `AI_MODEL=qwen2.5:1.5b`, `OLLAMA_URL=http://ollama:11434`, 리랭커 ONNX 존재 |
| dev-sqlserver | Up(healthy) | 데모 DB의 `sqlserver` 별칭. 호스트 포트가 없다. |
| **dev-ollama (`ollama` 별칭)** | **Exited** | 데모의 임베딩·LLM 호출 대상. 현재 모든 LLM·임베딩 호출이 실패하고, 예외 처리 때문에 응답 없이 넘어간다. |
| **dev-qdrant (`qdrant` 별칭)** | **Exited** | 벡터 검색이 실패하면 키워드 검색으로만 처리된다. |
| ttech-demo-assistant-index | Paused | 유지(재개 금지) |
| ttech-production-* | Up, 별도 네트워크 | 접근·사용 금지(운영 Ollama 포함) |

소스와 이미지의 SHA-256(앞 12자리)을 비교했다. 일치하는 파일은 `assistant-work-query`, `slots`, `vector`, `insights`, `entities`, `meeting-count`, `meeting-tools`, `query-plan`, `smalltalk`, `evidence`, `decision-history`, `team-auth`, `team-org`, `team-reports`, `db.mjs`, `validation.mjs`이다. **다른 파일은 3개다.**

1. `team/team-assistant.mjs`(이미지 25ba78… / 소스 9ffd41…): 소스에는 완료 업무를 마감 강조에서 제외하는 11/27 로컬 수정이 들어 있다(07 기록).
2. `team/assistant-dialogue.mjs`(2d6360… / 60c591…): 소스에만 `standaloneCount` 규칙이 있다. 직전 확인 질문의 field가 team·subject일 때 "조회 영역+건수" 질문은 새 질문으로 처리하고 이어 붙이지 않는다. **I-02 문맥 오염과 직접 관련된다.** 이미지에서는 `솔개2팀 이번주 기한초과업무는 몇건이야?`에 직전 확인 질문 `이번달에`가 이어 붙는다. 이것은 코드를 읽고 세운 가설이며, 실행으로 재현하지 않았다.
3. `ai/main.py`(이미지 e1b0ad… / 소스 0ceafc…): 이미지에 `evidence_selection` 시스템 프롬프트와 JSON 형식 옵션이 없다. 백엔드가 `evidence_selection:true`를 보내도 이미지는 기본 생성 프롬프트로 처리하므로 인용 검증이 실패하고 추출형 원문 답변으로 바뀔 가능성이 높다. 소스와 같은 `p0_eval_main.py`(0ceafc…)가 컨테이너 `/app`에 있지만 실행되고 있지 않다(8001 미기동).

## 2. 요청 처리 순서 (`team-assistant.mjs` `assistant()` → `answerQuestion()`)

단일 NLU 모듈이나 단일 Query Plan 단계는 **없다**. 정규식 술어와 슬롯 추출이 순서대로 이어지고, 먼저 일치하는 분기가 응답한다. 각 분기가 자체 파싱과 SQL을 가진다.

| # | 단계(파일:함수) | 입력→출력 | LLM | 관측 가능 값 | 주입 가능성 |
|---|---|---|---|---|---|
| 0 | `assistant()` 요청 본문 | `{question, context, references, clarification}` | – | 요청 본문 | **가능(요청 본문)**: 대화 상태는 클라이언트가 보관한다(WorkAssistant.tsx). context는 새 값이 없으면 이전 값을 유지하고, clarification은 직전 응답의 값만 쓴다. |
| 1 | `assistant-dialogue.continueQuestion` | 확인 질문의 응답 문자열 결합 | – | 결합된 질문 | 가능(모듈 대체) |
| 2 | `expandAliases`(work-query) | 약칭 치환 | – | 치환 질문 | 가능 |
| 3 | `smallTalkReply`/`helpQuestion` | 일반 대화·도움말 | – | mode=chat/help | 가능(smalltalk, insights 대체) |
| 4 | 주간보고 `weeklyReportQuestion`, 보고서 `allReportsQuestion` | 보고서 분기 | – | kind | **불가**(team-assistant 내부 상수) |
| 5 | `decomposeQuestion` → `answerParts` | 복합 질문 분해 | – | 부분별 결과 | **불가**(내부 함수), 출력만 관측 |
| 6 | `answerMeetingCount/List`(meeting-count) | 파싱 → `validateQueryPlan` → `execute` | – | plan(execute 인자) | **부분**: `execute`가 의존성 주입 인자다. 정답 plan 주입은 execute 경계에서 한다. 정답 plan의 검증은 하네스가 `validateQueryPlan`을 별도로 호출해 기록한다. |
| 7 | `headcountTarget`/`headcountRanking` | 인원수 | – | 응답 | **불가**(내부) |
| 8 | references + `referencePrefix` | 이전 원문의 마감·담당 | – | 응답 | 가능(요청 본문의 references) |
| 9 | 권한 질문 정규식 | 열람 범위 안내 | – | outcome=permission | 불가(내부) |
| 10 | `classifyIntent`(slots) + `assigneeWorkQuestion`/`orgQuestion`/`meetingQuestion`/`approvalQuestion`/`aggregateAsk` | 의도 순위 → 실행기 순회 | – | timing.intent | **가능**(slots·insights·work-query 대체). 단 4·5·7·9단계가 먼저 가로채면 효과가 없다. |
| 11 | `extractConditions`/`workQuestion`(work-query) | 팀·사람·기간·상태·제외·키워드 → **work filters**{name,team,keyword,exclude,period,status,dateField} | – | filters | **가능**. 업무 도메인에서 사실상 Query Plan 역할을 하는 값이다. |
| 12 | `prepareWork`→`resolveTeam`/`resolveWorkSubject`(entities) | DB로 개체 ID 확정, 권한 거부 | – | entities | 가능(entities 대체) |
| 13 | `workFilter`→`assignedWork`/`aggregateWork` | 고정 SQL과 바인딩 | – | SQL 파라미터, 행 | 실행기 자체는 내부 함수다. **db `query` 래퍼로 결과를 주입할 수 있다(F-SQL 경계).** |
| 14 | RAG `findSources`: 키워드 SQL + `vectorHits`(Ollama bge-m3 임베딩 + Qdrant) + `rerankScores`(eval-ai /rerank ONNX) | 원문 후보 최대 5건 | 임베딩 1회 | sources, topScore | vector·rerank 대체 가능, 키워드 SQL은 query 래퍼로 가능 |
| 15 | 원문이 0건이면 `interpretQuestion` | eval-ai `/generate interpretation` | **LLM 1회**(16초 제한, temperature 0) | 재작성 질문 또는 확인 질문 | 가능(dialogue 대체) |
| 16 | `factQuestion`/업무 원문/결정 충돌 → `recordEvidence` | 추출형 답변 | – | outcome | 불가(내부), 관측 가능 |
| 17 | 그 외 RAG: `/generate evidence_selection` → `requireUser` 재확인 → 원문 재조회 → `verifiedCitations` | 인용 답변 | **LLM 1회**(12초 제한) | outcome answered/record-evidence/sources-changed | fetch 래퍼로 관측·주입 가능 |
| 18 | `recordQuery` | 질의 로그 INSERT | – | – | env로 끈다 |

LLM 호출은 15·17단계 두 곳뿐이다. 1~13단계는 결정론적이다(정규식·SQL). 최초 시도에서 정한 분기로 대부분 끝나고, LLM이 개입하는 것은 RAG로 떨어진 질문뿐이다.

**활성 경로가 아닌 코드**: `assistant-nlu`, `assistant-ollama-plan`, `assistant-embedding-intent`, `assistant-axis-intent`, `assistant-legacy-rules`, `*-probe`, `assistant-intent-compare*`는 서비스 경로에서 import되지 않는다(실험 전용). `assistant-query-plan.validateQueryPlan`은 회의·결재 V1 라우터(6단계)에서만 쓰인다. **업무·조직·보고서·RAG 경로에는 형식적인 Query Plan과 검증기가 없다.** 따라서 E(정답 Plan)는 업무 도메인에서는 work filters, 회의 도메인에서는 v1 plan으로 정의를 바꾼다.

## 3. 주입 방법(실험 코드에서만, 원본 무수정)

- **모듈 대체**: Node `module.register` resolve 훅을 쓴다. 대상 모듈(work-query, slots, insights, smalltalk, dialogue, entities, vector, db, validation, team-auth)을 래퍼로 바꾼다. 래퍼는 원본의 export를 모두 다시 내보내고 지정한 함수만 정답 테이블로 덮어쓴다. 원본 파일은 읽기 전용으로 마운트한다.
- **주입 불가 지점**: team-assistant 내부 함수·상수(4·5·7·9·13·16단계와 분기 순서)는 바꾸지 않는다. 이 단계들이 정답 주입을 가로채면 해당 문항을 `INJECTION_PREEMPTED`로 기록한다. 내부 분기를 바꾸려면 서비스 파일 사본을 수정해야 하며, 이는 원본 수정 금지 원칙에 걸리므로 별도 승인 대상이다.
- **시각**: 하네스 프로세스에서만 `Date`를 고정(2026-11-26T10:00+09:00)한다. OS 시간은 바꾸지 않는다. `seoulToday`는 `new Date()`를 쓰므로 이 방식으로 처리된다.

## 4. 쓰기·외부 부작용 지점

| 지점 | 발생 조건 | 실험 시 통제 |
|---|---|---|
| `assistant_query_log` INSERT (team-assistant.mjs:705) | `ASSISTANT_QUERY_LOG≠false` | env false. 데모 DB에는 해당 테이블이 없다(SELECT 확인). db 래퍼가 SELECT가 아닌 문장을 차단한다. |
| 세션 INSERT/DELETE (team-auth.mjs:130–131, 177) | HTTP 로그인·로그아웃 | **HTTP 경로(A0 원형)는 로그인 자체가 쓰기다.** 기존 쿠키는 복원할 수 없다(07). 대안으로 프로세스 내 `requireUser`/`currentUser`를 SELECT로 읽은 동일 사용자 레코드로 대체한다. 세션 검증 단계를 대체하는 것이므로 승인이 필요하다. 권한 함수(`canViewAll`, `viewerScope`, `resolveTeam`)는 그대로 쓴다. |
| db.mjs 자동 마이그레이션(DDL) | `SQLSERVER_AUTO_MIGRATE≠false` | env false, db 래퍼 DDL 차단 |
| 기존 `p0-bridge.mjs` | 로그인 대체로 `team_sessions` INSERT | **재사용 금지**(세션 쓰기) |
| Qdrant | 질의는 읽기(`/points/query`). 색인 쓰기는 인덱서·`syncAssistantIndex`에서 발생하며 요청 경로가 아니다. | 인덱서 paused 유지 |
| Ollama/eval-ai | 생성·임베딩·리랭크는 데이터를 저장하지 않는다. 모델 메모리 적재 상태만 바뀐다. | dev-ollama·dev-qdrant 기동은 환경 변경이므로 승인 필요 |
| 업무 변경 라우트 | 비서 경로에서는 호출하지 않는다 | 해당 없음 |
| 하네스 산출물 | 결과 기록 | 저장소 밖 private 경로와 마스킹본만 |

## 5. 정답 조회(독립 SELECT) 경로의 한계

`scripts/assistant-eval/stress/sql.mjs`는 `docker exec dev-sqlserver sqlcmd -U sa`를 쓴다. 읽기 전용 DB 계정이 없어서, **SELECT/WITH로 시작하는지 확인하고 금지 키워드를 거르는 애플리케이션 수준 가드**에 의존한다. 문장은 `SELECT (… FOR JSON PATH)`로 감싸지므로 부속 질의가 아닌 문장은 구문 오류가 난다. 다만 DB 권한 수준에서 보장되는 것은 아니며, `INTO`는 금지 목록에 없다. 이번 정답 생성에는 직접 작성한 고정 SELECT 53개만 썼다.

## 6. 미검증 범위

- dev-qdrant 볼륨에 `ttech_ttech_demo_bge_m3_v2` 컬렉션이 있는지, 인덱스가 최신인지 확인하지 못했다(컨테이너 중지).
- dev-ollama에 qwen2.5:1.5b·bge-m3가 적재되어 있는지, 버전·양자화가 무엇인지 확인하지 못했다.
- 이미지 dialogue 차이로 I-02가 재현되는지는 실행하지 않아 미검증이다.
- 프론트 상태 유지 방식(context 유지, clarification 1턴)은 소스로만 확인했다. 브라우저에서는 확인하지 않았다.
- Ollama 호출에 seed가 없다. 생성 결정성은 temperature 0에 의존하며 보장되지 않는다.
