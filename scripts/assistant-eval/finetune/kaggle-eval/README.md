# Kaggle GPU 추론 이관 (2026-12-07)

질문 이해와 답변 생성 평가의 **LLM 원문 생성만** Kaggle GPU로 옮긴다. 서버 실행, SQL, 검산, 채점은 모두 로컬에서 한다.
Kaggle은 로컬이 기록한 `/api/chat` 요청 본문을 그대로 보내고, 받은 원문만 돌려준다. 프롬프트는 Kaggle 쪽에서 다시 만들지 않는다.

```
로컬 export.mjs ──requests.jsonl──▶ Kaggle kaggle-infer.ipynb ──outputs-<라벨>.jsonl──▶ 로컬 replay.mjs ──▶ 기존 채점 결과 파일
 (기존 채점 코드를 가짜 Ollama로 돌려     (같은 Ollama 버전·GGUF·Modelfile·         (가짜 Ollama가 기록된 원문을 돌려주고
  요청 본문을 받아 적고, 이름을 가명으로)   서버 설정, 요청을 순서대로 하나씩)          score-v2.mjs / generate.mjs를 고치지 않고 그대로 실행)
```

## 파일

| 파일 | 하는 일 |
|---|---|
| `export.mjs` | 작업과 세트를 받아 `upload/<라벨>/requests.jsonl`과 `manifest.json`을 만든다. 가명 대응표 같은 로컬 전용 파일은 `local/<라벨>/`에 둔다. |
| `kaggle-infer.ipynb` | Kaggle 노트북이다. Ollama 버전을 고정해 설치하고, GGUF sha256과 Modelfile 해시를 확인한 뒤, 요청을 순서대로 실행해 `outputs-<라벨>.jsonl`을 만든다. `make-notebook.mjs`로 다시 만든다. |
| `replay.mjs` | `outputs.jsonl`을 가짜 Ollama에 넣고 기존 채점 코드를 그대로 돌린다. 출력에 들어 있는 가명은 실제 이름으로 되돌린다. |
| `parity.mjs` | 두 `outputs.jsonl`을 비교한다. 원문이 바이트 단위로 같은지, JSON으로 읽었을 때 같은지, 항목별 속도를 낸다. |
| `local-infer.mjs` | 노트북 실행 셀과 같은 동작을 로컬 Ollama로 한다(동등성 비교의 로컬 쪽). |
| `lib.mjs` | 고정 엔진 표(`ENGINE`), 요청 해시, 가짜 Ollama, 가명 처리를 담는다. |
| `Modelfile.e2` | `ollama show ttech-planner-v2-e2 --modelfile` 출력에서 FROM 줄만 바꾼 파일이다. TEMPLATE과 PARAMETER는 그대로 둔다. |
| `upload/` | Kaggle에 올리는 폴더다. 가명 처리된 요청만 들어 있다. `.gitignore`로 커밋하지 않는다. |
| `local/` | 로컬 전용이다. 가명 대응표(실제 이름 포함), 원본 요청, 결과를 둔다. **절대 올리지 않는다.** `.gitignore`로 커밋하지 않는다. |

## 같은 엔진과 같은 설정을 보장하는 방법

- **가중치**: `D:\models\v2-e2-q4_k_m.gguf`의 sha256은 `343058bde8336d9be6e6ac0142026939c7891ca4e6c7695a1677e7b6bc8e818e`이고 크기는 4,683,073,664 bytes다.
  로컬 Ollama의 e2 블롭 이름(`ollama show ... --modelfile`의 FROM 줄)도 같은 해시다.
  - 노트북은 올린 파일의 해시와 크기를 확인하고, 다르면 멈춘다.
  - `ollama create` 뒤에는 Kaggle 쪽 블롭 이름이 같은 해시인지 다시 확인한다.
- **템플릿과 파라미터**: `ollama show --modelfile`에서 `#` 줄과 FROM 줄을 뺀 나머지의 sha256을 양쪽에서 비교한다.
  - e2: `948264655b84094921f63684e873d6fe23294b80b1be85bc35e5519dd95049da`
  - qwen2.5:7b: `e496b53d8935defa99131453b75689cfb934d017b691d1ec631c11fa3ce9437d`
  - qwen2.5:7b는 Kaggle에서 `ollama pull`로 받는다. 블롭 해시 `2bada8a7…3730`이 다르면 노트북이 멈춘다.
