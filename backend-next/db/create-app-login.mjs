// 운영 DB 준비(배포할 때마다 앱보다 먼저 한 번 돈다, 여러 번 실행해도 같은 결과).
// 1) 표 만들기·고치기(마이그레이션)는 여기서 관리자(sa)로 한다.
// 2) 앱 전용 로그인을 만들고 운영 DB 한 개의 읽기·쓰기(db_datareader·db_datawriter)만 준다(2026-12-11).
//    앱에 SQL 실행 취약점이 생겨도 표를 지우거나 구조를 바꾸지 못하고, 서버 설정·다른 DB에도 닿지 않는다.
//    예전에 db_owner였던 로그인은 이 단계에서 db_owner를 뺀다. 그래서 앱은 SQLSERVER_AUTO_MIGRATE=false로 돈다.
// 입력(환경변수): SQL_ADMIN_PASSWORD(sa 비밀번호), SQLSERVER_DATABASE, SQLSERVER_USER·SQLSERVER_PASSWORD(만들 앱 로그인),
//   전용 관리자가 없는 기존 DB를 처음 옮길 때만 TEAM_ADMIN_EMAIL·TEAM_ADMIN_PASSWORD(db.mjs 참고).
// 비밀번호는 출력하지 않는다.
import sql from 'mssql'

const database = process.env.SQLSERVER_DATABASE ?? ''
const login = process.env.SQLSERVER_USER ?? ''
const password = process.env.SQLSERVER_PASSWORD ?? ''
const adminPassword = process.env.SQL_ADMIN_PASSWORD ?? ''

const fail = message => { console.error('[db-init] ' + message); process.exit(1) }
if (!/^[a-z][a-z0-9_]{0,62}$/u.test(database)) fail('SQLSERVER_DATABASE 이름이 올바르지 않습니다.')
if (!/^[a-z][a-z0-9_]{2,62}$/u.test(login) || login === 'sa') fail('SQLSERVER_USER는 sa가 아닌 영문 소문자·숫자·_ 이름이어야 합니다.')
// SQL 이름 감싸기(QUOTENAME)가 128자까지만 받으므로 더 길면 조용히 실패한다. 미리 막는다.
if (password.length < 12 || password.length > 128) fail('SQLSERVER_PASSWORD는 12~128자여야 합니다.')
if (adminPassword.length > 128) fail('SQL_ADMIN_PASSWORD는 128자 이하여야 합니다.')
if (password === adminPassword) fail('앱 계정 비밀번호는 관리자(sa) 비밀번호와 달라야 합니다.')
if (!adminPassword) fail('SQL_ADMIN_PASSWORD가 없습니다.')

// 1) 마이그레이션: db.mjs가 읽는 접속 정보를 관리자 계정으로 바꿔 한 번 연결한다(연결할 때 DB를 만들고 표를 맞춘다).
process.env.SQLSERVER_USER = 'sa'
process.env.SQLSERVER_PASSWORD = adminPassword
process.env.SQLSERVER_AUTO_MIGRATE = 'true'
try {
  const { database: migrate } = await import('./db.mjs')
  await (await migrate()).close()
  console.log(`[db-init] ${database}: 표 구조 확인·적용 완료(관리자 계정)`)
} catch (error) {
  fail(`마이그레이션에 실패했습니다: ${error.message}`)
}

const pool = await new sql.ConnectionPool({
  server: process.env.SQLSERVER_HOST ?? 'sqlserver',
  port: Number(process.env.SQLSERVER_PORT ?? 1433),
  user: 'sa',
  password: adminPassword,
  database: 'master',
  options: { encrypt: true, trustServerCertificate: process.env.SQLSERVER_TRUST_CERTIFICATE === 'true' },
}).connect()

