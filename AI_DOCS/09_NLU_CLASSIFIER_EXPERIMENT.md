# 학습 NLU 엔진 — 구조·결과·재학습·롤백 (2026-11-27)

이전 판의 "경량 지도학습 분류기 비교 설계"를 실제로 수행한 결과 문서다. 결정 배경: 사용자와 합의한 "보이는 해석 기반 하이브리드" 방향(명확하면 즉시 실행, 기본 정책이 있으면 해석 표시 후 실행, 결과를 바꾸는 조건이 불명확하거나 모순이면 실행 전 확인). 초기 NLU 최적화는 v2 재학습으로 종료했다(사용자 지시). 이후 개선은 사용자 브라우저 사용 결과와 검수된 피드백으로 한다.

## 1. 실행 경로 (NLU_ENGINE=trained)

```
질문 → 결정론 정규화(별칭·기간 오타·'모레') → 학습 NLU(Node, BGE-M3 임베딩+TF-IDF 결합 LR 9개 헤드 + 문자 CRF)
 → 확인 질문 답/새 질문 판정(대기 항목을 실제로 채워야 답) → 후속 판정(모델 대화 헤드 + "그중"/조건만 담은 짧은 말)
 → 도메인 확신 부족이면 확인(LLM 후보 선택은 역할 플래그로만) → 검증된 질문 저장소(확신 낮은 의미 필드만 보조)
 → 도메인별 기존 실행기: 업무(assignedWork·aggregateWork·decomposeQuestion), 회의, 결재, 보고서, 조직, 브리핑(teamBriefing), 대화·안내·지원 밖
 → 업무 판정 게이트: 해석 못 한 내용어+대상 없음 → 확인 / 결정론 상태 파서와 양립 불가 → 확인 / 상태 확신 부족+결과 차이 → 확인
 → Query Plan 검증(workPlanFromFilters) → prepareWork(팀·담당자·업체를 권한 범위에서 DB 확인) → SQL → 답변 + 해석 칩 + 피드백
```

- 원문 검색(document)·변경 이력·"그거…" 참조 질문은 기존 RAG·이력·참조 경로에 위임한다.
- 모델은 권한·개체 ID·SQL을 정하지 않는다. 해석 수정(override)은 허용 값 목록만 받는다(`validateOverride`).
- 응답 헤더: 기존 `X-Assistant-Mode/Outcome` 유지 + `X-Assistant-Engine`(모델 버전), `X-Assistant-Decision`(execute|confirm|clarify|unsupported).

| 파일 | 역할 |
|---|---|
| `backend-next/nlu/labels.json` | 라벨 스키마 nlu-1 (Query Plan V1 값에 대응) |
| `backend-next/nlu/data/` | 생성기(`banks.mjs`, `generate.mjs`), 검사(`check.mjs`), 수작성셋(`handwritten-src.mjs`), 검수 표본(`review-sample.md`) |
| `backend-next/nlu/train/` | `train.py`, `features.py`, 일회용 학습 이미지 `Dockerfile` |
| `backend-next/nlu/models/` | 채택 모델 JSON(가중치 float32 base64, pickle 없음). `v1/`, `v2/`는 비교용(git 제외) |
| `backend-next/nlu/runtime/` | Node 추론(`model.mjs`), 임베딩(`embed.mjs`), 진입점(`analyze.mjs`), 파리티 테스트 |
| `backend-next/nlu/eval/` | 오프라인 평가(`offline.mjs`), LLM 역할 측정(`llm-roles.mjs`) |
| `backend-next/nlu/registry/verified.jsonl` | 검증된 질문 저장소(시드 21건: 110문항 중 독립 SQL 통과 문항) |
| `backend-next/nlu/feedback/` | 개발 전용 trace·피드백 JSONL(git 제외), 검수 도구 `review.mjs` |
| `backend-next/team/assistant-frame.mjs` | 프레임·정책 기본값·후속 병합·확인 판정·해석 칩(순수 함수, 단위 테스트 7개) |
| `backend-next/team/assistant-llm-roles.mjs` | LLM 역할 어댑터(select / clarify / split), 닫힌 스키마 + 서버 검증 |
| `backend-next/team/assistant-verified.mjs`, `assistant-nlu-log.mjs` | 저장소 검색, 마스킹 로그·피드백 |
| `team-assistant.mjs` `trainedAnswer` | 판정 게이트·실행기 연결 |
| `frontend/src/pages/WorkAssistant.tsx` | 해석 칩(대안 클릭 시 override 재전송), 피드백 버튼 |