- **Ollama 버전**: 로컬 `dev-ollama`와 같은 0.40.16을 `OLLAMA_VERSION`으로 고정해 설치하고, `/api/version`으로 다시 확인한다.
- **서버 설정**: 로컬 서버 로그 값과 맞춘다.
  - `OLLAMA_NUM_PARALLEL=1`
  - `OLLAMA_FLASH_ATTENTION=0` (GPU에서 자동으로 켜지지 않게 명시한다)
  - KV 캐시는 기본값
  - `OLLAMA_CONTEXT_LENGTH=4096`: num_ctx를 보내지 않는 답변 생성 요청이 쓰는 기본 문맥이다. 로컬은 자동값이고, `ollama ps`에서 4096으로 확인했다.
  - GPU는 한 장만 쓴다(`CUDA_VISIBLE_DEVICES=0`).
- **요청**: 기존 코드가 실제로 보낸 본문(messages, format, options, stream, keep_alive)을 그대로 보낸다.
  - 질문 이해: `score-v2.mjs` → `ollamaChat`. `temperature 0`, `seed 1`, `num_ctx 8192`, JSON 스키마 format을 쓴다. `--second`면 `temperature 0.7`, `seed 7`이다.
  - 답변 생성: Codex `generate.mjs`. `temperature 0`, `seed 1`, `{answer}` 스키마를 쓰고 num_ctx는 보내지 않는다.
  - 요청 해시(`sha`)는 model·messages·format·options의 정규 직렬화 sha256이다. replay는 이 해시로 원문을 찾는다.
- **실행기 인자 확인**: 로컬 dev-ollama 로그에서 모델을 띄울 때 나오는 줄은 `llama-server ... -c 8192 -np 1 --flash-attn auto -b 1024 -ub 1024 --context-shift --keep 4`이다.
  - 실행기 단계의 flash attention은 `auto`다. CPU에서는 꺼지지만, GPU에서는 `OLLAMA_FLASH_ATTENTION=0`을 줘도 켜질 수 있다.
  - 노트북은 Kaggle 쪽의 같은 줄(`starting llama-server`)을 출력하고 `run-info`의 `llama_server_cmds`에 남긴다. 로컬 줄과 비교한다.
- **남는 차이**: 로컬은 CPU, Kaggle은 GPU라 부동소수 계산 순서가 다르다. temperature 0이라도 확률이 거의 같은 지점에서 다른 토큰을 고를 수 있다. 그래서 바이트 일치를 가정하지 않고 아래 동등성 비교로 확인한다.

## 민감 정보 판단

- **이름 목록의 출처**: 질문 이해 프롬프트의 이름 목록은 `bench/rounds/names-db.json`에서 온다. 이 파일은 `backend-next/testing/dump-names.mjs`가 개발 DB(`ttech_demo`)에서 만든 것이고, 평가 DB `ttech_eval`도 같은 직원 38명과 업체 32곳을 갖고 있다(읽기 전용 조회로 확인).
  - 프롬프트에는 전체 목록이 아니라 그 질문에 나온 이름만 들어간다(`companiesInQuestion`).
  - 답변 생성의 사실 객체(Codex `facts.jsonl`)에는 `ttech_eval`의 업무 제목, 업체, 담당자가 들어 있다.
- **완전한 가상 데이터는 아니다.**
  - 직원은 `scripts/seed-demo.mjs`와 `seed-eval-team.mjs`가 만든 `@example.test` 가상 계정이다. 다만 **한 명(손정익)은 실제 개인 메일 계정으로 등록된 실제 사람 이름**이다.
  - 업체 32곳 가운데 30곳은 2026-11-24에 데모용으로 가상 이름을 바꿔 넣은 **실제 기업 이름**이다(HANDOFF). 실제 거래 관계는 아니지만, 그대로 올리면 실제 고객사 목록처럼 읽힐 수 있다.
  - 그래서 **가명 처리를 기본으로 켠다.** 가명 처리를 끄는 `--no-pseudo`는 사용자가 판단해서 선택한다.
- **가명 처리 방식** (`lib.mjs` `buildMapping` / `pseudonymizer`):
  - 업체는 업체 모양의 지어낸 이름으로 바꾼다. 영문, 영문+한글 같은 글자 모양은 맞춘다(예: 영문 2자 업체 → 영문 2자 가명).
  - 직원은 지어낸 세 글자 이름으로 바꾼다. 성을 뺀 이름(‘도윤씨’, ‘지민이랑’)도 같은 가명의 이름으로 바꾼다.
  - 업체 별칭(‘케이티’, ‘삼전’)은 가명 정식 이름으로 바꾼다.
  - 같은 이름은 늘 같은 가명이 된다.
  - 바꾸는 범위는 데이터가 들어가는 **마지막 메시지만**이다. 시스템 프롬프트 같은 코드 상수는 바꾸지 않는다.
  - 가명 풀은 학습 데이터(`v2/data`), 평가 질문, 사실 객체에 없는 이름이다(확인함).
  - 바꾸기 전 원문에 가명이 이미 있거나, 바꾼 뒤 실제 이름이 남으면 export가 멈춘다.
  - 대응표는 `local/<라벨>/mapping.json`에만 둔다. 출력을 가져올 때(replay) 가명을 실제 이름으로 되돌린다.
  - 팀 이름(평가검증팀, 기술영업팀(서울지사) 등)은 시드가 만든 가상 조직명이라 그대로 둔다.
