#!/bin/bash
# 운영 DB 자동 백업(compose.production.yml의 db-backup 서비스가 실행한다).
# 매일 BACKUP_AT(서울 시각, 기본 02:30)에 BACKUP DATABASE로 .bak 파일을 만들고, 바로 RESTORE VERIFYONLY로 파일이 온전한지 확인한다.
# BACKUP_KEEP_DAYS(기본 14)일이 지난 백업은 지운다. 결과는 BACKUP_DIR/last-backup.txt에 한 줄로 남는다.
# 지금 한 번만: docker compose @prod run --rm db-backup now
#
# BACKUP_DIR은 SQL Server 컨테이너와 이 컨테이너에 같은 경로로 연결된 PC 폴더여야 한다(파일은 SQL Server가 쓴다).
# 비밀번호는 명령줄에 쓰지 않고 SQLCMDPASSWORD 환경변수로 sqlcmd에 넘긴다(프로세스 목록에 보이지 않게).
set -u
dir=${BACKUP_DIR:-/backup}
db=${SQLSERVER_DATABASE:-ttech}
at=${BACKUP_AT:-02:30}
keep=${BACKUP_KEEP_DAYS:-14}
export SQLCMDPASSWORD="${SQL_ADMIN_PASSWORD:?SQL_ADMIN_PASSWORD가 없습니다}"
sqlcmd=/opt/mssql-tools18/bin/sqlcmd

case "$db" in *[!a-z0-9_]*|'') echo "[db-backup] DB 이름이 올바르지 않습니다: $db"; exit 1 ;; esac
# 시각이 잘못되면(예: 25:30) 다음 시각을 못 구해 쉬지 않고 백업만 반복할 수 있으므로 처음에 막는다.
if ! [[ "$at" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then echo "[db-backup] BACKUP_AT은 HH:MM(00:00~23:59)이어야 합니다: $at"; exit 1; fi
case "$keep" in ''|*[!0-9]*) echo "[db-backup] BACKUP_KEEP_DAYS는 숫자여야 합니다: $keep"; exit 1 ;; esac

backup() {
  local stamp file
  stamp=$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S)
  file="$dir/$db-$stamp.bak"
  # 진행 메시지는 버리고(stdout), 오류는 그대로 로그와 last-backup.txt에 남긴다(-r1: 오류를 stderr로).
  local errors
  if errors=$("$sqlcmd" -S "${SQLSERVER_HOST:-sqlserver}" -U sa -C -b -r1 -Q "SET NOCOUNT ON;
      BACKUP DATABASE [$db] TO DISK = N'$file' WITH INIT, CHECKSUM, NAME = N'$db daily';
      RESTORE VERIFYONLY FROM DISK = N'$file' WITH CHECKSUM;" 2>&1 >/dev/null); then
    echo "$(TZ=Asia/Seoul date '+%F %T') OK $(basename "$file") $(du -h "$file" 2>/dev/null | cut -f1)" | tee "$dir/last-backup.txt"
  else
    # 확인에 실패한 파일은 이름을 바꿔, 복구할 때 최신 정상 백업으로 착각하지 않게 한다.
    [ -f "$file" ] && mv -f "$file" "$file.failed"
    echo "$(TZ=Asia/Seoul date '+%F %T') FAILED $db: $(echo "$errors" | tr '\n' ' ' | cut -c1-300)" | tee "$dir/last-backup.txt"
    return 1
  fi
  find "$dir" -maxdepth 1 -name "$db-*.bak" -mtime +"$keep" -print -delete | sed 's/^/[db-backup] 오래된 백업 삭제 /'
}

if [ "${1:-}" = now ]; then backup; exit $?; fi

echo "[db-backup] $db: 매일 $at(서울)에 $dir로 백업, ${keep}일 보관"
while true; do
  now=$(date +%s)
  next=$(TZ=Asia/Seoul date -d "today $at" +%s) || { echo "[db-backup] 다음 백업 시각을 구하지 못했습니다"; exit 1; }
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  backup || true
done