## 2. 데이터 (합성, 실제 업무 원문·개인정보 없음)

- 학습 2,400 / 검증 451 / 평가 450 / 수작성 100. 생성 seed 20261127, 재생성 `node nlu/data/generate.mjs && node nlu/data/check.mjs nlu/data/handwritten.jsonl`.
- 표현 은행을 해시로 train/eval 풀로 나눠, 검증·평가 문장은 학습에서 보지 못한 표현을 반드시 포함한다. v2는 상태를 "상태 단어 × 연산자(제외·합집합·둘 다 아님·만)" 조합으로 생성하고, 업체명은 절차적으로 생성한다.
- 검사 결과: 분할 간 정확 일치 0, 근접 중복(문자 3-gram Jaccard ≥ 0.9) 0, 모순 라벨 0, span 오프셋 오류 0.
- **오염 고지**: 수작성셋 v1은 오류 분석에 사용했고, v2 평가셋·수작성셋은 v1/v2 모델 선택에 사용했다. 따라서 아래 합성 수치는 독립 평가가 아니다. 독립 평가는 사용자 브라우저 테스트로 한다.
- 라벨 검수 표본 100건: `backend-next/nlu/data/review-sample.md` (사용자 검수 대기).

## 3. 모델 (채택: v1 분류 헤드 + v2 CRF)

| 변형 | v1 검증 매크로 F1 평균 | v2 검증 |
|---|---|---|
| A 단어 TF-IDF+LR | 0.753 | 0.728 |
| B 문자 TF-IDF+LR | 0.866 | 0.805 |
| B-svm 문자+LinearSVC | 0.876 | 0.807 |
| C 단어+문자 LR | 0.867 | 0.801 |
| D 결합+BGE-M3(Ollama, 고정)+LR | **0.917** | **0.868** |

- D 채택(C 대비 +3%p 이상일 때만 채택 규칙). 임베딩이 800ms 안에 오지 않으면 텍스트 전용 C 모델로 분석한다.
- v2 평가셋 비교: 프레임 전체 일치 v1 58.8% / v2 53.1%, 상태 72.6% / 68.7%, 업체 span 재현율 47.2% / 60.6%, 키워드 42.2% / 62.7% → v1 헤드 + v2 CRF 조합.
- 보정: 헤드별 온도(검증셋 NLL). ECE 예: 의도 0.207 → 0.014, 도메인 0.046 → 0.011.
- Python/Node 파리티: 확률 최대 차이 5e-6, CRF 태그 완전 일치(`node --test nlu/runtime/parity.test.mjs`).
- 해시(SHA-256 앞 16자): `nlu-model.json` 35b55dc1d0dfeebe, `nlu-model-text.json` ccb8e54f3b1ff7a2. 버전 `nlu-1-D-6724fc9800a1acb1+crf-v2`.
- **재현성 주의**: 채택한 분류 헤드는 v1 데이터(데이터셋 해시 6724fc9800a1acb1)로 학습했다. 이후 생성기를 v2로 바꾸면서 v1 데이터 파일을 덮어써 보관하지 않았다. 현재 `nlu/data`는 v2(train a5659cc7ac1f3d6c, val ca214727dbf2cac7, test 2dc541016613c11b)이며 CRF는 v2 데이터로 학습했다. 지금 재학습하면 v2 헤드가 나오고, v2 헤드는 프레임 일치가 v1보다 낮았다(53.1% vs 58.8%). 다음 재학습 전에 v2 헤드 + 승인 피드백으로 학습한 모델을 현재 모델과 비교해 교체 여부를 정한다. v1 모델 파일은 `nlu/models/v1/`에 보관한다.
- 학습 시간: v1 89초(임베딩 캐시 후), v2 25분(신규 문장 3,073건 임베딩 126ms/건 포함). 컨테이너 2GB·4 CPU 제한, 실사용 메모리 약 300MB.

