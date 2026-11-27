# 현재 개발 상태 — 2026-11-26 KST 스냅샷

## 2026-11-27 P1·P2 업무 지원(읽기 전용) 추가

- 출근·퇴근 브리핑, 자동 보고서(일·주·월 × 개인·팀·전사, DB 집계 + 원문 인용), 업무 계획 추천(마감 순서·마감 몰림), 업무량·불균형 분석(배분 참고), 지연 위험. `team/assistant-planner.mjs`, AI 비서에서 자연어로 호출. 독립 SQL 대조 16/16, 110문항 97/110.
- 데이터가 없어 미구현: 시간 배분 스케줄러, 시간 충돌(정책 확인), 반복 업무 자동화, 알림 발송, 지연 원인 확정 → [05 P2 데이터 요구사항](05_BUSINESS_RULES.md).

## 2026-11-27 학습 NLU 엔진 개발 환경 적용 (S0~S6)

- 개발 백엔드(dev-backend)를 `NLU_ENGINE=trained`로 전환했다. 학습 NLU(BGE-M3+TF-IDF LR 9헤드, 문자 CRF) → 판정 게이트 → 기존 실행기. 해석 칩·수정·피드백 UI 추가. 상세 [09](09_NLU_CLASSIFIER_EXPERIMENT.md), 결과 [07](07_TEST_RESULTS.md).
- 110문항 회귀 trained 94/110(85.5%) = 기존 94/110. 응답 p90 212ms(기존 2,231ms). 데이터·권한·보안 검증 13/14(남은 1건은 오답 대신 확인 질문), 브라우저 7/7.
- 미완료: 사용자 독립 브라우저 평가, 라벨 표본 검수, P2 기능(스마트 스케줄러·분석·추천)은 구현하지 않았다.

## 2026-11-27 P0-A-04 완료

- 업무 상태 포함·제외 집합을 검증된 조건으로 SQL에 전달한다. B-01은 지정 기간과 현재 누적 정책의 충돌을 재현했다. [검증 결과](07_TEST_RESULTS.md)

## 2026-11-27 P0-C-02 완료

- 상태 무관·미완료·미착수 표현과 일반 업무 명사를 검색어에서 걷어내고, 업체·업무명은 유지한다. [검증 결과](07_TEST_RESULTS.md)

## 2026-11-27 P0-A-03 완료

- 미완료·미착수 부정절을 상태로 읽고 검색어와 시작일 기준에서 제거한다. 상태 집합 제외는 P0-A-04에 남겼다. [검증 결과](07_TEST_RESULTS.md)

## 2026-11-27 P0-A-02 완료

- 명시 상태 5종을 확인하고, ‘착수 전’을 대기 조건으로 적용할 때 검색어에서도 제거하도록 수정했다. [검증 결과](07_TEST_RESULTS.md)

## 2026-11-27 P0-A-01 완료

- 업무 목록 기본 상태를 완료 포함으로 변경했다. 해야 할 일·남은 업무는 미완료로 처리한다. 관련 단위·데모 인증 API·Playwright 검증은 [테스트 결과](07_TEST_RESULTS.md)에 있다.

## 2026-11-27 읽기 전용 환경 점검
- 후속 승인으로 `ttech-demo-assistant-index`를 일시 중지하고 `dev-sqlserver`를 기동했다. SQL Server는 healthy, 인덱서는 paused, 평가 AI는 running으로 확인했다. 개발망의 다른 실행 구성 중 데모 백엔드는 자동 마이그레이션/AI 질의 로그가 꺼져 있으며, 로그인·로그아웃과 업무 변경 라우트에는 요청에 따른 쓰기 경로가 있다. 프론트는 데모 백엔드 프록시, 평가 AI에는 SQL Server 연결 설정이 없었다. 운영 컨테이너는 별도 네트워크에 있었다.
- 기동 전 재확인: `dev-sqlserver`는 `dev_default`의 `sqlserver` 별칭, 내부 1433, 호스트 포트 미게시, `dev_sqlserver_data` 마운트다. 평가 AI는 같은 네트워크의 내부 8000, 호스트 포트 미게시, 마운트 없음이다. 운영 SQL Server는 별도 `ttech-production_default`와 `ttech-production_sqlserver_data`를 사용한다.
- 승인 후 `ttech-rag-eval-ai`만 기동했고 컨테이너 내부 `/health`가 HTTP 200을 반환했다. `dev-sqlserver`는 중지 상태다. 이미 실행 중인 `ttech-demo-assistant-index`가 같은 데모 DB에 `SQLSERVER_AUTO_MIGRATE=true`로 반복 접속하며, 실제 컨테이너 이미지의 초기화 함수에 DDL 경로가 있다. 데모 인덱서 일시 중지 승인을 요청했다.
- 데모 백엔드 `p1-a4` 및 프론트 실행 중. 백엔드는 `dev_default`의 `sqlserver` / `ttech_demo`를 가리키며 자동 마이그레이션은 꺼져 있다. 회의 건수·목록 플래그는 켜져 있다. 같은 네트워크에서 개발 SQL Server는 종료(137), 평가 AI는 종료(255) 상태였다. 운영 SQL Server는 별도 네트워크에 있었다.
- Docker 이미지 28개(16.92 GB), 컨테이너 30개(실행 11개), 로컬 볼륨 12개(11.36 GB), 빌드 캐시 26.63 GB. 디스크 여유 C: 5.62 GiB, D: 141.07 GiB.
- 백엔드 롤백용 컨테이너 두 개와 해당 이미지 태그를 확인했다. 개발 SQL Server의 데이터 볼륨은 `dev_sqlserver_data`이며, 별도 DB 백업 존재와 복원 가능성은 미확인이다. 정리 대상 및 삭제 영향 조사는 V1 핵심 검증 완료 뒤 진행한다. 삭제와 Caddy·인증서 변경은 승인 전 보류한다.

