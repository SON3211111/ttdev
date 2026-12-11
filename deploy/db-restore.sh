#!/bin/bash
# 백업(.bak)에서 DB를 되살린다. docs/OPERATIONS.md의 "복구" 절차에서 쓴다.
#   docker compose @prod run --rm --entrypoint bash db-backup /deploy/db-restore.sh <백업 파일 이름> [되살릴 DB 이름]
# DB 이름을 주지 않으면 SQLSERVER_DATABASE(운영 ttech)를 덮어쓴다. 이때는 먼저 backend를 멈춰야 하고,
# 확인을 위해 CONFIRM=ttech처럼 덮어쓸 DB 이름을 한 번 더 적어야 한다. 다른 이름(예: ttech_check)으로 되살리면 운영 DB는 그대로다.
# 되살린 뒤에는 `up -d --wait`로 db-init을 다시 돌려 앱 로그인 연결·권한과 표 구조를 맞춘다.
set -eu
dir=${BACKUP_DIR:-/backup}
stage=${BACKUP_STAGE_DIR:-$dir}
file=${1:?백업 파일 이름을 적어 주세요(예: ttech-20261211-023000.bak)}
target=${2:-${SQLSERVER_DATABASE:-ttech}}
export SQLCMDPASSWORD="${SQL_ADMIN_PASSWORD:?SQL_ADMIN_PASSWORD가 없습니다}"
sqlcmd=/opt/mssql-tools18/bin/sqlcmd
host=${SQLSERVER_HOST:-sqlserver}

case "$target" in *[!a-z0-9_]*|'') echo "[db-restore] DB 이름이 올바르지 않습니다: $target"; exit 1 ;; esac
case "$file" in */*|*\'*) echo "[db-restore] 파일 이름만 적어 주세요(폴더·따옴표 없이)."; exit 1 ;; esac
path="$dir/$file"
if [ "$target" = "${SQLSERVER_DATABASE:-ttech}" ] && [ "${CONFIRM:-}" != "$target" ]; then
  echo "[db-restore] 운영 DB $target 를 덮어씁니다. backend를 멈춘 뒤 CONFIRM=$target 를 붙여 다시 실행해 주세요."
  exit 1
fi

if [ "$stage" != "$dir" ]; then
  staged=$(mktemp "$stage/restore.XXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  cp -- "$path" "$staged"
  chmod a+r "$staged"
  path=$staged
fi

# 백업 안의 데이터·로그 파일을 SQL Server 기본 폴더에 대상 DB 이름으로 옮겨 놓는다(같은 서버에 다른 이름으로 되살려도 겹치지 않게).
"$sqlcmd" -S "$host" -U sa -C -b -Q "SET NOCOUNT ON;
  DECLARE @files TABLE (LogicalName nvarchar(128), PhysicalName nvarchar(260), Type char(1), FileGroupName nvarchar(128) NULL,
    Size numeric(20,0), MaxSize numeric(20,0), FileId bigint, CreateLSN numeric(25,0), DropLSN numeric(25,0) NULL,
    UniqueId uniqueidentifier, ReadOnlyLSN numeric(25,0) NULL, ReadWriteLSN numeric(25,0) NULL, BackupSizeInBytes bigint,
    SourceBlockSize int, FileGroupId int, LogGroupGUID uniqueidentifier NULL, DifferentialBaseLSN numeric(25,0) NULL,
    DifferentialBaseGUID uniqueidentifier NULL, IsReadOnly bit, IsPresent bit, TDEThumbprint varbinary(32) NULL, SnapshotUrl nvarchar(360) NULL);
  INSERT INTO @files EXEC (N'RESTORE FILELISTONLY FROM DISK = N''$path''');
  DECLARE @data nvarchar(260) = CONVERT(nvarchar(260), SERVERPROPERTY('InstanceDefaultDataPath'));
  DECLARE @log nvarchar(260) = CONVERT(nvarchar(260), SERVERPROPERTY('InstanceDefaultLogPath'));
  DECLARE @move nvarchar(max) = (SELECT STRING_AGG(N'MOVE N' + QUOTENAME(LogicalName, '''') + N' TO N'
    + QUOTENAME(CASE Type WHEN 'L' THEN @log + N'$target' + N'_' + CAST(FileId AS nvarchar(10)) + N'.ldf'
      ELSE @data + N'$target' + N'_' + CAST(FileId AS nvarchar(10)) + N'.mdf' END, ''''), N', ') FROM @files);
  IF DB_ID(N'$target') IS NOT NULL EXEC (N'ALTER DATABASE [$target] SET SINGLE_USER WITH ROLLBACK IMMEDIATE');
  DECLARE @q nvarchar(max) = N'RESTORE DATABASE [$target] FROM DISK = N''$path'' WITH REPLACE, CHECKSUM, RECOVERY, ' + @move;
  EXEC (@q);
  EXEC (N'ALTER DATABASE [$target] SET MULTI_USER');"
echo "[db-restore] $file → $target 복구 완료"
