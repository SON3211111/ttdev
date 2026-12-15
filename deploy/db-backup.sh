#!/bin/bash
# 운영 DB 자동 백업(compose.production.yml의 db-backup 서비스가 실행한다).
# 매일 BACKUP_AT(서울 시각, 기본 02:30, 쉼표로 여러 번)에 BACKUP DATABASE로 .bak 파일을 만들고, 바로 RESTORE VERIFYONLY로 파일이 온전한지 확인한다.
# BACKUP_KEEP_DAYS(기본 14)일이 지난 백업은 지운다. 결과는 BACKUP_DIR/last-backup.txt에 한 줄로 남는다.
# 지금 한 번만: docker compose @prod run --rm db-backup now
#
# BACKUP_STAGE_DIR은 SQL Server와 공유하는 Linux 볼륨, BACKUP_DIR은 검증본을 복사할 PC 폴더다.
# 비밀번호는 명령줄에 쓰지 않고 SQLCMDPASSWORD 환경변수로 sqlcmd에 넘긴다(프로세스 목록에 보이지 않게).
set -uo pipefail
dir=${BACKUP_DIR:-/backup}
stage=${BACKUP_STAGE_DIR:-$dir}
db=${SQLSERVER_DATABASE:-ttech}
at=${BACKUP_AT:-02:30}
keep=${BACKUP_KEEP_DAYS:-14}
export SQLCMDPASSWORD="${SQL_ADMIN_PASSWORD:?SQL_ADMIN_PASSWORD가 없습니다}"
sqlcmd=/opt/mssql-tools18/bin/sqlcmd

case "$db" in *[!a-z0-9_]*|'') echo "[db-backup] DB 이름이 올바르지 않습니다: $db"; exit 1 ;; esac
# 시각이 잘못되면(예: 25:30) 다음 시각을 못 구해 쉬지 않고 백업만 반복할 수 있으므로 처음에 막는다.
# 하루 여러 번은 쉼표로 적는다(예: 12:30,17:30, 2026-12-15).
IFS=',' read -ra times <<< "${at// /}"
[ "${#times[@]}" -gt 0 ] || { echo "[db-backup] BACKUP_AT이 비어 있습니다"; exit 1; }
for t in "${times[@]}"; do
  if ! [[ "$t" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then echo "[db-backup] BACKUP_AT은 HH:MM(00:00~23:59)을 쉼표로 적어야 합니다: $at"; exit 1; fi
done
case "$keep" in ''|*[!0-9]*) echo "[db-backup] BACKUP_KEEP_DAYS는 숫자여야 합니다: $keep"; exit 1 ;; esac

if [ "$stage" != "$dir" ] && [ "$EUID" -eq 0 ]; then
  chown mssql:mssql "$stage" || exit 1
  exec setpriv --reuid=mssql --regid=mssql --clear-groups bash "$0" "$@"
fi

# 알림 폴더에 지금 시각(서울)을 남긴다: last-failure.txt(실패) 또는 last-success.txt(성공). 서버가 읽어 관리자에게 알린다.
mark() {
  local tmp
  if mkdir -p "$dir/alerts" && tmp=$(mktemp "$dir/alerts/.mark.XXXXXX"); then
    TZ=Asia/Seoul date +%F-%H%M%S > "$tmp" && chmod a+r "$tmp" && mv -f "$tmp" "$dir/alerts/$1" || echo "[db-backup] 알림 파일 저장 실패: $1" >&2
  else
    echo "[db-backup] 알림 파일 생성 실패: $1" >&2
  fi
}

# 마지막 성공 시각(epoch). last-success.txt가 없으면(이 기능 전 백업) 가장 새 .bak 파일 시각, 그것도 없으면 0.
last_success() {
  local s
  s=$(cat "$dir/alerts/last-success.txt" 2>/dev/null)
  if [[ "$s" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})-([0-9]{2})([0-9]{2})([0-9]{2})$ ]]; then
    TZ=Asia/Seoul date -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}" +%s && return
  fi
  s=$(find "$dir" -maxdepth 1 -name "$db-*.bak" -printf '%T@\n' | sort -n | tail -1)
  s=${s%%.*}
  echo "${s:-0}"
}