출처: 기존 `docs/TEMP_HANDOFF.md`의 사용자 실행 이력, 기존 `docs/AI_MASTER_PLAN.md`, 최근 사용자 실사용 오류. 이 파일은 라이브 PC 재확인이 아니다. 다음 재개 지점은 V1 PHASE 0. 전체 완성도 약 45%는 과거 정성 추정이며 사용 금지(출시 판단 지표 아님).

## 기능 상태
| 영역 | 마지막 확인 상태 |
|---|---|
| 인프라/SQL/Qdrant/Ollama/BGE-M3/ONNX | 기본 구축 |
| 인증/권한 | 기반 구현, 회의·결재 대상 테스트 통과; 전 도메인 검증 아님 |
| Query Plan/Tool | 회의·결재 적용, 전 도메인 공통화 미완료 |
| 회의·결재 건수/목록 | P1-A3/A4 실제 데모 API 검증 완료; 목록 UI 링크 최종 확인 필요 |
| 업무 조회/통계/담당자 | 기존 구현 있음, 조회 정합성 및 자연어 의미 개선 필요 |
| 조직/인원/직책 | 기존 구현 있음, 약칭/직책/제외 조건 오류 존재 |
| RAG | 기본 구현, 업체·팀·기간·권한/근거 일치 검증 필요 |
| 브리핑/보고서/일정 | 기존 부분 구현, 출시 범위 미검증 |
| 문맥/복합 질문 | 문맥 오염 사례, 공통 구조 미완료 |
| 스마트 스케줄러/고급 분석 | 추가 구현 및 검증 필요 |
| 독립 평가/부하/운영 | 미완료 |

## 환경 (재확인 필요)
Windows PowerShell, `D:\dev`, Git SON3211111/ttdev main(과거 기준), 미커밋 변경 다수. React/Vite, Next.js/Node, Python AI, SQL Server, Qdrant, Ollama qwen2.5:1.5b, BGE-M3, ONNX reranker. CPU only. RAM 약 15.73GiB, Docker 한도 약 7.623GiB, Ollama 4코어/4GiB(이전). 3B 다운로드 이력 있으나 활성 전환 미확인. 마지막 C 여유 4.18GB, D 140.22GB(재확인).
| 환경 | 프론트 | 백엔드 | DB |
|---|---|---|---|
| 개발 | 5173 | 18080 | appdb |
| 데모 | 5174 | 127.0.0.1:18160 → 8080 | ttech_demo |
| 운영(변경 금지) | 8443 | 별도 운영 | ttech |

데모 백엔드 `ttech-demo-backend`, 이미지 `ttech-demo-backend:p1-a4`; 프론트 `ttech-demo-frontend`, `dev-frontend`, API_TARGET=http://ttech-demo-backend:8080. 네트워크 dev_default, SQLSERVER_HOST=sqlserver, SQLSERVER_DATABASE=ttech_demo, SQLSERVER_AUTO_MIGRATE=false, ASSISTANT_QUERY_LOG=false, AI_SERVICE_URL=http://ttech-rag-eval-ai:8000. **ttech-rag-eval-ai를 중지하지 않는다.** ASSISTANT_MEETING_COUNT_V1=true, ASSISTANT_MEETING_LIST_V1=true(마지막 배포 기준).
백업 `ttech-demo-backend-backup-20261126-155046`(이전 P1-1), `ttech-demo-backend-backup-20261126-155922`(P1-A3) 보존, 실제 존재 확인. 수동 컨테이너 교체 이력; Compose/재부팅 복구 미검증, 기존 보안·자원 옵션 완전 복제 여부 미검증. 비밀 파일 빌드 컨텍스트 제외 확인. Node 데모 24.22.3(RegExp.escape 지원), 과거 Node22 별도 테스트 실패는 환경 차이 구분.

## 최신 검증 요약
전체 단위 280개/278 PASS/0 FAIL/2 TODO. 실제 회의 DB 18/18, A3 API 28/28, A4 API 51/51(P50 13.2ms/P95 23.9ms). A3 110문항 자동 98/110, A4 110 전체 미확인. 이전 엄격 의미 66/110, 과거 holdout 32/62. 상세/분모는 07. 전체 정확도로 해석 금지.

## 미확인 및 즉시 확인
- 최신 Git/실행 환경/백업/기준일/자원, 현재 소스와 실제 이미지 일치, 기존 18170/18171 bridge 상태.
- P1-A4 전체 110문항 및 브라우저 링크, 현재 독립 평가, 권한의 도메인별 검증.
- 문맥 핫픽스 사용자 적용 보류; 현 소스에 있는지 확인 후 판단(무조건 덮어쓰기 금지).
- 업무 예정 10건 응답과 실제 화면의 차이 원인 미확정. 기존 정책 충돌(05/06). 조회 정책과 독립 정답 확인이 첫 작업.
