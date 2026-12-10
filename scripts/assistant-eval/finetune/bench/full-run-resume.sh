#!/usr/bin/env bash
# 전체 측정 이어 돌리기(2026-12-10 중단분): R1·R2·R3 정답 기준은 끝남 → R3 실제 모델, 페르소나 정답 기준·실제 모델
cd "$(dirname "$0")"
echo "$(date +%H:%M) R3 live start"
PLAN_MODE=live MODEL=ttech-planner-v2-e3 WRITER=ttech-planner-v2-e3 MODE=record bash a6-run.sh R3 live-e3-1210n
echo "$(date +%H:%M) persona gold start"
PLAN_MODE=gold MODE=record WRITER=ttech-planner-v2-e3 bash a6-run.sh persona gold-e3-1210n
echo "$(date +%H:%M) persona live start"
PLAN_MODE=live MODEL=ttech-planner-v2-e3 WRITER=ttech-planner-v2-e3 MODE=record bash a6-run.sh persona live-e3-1210n
echo "$(date +%H:%M) all done"