- **대가**: 이름을 바꾸면 모델이 보는 토큰이 바뀐다. 특히 별칭이 정식 이름으로 바뀌므로, 별칭을 알아보는 능력은 가명 묶음에서 시험되지 않는다. 그래서 동등성 비교는 두 가지를 본다.
  - (a) 로컬 원본 vs Kaggle 원본: 엔진 차이만 본다.
  - (b) 로컬 원본 vs 로컬 가명: 가명 처리 자체가 결과를 바꾸는지 본다.
  - (b)에서 차이가 크면 가명 처리 결과는 원본 점수의 대리값으로 쓰기 어렵다. 그때는 `--no-pseudo`를 쓸지(실제 이름 1명과 실제 기업명 30곳이 올라감), 손정익만 빼는 식으로 범위를 좁힐지 사용자가 정한다.
- **H1**: `bench/rounds/H1/`은 **최종 평가 전용**이다. export는 `--allow-h1` 없이는 H1을 내보내지 않는다(질문 이해 세트 이름, 사실 객체의 set/id로 확인한다). 최종 평가 때만 붙인다.

## 지금 만들어 둔 묶음

| 라벨 | 내용 | 요청 수 |
|---|---|---|
| `parity10-r1` | 동등성 비교 표본. R1의 R1-001·002·006·008·010·019·021(단일 턴)과 R1-059(3턴 후속)이다. 질문 이해만 하고 두 번째 해석은 없다. | 10 |
| `plan-e2-all` | 질문 이해 전체. persona, R1, R2, R3에 `--second`를 붙였다. e2 모델이고 H1은 없다. | 696 |
| `answer-78x2` | 답변 생성. Codex 사실 78개 × qwen2.5:7b, e2 | 156 |

다시 만들기(저장소 루트에서 실행):
```bash
node scripts/assistant-eval/finetune/kaggle-eval/export.mjs --label parity10-r1 --job plan --model ttech-planner-v2-e2 --sets R1 --ids R1-001,R1-002,R1-006,R1-008,R1-010,R1-019,R1-021,R1-059
node scripts/assistant-eval/finetune/kaggle-eval/export.mjs --label plan-e2-all --job plan --model ttech-planner-v2-e2 --sets persona,R1,R2,R3 --second
node scripts/assistant-eval/finetune/kaggle-eval/export.mjs --label answer-78x2 --job answer   # 기본 원천: .worktrees/assistant-eval-tools/.../answer-eval (Codex 5091b02)
# 가명 처리 끄기: --no-pseudo   /   H1(최종 평가만): --allow-h1
```

## Kaggle에서 사용자가 할 일

1. **모델 데이터셋**(비공개)을 만든다.
   - `D:\models\v2-e2-q4_k_m.gguf` 하나를 올린다.
   - 학습 노트북의 출력 파일을 그대로 Add Input으로 붙여도 된다. 해시로 확인하므로 같은 파일이면 통과한다.
2. **요청 데이터셋**(비공개)을 라벨마다 하나씩 만든다.
   - `scripts/assistant-eval/finetune/kaggle-eval/upload/<라벨>/` 폴더의 세 파일(`requests.jsonl`, `manifest.json`, `Modelfile.e2`)을 올린다.
   - 처음에는 `parity10-r1`만 올린다.
   - **`local/` 폴더는 올리지 않는다.**
3. 새 노트북에 `kaggle-infer.ipynb`를 Import한다.
   - Accelerator는 **GPU T4 x2**, Internet은 **On**으로 둔다.
   - 1과 2의 데이터셋을 Add Input으로 붙인다.
   - **Run All**을 누른다.
4. 확인 셀에서 다음이 모두 "일치"로 나오는지 본다. 하나라도 다르면 노트북이 멈춘다.
   - GGUF sha256
   - Ollama 0.40.16
   - 가중치 블롭
   - 템플릿·파라미터 해시
5. 끝나면 마지막 셀 링크로 `outputs-<라벨>.jsonl`과 `run-info-<라벨>.json`을 받는다.
   - 받은 파일은 `local/<라벨>/`에 둔다(예: `local/parity10-r1/outputs-kaggle.jsonl`).
   - `run-info`에서 다음을 확인한다.
     - `ollama ps`의 PROCESSOR가 `100% GPU`인지
     - `context_limit_hits`가 비어 있는지. 비어 있지 않으면 입력이 문맥 길이에 닿아 잘렸을 수 있다.

## 로컬에서 할 일