backup() {
  local stamp file staged
  stamp=$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S-%N)
  file="$dir/$db-$stamp.bak"
  staged="$stage/$db-$stamp.bak"
  # 진행 메시지는 버리고(stdout), 오류는 그대로 로그와 last-backup.txt에 남긴다(-r1: 오류를 stderr로).
  local errors
  if errors=$({
    # 먼저 DB 손상 검사(2026-12-15): 손상된 DB를 정상 백업처럼 남기지 않게, 오류가 있으면 백업 실패로 알린다.
    "$sqlcmd" -S "${SQLSERVER_HOST:-sqlserver}" -U sa -C -b -r1 -I -Q "SET NOCOUNT ON;
      DBCC CHECKDB([$db]) WITH NO_INFOMSGS, ALL_ERRORMSGS;
      BACKUP DATABASE [$db] TO DISK = N'$staged' WITH INIT, CHECKSUM, NAME = N'$db daily';
      RESTORE VERIFYONLY FROM DISK = N'$staged' WITH CHECKSUM;" &&
    { [ "$staged" = "$file" ] || { cp -- "$staged" "$file.partial" && mv -- "$file.partial" "$file"; }; }
  } 2>&1 >/dev/null); then
    if [ "$staged" != "$file" ]; then rm -f -- "$staged"; fi
    echo "$(TZ=Asia/Seoul date '+%F %T') OK $(basename "$file") $(du -h "$file" 2>/dev/null | cut -f1)" | tee "$dir/last-backup.txt" || return 1
    # 서버가 '하루 넘게 성공 없음'을 알릴 수 있게 성공 시각도 남긴다(2026-12-15).
    mark last-success.txt
  else
    # 확인에 실패한 파일은 이름을 바꿔, 복구할 때 최신 정상 백업으로 착각하지 않게 한다.
    if [ -f "$file.partial" ]; then mv -f -- "$file.partial" "$file.failed"; fi
    if [ "$staged" != "$file" ]; then
      rm -f -- "$staged"
    elif [ -f "$file" ]; then
      mv -f -- "$file" "$file.failed"
    fi
    # 성공한 다음 실행과 무관하게 마지막 실패를 관리자가 확인할 수 있게 남긴다.
    mark last-failure.txt
    echo "$(TZ=Asia/Seoul date '+%F %T') FAILED $db: $(echo "$errors" | tr '\n' ' ' | cut -c1-300)" | tee "$dir/last-backup.txt"
    return 1
  fi
  find "$dir" -maxdepth 1 \( -name "$db-*.bak" -o -name "$db-*.bak.failed" \) -mtime +"$keep" -print -delete | sed 's/^/[db-backup] 오래된 백업 삭제 /'
}

if [ "${1:-}" = now ]; then backup; exit $?; fi

# 예약 시각(서울) 중 지금 이전의 가장 최근 시각 / 지금 이후의 가장 가까운 시각(epoch).
latest_slot() {
  local now best=0 t s
  now=$(date +%s)
  for t in "${times[@]}"; do
    s=$(TZ=Asia/Seoul date -d "today $t" +%s) || return 1
    [ "$s" -gt "$now" ] && s=$((s - 86400))
    [ "$s" -gt "$best" ] && best=$s
  done
  echo "$best"
}
next_slot() {
  local now best=0 t s
  now=$(date +%s)
  for t in "${times[@]}"; do
    s=$(TZ=Asia/Seoul date -d "today $t" +%s) || return 1
    [ "$s" -le "$now" ] && s=$((s + 86400))
    { [ "$best" -eq 0 ] || [ "$s" -lt "$best" ]; } && best=$s
  done
  echo "$best"
}

echo "[db-backup] $db: 매일 ${times[*]}(서울)에 $dir로 백업, ${keep}일 보관"
# 운영 PC가 꺼져 있어 예약 시각을 놓쳤으면(마지막 성공이 가장 최근 예약 시각보다 이르면) 켜지자마자 한 번 백업한다(2026-12-15).
slot=$(latest_slot) || { echo "[db-backup] 예약 시각을 구하지 못했습니다"; exit 1; }
last=$(last_success)
if [ "$last" -lt "$slot" ]; then
  echo "[db-backup] 놓친 백업이 있어 지금 백업합니다(마지막 성공: $([ "$last" -gt 0 ] && TZ=Asia/Seoul date -d "@$last" '+%F %T' || echo 없음))"
  backup || true
else
  echo "[db-backup] 놓친 백업 없음(마지막 성공: $(TZ=Asia/Seoul date -d "@$last" '+%F %T'))"
fi
while true; do
  next=$(next_slot) || { echo "[db-backup] 다음 백업 시각을 구하지 못했습니다"; exit 1; }
  sleep $((next - $(date +%s)))
  backup || true
done
