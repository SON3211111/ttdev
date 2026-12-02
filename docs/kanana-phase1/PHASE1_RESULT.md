# Kanana-2 3B Phase 1 측정 결과 (2026-11-30, 중단됨)

사용자 지시로 도입 작업을 중단했고, 모델과 변환 도구는 삭제했다. 이 폴더에는 측정 기록과 라이선스 확인 기록만 남긴다.

## 모델
- 원본: kakaocorp/kanana-2-3b-instruct, revision 6a5d7889964c4c590299d16e309eabab1f73f8a9
- 구조: Qwen3ForCausalLM 일반(dense) 구조, 32층, 3.51B 파라미터, 어휘 128,256, YaRN(factor 40, original 4096)
- 원본 SHA-256: 두 파일 모두 HF LFS 값과 일치
  - model-00001-of-00002.safetensors 879fd56f37b7452f34208ea99be40ac2c8ebcd36db636fe953303a753314171d
  - model-00002-of-00002.safetensors 76d38f1e8aff33a43fe038888b9c041cec6d6cbfe735e3368bcea3536b11f186
- 변환: llama.cpp b12855(9a278b0)의 convert_hf_to_gguf로 F16 GGUF를 만든 뒤 llama-quantize로 Q4_K_M(2,056 MiB, 4.92 BPW)으로 양자화
  - Q4_K_M SHA-256 2b4fe47f4de000024427e99ab09a0f5c5b62204d063ed10f96caabf95a2bb129
  - 토크나이저는 llama.cpp의 kanana2 pre-tokenizer로 인식, YaRN 메타데이터 보존
- 채팅 템플릿: Modelfile.txt
  - 공식 jinja 템플릿을 llama.cpp `--jinja`로 렌더링한 결과와 비교해 프롬프트 토큰 수(40)와 greedy 출력이 일치

## 속도 (Ollama 0.40.16 컨테이너, CPU 4개 제한)
| 항목 | 값 |
|---|---|
| 기본 스레드 | 출력 4.4–7 tok/s, 질문당 14–49초 (spike-ollama.log) |
| num_thread=4 | 출력 8.5–9 tok/s, 질문당 11–25초 (spike-ollama-t4.log) |
| 예시 포함 프롬프트 약 560토큰, 출력 30–53토큰, 예열 후 | **질문당 4.4–7.4초** (spike2.log) |
| 첫 호출(로드 + 고정 프롬프트 처리) | 36–44초 |
| 참고: Windows 네이티브 llama-bench | pp512 약 50 tok/s, tg64 14–16 tok/s |

## 메모리
- Kanana만 적재: dev-ollama 3.66 GiB / 4 GiB
- BGE-M3와 함께 적재: 3.84 GiB / 4 GiB (한도에 근접)
- 변환과 네이티브 서버 실행 중 Windows 여유 RAM이 1.3 GB까지 떨어졌고, pagefile.sys가 약 9.3 GB에서 13.8 GB로 늘었다(C 드라이브 감소의 주원인).

## 의미 분석 품질 (새로 만든 8문장, 평가셋과 무관)
- JSON 스키마로 출력을 강제했을 때: 8문장 모두 clarify, 도메인 오류, 시스템 지시문을 근거 구절로 복사 → 사용 불가
- 예시 포함 일반 JSON 출력일 때: 통과 2 / 부분 2 / 실패 4
  - 실패 유형: 미완료 조건 누락, 간접 표현(기한 초과) 미해석, 모호한 지시어를 되묻지 않고 조건을 지어내 실행, 개인 업무를 문서 도메인으로 오분류
  - 부분 유형: 완료일·그룹 누락, ADD 후속 질문에서 이전 기간 조건 소실
- 결론: 프롬프트만으로는 실행 기준에 미달. 업무 특화 학습(GPU 필요) 또는 범위 축소가 필요하다는 판단에서 중단했다.

## 라이선스 확인 (KANANA_LICENSE.txt, Kanana Open License)
- 자체 서비스 개발·운영은 상업 라이선스 없이 허용(4.2조)
- 제3자 대상 API·클라우드, SI·구축형, 온디바이스 제공은 별도 상업 라이선스 필요(4.1조)
- 배포·공개 시 의무(3.1조): 라이선스 사본 제공, 수정 표시, Notice 문구, "Powered by Kanana" 표시, 파생 모델 이름에 "Kanana" 접두
- 카카오 Responsible AI 가이드라인 준수(2.2조)
- 사내 화면이 '공개(disclose)'에 해당하는지는 법무 확인이 필요

## 재사용 후보 (미변경)
- backend-next/team/assistant-ollama-plan.mjs (shadow planner)
- 그대로 쓸 수 있는 것: Query Plan 검증, 취소 신호, 출력 잘림 거부
- 연결하려면 바꿔야 할 것: 허용 모델 목록, 127.0.0.1 고정 주소(컨테이너는 http://ollama:11434 사용), num_thread 지정
