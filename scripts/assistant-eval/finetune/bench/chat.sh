#!/usr/bin/env bash
# 직접 써 보는 대화 도구(chat.mjs 설명 참고). 사용: bash chat.sh [--new] "질문"
cd "$(dirname "$0")"
MSYS_NO_PATHCONV=1 docker exec -i -e NODE_ENV=development -e ASSISTANT_TODAY=2026-12-04 -e SQLSERVER_DATABASE=ttech_eval -e ASSISTANT_V2_ARCH=1 \
  -e ASSISTANT_V2_WRITER=${WRITER:-ttech-planner-v2-e2} -e MODEL=${MODEL:-ttech-planner-v2-e2} -e EMAIL=${EMAIL:-eval.member1@example.test} \
  dev-backend sh -c 'cat > /app/.chat.mjs && node /app/.chat.mjs "$@"; rm -f /app/.chat.mjs' _ "$@" < chat.mjs
