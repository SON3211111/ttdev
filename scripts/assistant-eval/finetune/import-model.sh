#!/usr/bin/env bash
# Kaggle에서 받은 GGUF를 개발 Ollama에 올린다(2026-12-04). 사용: bash scripts/assistant-eval/finetune/import-model.sh v2-e1
# 입력: D:\models\<RUN>-q4_k_m.gguf → Ollama 모델 이름 ttech-planner-<RUN> (예: ttech-planner-v2-e1)
# 템플릿은 v1 때 쓴 D:\models\Modelfile(qwen2.5 템플릿)에서 FROM 줄만 바꿔 쓴다. 컨테이너에 복사한 GGUF는 올린 뒤 지운다(모델 저장소에 따로 들어간다).
set -euo pipefail
RUN="${1:?사용: import-model.sh v2-e1}"
SRC="/d/models/${RUN}-q4_k_m.gguf"
NAME="ttech-planner-${RUN}"
[ -f "$SRC" ] || { echo "파일 없음: $SRC"; exit 1; }
[ -f /d/models/Modelfile ] || { echo "템플릿 없음: /d/models/Modelfile"; exit 1; }
echo "크기: $(stat -c %s "$SRC") bytes (Kaggle 마지막 셀에 찍힌 숫자와 같아야 한다)"
TMP="$(mktemp -d)"
sed "1s#.*#FROM /root/.ollama/import/${RUN}-q4_k_m.gguf#" /d/models/Modelfile > "$TMP/Modelfile"
export MSYS_NO_PATHCONV=1
docker exec dev-ollama mkdir -p /root/.ollama/import
docker cp "$(cygpath -m "$SRC")" "dev-ollama:/root/.ollama/import/${RUN}-q4_k_m.gguf"
docker cp "$(cygpath -m "$TMP/Modelfile")" "dev-ollama:/root/.ollama/import/Modelfile-${RUN}"
docker exec dev-ollama ollama create "$NAME" -f "/root/.ollama/import/Modelfile-${RUN}"
docker exec dev-ollama rm -f "/root/.ollama/import/${RUN}-q4_k_m.gguf"
rm -rf "$TMP"
docker exec dev-ollama ollama list | grep -E "^${NAME}[: ]" && echo "올림: ${NAME} — 채점: node scripts/assistant-eval/finetune/bench/score-v2.mjs ${NAME} R1,R2,persona --second"