## 4. 합성 평가 (채택 모델, 참고치)

| 헤드 | v2 평가셋(450) | 수작성(100, 개발용) |
|---|---|---|
| 도메인 | 98.6% | 96.7% |
| 의도 | 91.1% | 91.1% |
| 상태(업무만) | 72.6% | 80.3% |
| 지연 | 99.1% | 99% |
| 범위 | 98.2% | 100% |
| 대화 행위 | 98.9% | 98% |
| 검색 대상 여부 | 86.9% | 96% |
| 프레임 전체 일치 | 58.8% | 67.8% |

목표(도메인 98·의도 95·상태 98) 중 도메인만 근접. **상태 의미(특히 부정·제외 조합)가 가장 약하다.** 이를 판정 게이트(결정론 상태 파서와의 양립 검사 → 확인 질문)와 해석 칩으로 보완한다. 모델 자체를 더 학습하지 않았다.

## 5. LLM 역할 측정 (qwen2.5:1.5b, 모두 비활성)

| 역할 | 결과 | 시간 | 결정 |
|---|---|---|---|
| 상태 후보 선택(검증셋 불확실 22건) | NLU 1순위 정답 8. LLM: '해당 없음' 14, 선택 8 중 정답 7 | p50 1.4초, 첫 호출 7.6초 | 끔(확인 질문 36% 감소 vs 오답 1건, 표본 작음) |
| 도메인 후보 선택 | 해당 문항 0건 | - | 끔(측정 불가) |
| 확인 질문 답 판정(12건) | 7/12 | p50 1.0초 | 끔(우연 수준) |

2026-12-01 재측정·활성화(개발 전용): judge 12/14(고정 시스템 문장 p50 0.9초), 적합성 통째 판단 5/10(미사용), 자유 문장화 3/3 사실 오류(미사용), compose는 서버 문장 순서 선택만. 개발 기본값 `judge,exclude,select,compose`, 질문당 최대 2회. 자세한 사용 조건은 `team/assistant-agent.mjs`·`team-assistant.mjs`의 semantic·composeLead.
켜기: `NLU_LLM_ROLES=select` 등. 더 좋은 모델은 `NLU_LLM_MODEL`로 바꾸고 `node nlu/eval/llm-roles.mjs`로 다시 측정한다. Ollama 메모리: 1.5B+BGE-M3 동시 적재 2.9GB/4GB.

## 6. 기능 플래그·롤백

- `docker-compose.override.yml`(개발 전용) backend: `NLU_ENGINE=trained`, `NLU_TRACE_LOG=true`, `NLU_EMBED_TIMEOUT_MS=800`, `NLU_LLM_ROLES=""`.
- 롤백: `NLU_ENGINE=legacy`로 바꾸고 `docker compose up -d backend`(dev-backend만 재생성). shadow는 기존 응답을 그대로 쓰고 신규 분석만 trace에 남긴다.
- 운영 compose(`compose.production.yml`)는 변경하지 않았다. 운영 기본값은 코드상 legacy다.
- 코드 롤백 지점: 로컬 브랜치 `wip/pre-nlu`(커밋 70a583f). 작업 브랜치 `nlu/trained`(미커밋).

## 7. 재학습 (검수된 데이터만)

1. 사용자가 화면의 👍/👎(+틀린 항목)로 피드백 → `nlu/feedback/feedback-*.jsonl`(pending, 이메일·전화·사람 이름 마스킹, 사용자 ID 해시).
2. `node nlu/feedback/review.mjs list` → `approve <traceId> status=open ... [--verified]` 또는 `reject`.
3. `node nlu/feedback/review.mjs retrain`이 출력하는 명령으로 `nlu/models/next/`에 학습 → 검증셋·110문항·`nlu-verify.mjs` 비교 → 악화 없을 때만 교체.
4. 사용자 독립 평가 질문은 승인·저장소에 넣지 않는다. 학습에 쓴 뒤에는 새 질문으로 다시 평가한다.
