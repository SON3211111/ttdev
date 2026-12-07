#!/usr/bin/env bash
# 서버 실행·답변 단계 측정(정답 요청 고정). 사용: bash gold-exec-run.sh <세트: persona|R1|R2|R3|H1> <라벨>
# 고정 조건: 정답 기준일 2026-12-04(ASSISTANT_TODAY), DB 스냅샷 ttech_eval(12월 시드 전 백업 복원). 운영·데모 DB는 건드리지 않는다.
set -e
cd "$(dirname "$0")"
SET=$1; LABEL=${2:-run}
MSYS_NO_PATHCONV=1 docker cp "$(cygpath -m rounds/$SET/gold.json)" dev-backend:/tmp/gold-$SET.json
MSYS_NO_PATHCONV=1 docker exec -i -e NODE_ENV=development -e ASSISTANT_TODAY=2026-12-04 -e SQLSERVER_DATABASE=ttech_eval ${ARCH:+-e ASSISTANT_V2_ARCH=1} \
  -e GOLD=/tmp/gold-$SET.json -e EMAIL=eval.member1@example.test ${PHRASE:+-e PHRASE=1} ${MODEL:+-e MODEL=$MODEL} \
  dev-backend node --input-type=module < gold-exec.mjs > results/gold-exec-$SET-$LABEL.json 2> results/gold-exec-$SET-$LABEL.log
echo "$SET $LABEL: $(grep -c '#' results/gold-exec-$SET-$LABEL.log) turns"
