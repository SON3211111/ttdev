#!/usr/bin/env bash
# 애매한 질문 세트 실행. 사용: bash run.sh <모델> <라벨>  (중간에 멈추면 같은 명령으로 이어서 돌아감)  (평가 DB ttech_eval, 기준일 2026-12-04, 새 구조 켬)
set -e
cd "$(dirname "$0")"
MODEL=${1:-ttech-planner-v2-e2}; LABEL=${2:-$MODEL}
MSYS_NO_PATHCONV=1 docker cp "$(cygpath -m set.json)" dev-backend:/tmp/ambiguity-set.json
MSYS_NO_PATHCONV=1 docker exec -i -e NODE_ENV=development -e ASSISTANT_TODAY=2026-12-04 -e SQLSERVER_DATABASE=ttech_eval -e ASSISTANT_V2_ARCH=1 -e ASSISTANT_LLM_V2=true \
  -e SET=/tmp/ambiguity-set.json -e PARTIAL=/tmp/ambiguity-$LABEL.partial.jsonl -e MODEL=$MODEL -e EMAIL=eval.member1@example.test \
  dev-backend node --input-type=module < exec.mjs > ../results/ambiguity-$LABEL.json.tmp 2>> ../results/ambiguity-$LABEL.log   || { echo "멈춤: 다시 'bash run.sh $MODEL $LABEL' 하면 이어서 돌아요"; exit 3; }
mv ../results/ambiguity-$LABEL.json.tmp ../results/ambiguity-$LABEL.json
MSYS_NO_PATHCONV=1 docker exec dev-backend rm -f /tmp/ambiguity-$LABEL.partial.jsonl
node -e "console.log(JSON.stringify(require('../results/ambiguity-$LABEL.json').summary))"