```bash
cd scripts/assistant-eval/finetune/kaggle-eval
# 동등성 (a) 로컬 원본 vs Kaggle(가명 요청이면 Kaggle 쪽을 되돌려 비교)
node parity.mjs local/parity10-r1/outputs-local-raw.jsonl local/parity10-r1/outputs-kaggle.jsonl --label parity10-r1 --unmap-b
# 엔진만 비교하려면 같은 요청끼리: 로컬 가명 vs Kaggle 가명
node parity.mjs local/parity10-r1/outputs-local-pseudo.jsonl local/parity10-r1/outputs-kaggle.jsonl
# 동등성의 로컬 쪽(아직 못 돌림. 아래 주의 참고): 다른 7B 채점이 끝난 뒤 실행한다
node local-infer.mjs --requests local/parity10-r1/requests-raw.jsonl --out local/parity10-r1/outputs-local-raw.jsonl
node local-infer.mjs --requests upload/parity10-r1/requests.jsonl --out local/parity10-r1/outputs-local-pseudo.jsonl
# 동등성 (b) 로컬 원본 vs 로컬 가명
node parity.mjs local/parity10-r1/outputs-local-raw.jsonl local/parity10-r1/outputs-local-pseudo.jsonl --label parity10-r1 --unmap-b

# 재생 → 보통 채점 결과
node replay.mjs --label plan-e2-all --outputs local/plan-e2-all/outputs-kaggle.jsonl
#   → bench/results/score-v2-ttech-planner-v2-e2-replay-plan-e2-all-kaggle-<시각>.json (턴별 ms = Kaggle 측정값, replay 블록 추가)
node replay.mjs --label answer-78x2 --outputs local/answer-78x2/outputs-kaggle.jsonl
#   → local/answer-78x2/answer-eval/out-qwen2.5_7b.jsonl, out-ttech-planner-v2-e2.jsonl (grade.mjs가 읽는 형식)
#     grade.mjs로 채점하려면 이 두 파일을 answer-eval 폴더로 복사한다(--out-dir로 바로 써도 된다. 이 도구는 Codex 폴더를 기본으로 건드리지 않는다)
```

Kaggle 원본 요청(가명 처리 안 함)으로 돌리려면 `--no-pseudo`로 export한다. 그러면 `requests.jsonl`이 원본 그대로 올라가므로 위의 민감 정보 판단을 먼저 본다.
로컬에서 같은 요청을 돌릴 때는 `local-infer.mjs --requests <파일> --out <파일>`을 쓴다. 공유 Ollama라 다른 채점과 겹치면 시간이 부풀려진다.

## 주의

- **공유 Ollama 메모리**: dev-ollama 컨테이너 메모리는 12GB라 7B 모델 두 개(각 5.5GB)와 bge-m3가 같이 올라가지 못한다.
  - 2026-12-07에 e1 채점이 도는 중 로컬 동등성 비교로 e2를 올렸다가, 두 실행기가 모두 강제 종료됐다(signal: killed). 이때 e1 채점의 요청 1개도 500으로 실패했다.
  - 그래서 `local-infer.mjs`는 다른 큰 모델이 올라가 있으면 멈춘다(`--force`로 무시할 수 있다).
  - 로컬 쪽 비교는 다른 7B 채점이 끝난 뒤에 돌린다.

- 고정 채점기(`gold-exec.mjs`, `grade-exec.mjs`, `gold-exec-run.sh`, `GRADER-VERSION.txt`, `rounds/*/gold.json`)와 `backend-next/`는 고치지 않는다. 이 도구는 그 파일들을 import하거나 실행만 한다.
- export와 replay는 같은 코드 상태에서 해야 한다. 서버 프롬프트(`SYSTEM_V2` 등)나 Codex `generate.mjs`가 바뀌면 요청 해시가 달라진다. 그러면 replay가 "기록에 없는 요청"으로 멈추므로 다시 export한다.
  - 답변 묶음의 `local/<라벨>/export-info.json`에 `facts.jsonl`과 `generate.mjs`의 해시를 적어 둔다.
- 기록할 때 가짜 Ollama는 스키마에 맞춘 자리 채움 답을 돌려준다. 질문 이해는 이전 조건을 정답에서 가져오므로(teacher forcing) 요청 목록이 모델 답에 따라 바뀌지 않는다.
  - `--second`의 두 번째 요청은 모든 턴에 대해 내보낸다. 첫 답이 형식 오류인 턴에서는 재생 때 쓰이지 않는다.
- 답변 생성 사실 객체 중 가장 긴 것은 약 9,800자다. 문맥 4096에 닿을 수 있으니 Kaggle `run-info`의 `context_limit_hits`를 꼭 본다. 로컬도 같은 4096에서 같은 방식으로 잘리므로 양쪽 결과는 같아야 하지만, 답변 평가로서는 문제가 된다.