try {
  // 이름·비밀번호는 QUOTENAME으로 감싼 뒤 동적 SQL로 넣는다(CREATE LOGIN은 매개변수를 받지 않음).
  const request = pool.request()
  request.input('db', sql.NVarChar(128), database)
  request.input('login', sql.NVarChar(128), login)
  request.input('password', sql.NVarChar(128), password)
  const result = await request.query(`
    SET NOCOUNT ON;
    DECLARE @q nvarchar(max), @created bit = 0;
    IF DB_ID(@db) IS NULL BEGIN SET @q = N'CREATE DATABASE ' + QUOTENAME(@db); EXEC (@q); END;
    IF SUSER_ID(@login) IS NULL
    BEGIN
      SET @q = N'CREATE LOGIN ' + QUOTENAME(@login) + N' WITH PASSWORD = ' + QUOTENAME(@password, '''') + N', DEFAULT_DATABASE = ' + QUOTENAME(@db) + N', CHECK_POLICY = ON';
      EXEC (@q); SET @created = 1;
    END
    ELSE
    BEGIN
      -- 설정 파일의 비밀번호를 바꾸면 다음 실행에서 로그인 비밀번호도 따라간다.
      SET @q = N'ALTER LOGIN ' + QUOTENAME(@login) + N' WITH PASSWORD = ' + QUOTENAME(@password, '''');
      EXEC (@q);
    END;
    IF IS_SRVROLEMEMBER(N'sysadmin', @login) = 1 THROW 50010, 'App login must not be sysadmin', 1;
    SET @q = N'USE ' + QUOTENAME(@db) + N';
      IF USER_ID(@login) IS NULL BEGIN CREATE USER ' + QUOTENAME(@login) + N' FOR LOGIN ' + QUOTENAME(@login) + N'; END
      ELSE BEGIN ALTER USER ' + QUOTENAME(@login) + N' WITH LOGIN = ' + QUOTENAME(@login) + N'; END; -- 다른 서버 백업을 되살리면 사용자와 로그인 연결이 끊겨 있어 다시 잇는다.
      IF IS_ROLEMEMBER(N''db_owner'', @login) = 1 BEGIN ALTER ROLE db_owner DROP MEMBER ' + QUOTENAME(@login) + N'; END;
      IF IS_ROLEMEMBER(N''db_ddladmin'', @login) = 1 BEGIN ALTER ROLE db_ddladmin DROP MEMBER ' + QUOTENAME(@login) + N'; END;
      IF IS_ROLEMEMBER(N''db_datareader'', @login) = 0 BEGIN ALTER ROLE db_datareader ADD MEMBER ' + QUOTENAME(@login) + N'; END;
      IF IS_ROLEMEMBER(N''db_datawriter'', @login) = 0 BEGIN ALTER ROLE db_datawriter ADD MEMBER ' + QUOTENAME(@login) + N'; END;';
    EXEC sp_executesql @q, N'@login nvarchar(128)', @login = @login;
    SELECT @created AS created;
  `)
  console.log(`[db-init] ${database}: 앱 로그인 ${login} ${result.recordset[0].created ? '생성' : '확인'}(읽기·쓰기만, 표 구조 변경·서버 권한 없음)`)

  // 3) 복구 모델은 SIMPLE(2026-12-15). 백업은 하루 두 번 전체 백업(deploy/db-backup.sh)만 하므로,
  //    FULL이면 로그 백업을 기다리며 로그 파일이 끝없이 커진다. 되살린 DB도 다음 실행에서 맞춰진다.
  const recovery = pool.request()
  recovery.input('db', sql.NVarChar(128), database)
  const changed = await recovery.query(`
    SET NOCOUNT ON;
    DECLARE @q nvarchar(max), @changed bit = 0;
    IF (SELECT recovery_model_desc FROM sys.databases WHERE name = @db) <> N'SIMPLE'
    BEGIN
      SET @q = N'ALTER DATABASE ' + QUOTENAME(@db) + N' SET RECOVERY SIMPLE'; EXEC (@q);
      SET @q = N'USE ' + QUOTENAME(@db) + N'; CHECKPOINT;'; EXEC (@q);
      SET @changed = 1;
    END;
    SELECT @changed AS changed;
  `)
  console.log(`[db-init] ${database}: 복구 모델 SIMPLE ${changed.recordset[0].changed ? '으로 바꿈(로그 비움)' : '확인'}`)
} catch (error) {
  fail(`앱 로그인을 만들지 못했습니다: ${error.message}`)
} finally {
  await pool.close()
}
