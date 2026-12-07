#!/usr/bin/env bash
# A6 답 쓰기 측정 실행. 사용: WRITER=<모델> MODE=record|replay|live [OUTPUTS=<해시→원문 json>] [PLAN_MODE=live MODEL=<이해 모델>] [GOLD_FILE=<gold>] bash a6-run.sh <세트> <라벨>
set -e
cd "$(dirname "$0")"
SET=$1; LABEL=${2:-run}
MSYS_NO_PATHCONV=1 docker cp "$(cygpath -m ${GOLD_FILE:-rounds/$SET/gold.json})" dev-backend:/tmp/gold-$SET.json
[ -n "$OUTPUTS" ] && MSYS_NO_PATHCONV=1 docker cp "$(cygpath -m "$OUTPUTS")" dev-backend:/tmp/a6-outputs.json
MSYS_NO_PATHCONV=1 docker exec -i -e NODE_ENV=development -e ASSISTANT_TODAY=2026-12-04 -e SQLSERVER_DATABASE=ttech_eval -e ASSISTANT_V2_ARCH=1 \
  -e ASSISTANT_V2_WRITER=${WRITER:-ttech-planner-v2-e2} -e WRITE_MODE=${MODE:-record} -e PLAN_MODE=${PLAN_MODE:-gold} -e MODEL=${MODEL:-ttech-planner-v2-e1} -e WRITE_OUTPUTS=/tmp/a6-outputs.json \
  -e GOLD=/tmp/gold-$SET.json -e EMAIL=eval.member1@example.test ${LIMIT:+-e LIMIT=$LIMIT} \
  dev-backend node --input-type=module < a6-exec.mjs > results/a6-$SET-$LABEL.json 2> results/a6-$SET-$LABEL.log
echo "$SET $LABEL: $(grep -c '#' results/a6-$SET-$LABEL.log) turns"
