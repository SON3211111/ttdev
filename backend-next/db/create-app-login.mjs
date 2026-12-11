// 운영 DB에 앱 전용 로그인을 만든다(여러 번 실행해도 같은 결과).
// 앱이 SQL Server 최고 관리자(sa)로 접속하면, 앱에 SQL 실행 취약점이 하나만 생겨도 서버 전체(다른 DB, 서버 설정)가 넘어간다.
// 이 로그인은 운영 DB 한 개의 db_owner만 가진다: 자동 마이그레이션(표 만들기·고치기)은 되고 서버 권한은 없다.
// 입력(환경변수): SQL_ADMIN_PASSWORD(sa 비밀번호), SQLSERVER_DATABASE, SQLSERVER_USER·SQLSERVER_PASSWORD(만들 앱 로그인).
// 비밀번호는 출력하지 않는다.
import sql from 'mssql'

const database = process.env.SQLSERVER_DATABASE ?? ''
const login = process.env.SQLSERVER_USER ?? ''
const password = process.env.SQLSERVER_PASSWORD ?? ''
const adminPassword = process.env.SQL_ADMIN_PASSWORD ?? ''

const fail = message => { console.error('[db-init] ' + message); process.exit(1) }
if (!/^[a-z][a-z0-9_]{0,62}$/u.test(database)) fail('SQLSERVER_DATABASE 이름이 올바르지 않습니다.')
if (!/^[a-z][a-z0-9_]{2,62}$/u.test(login) || login === 'sa') fail('SQLSERVER_USER는 sa가 아닌 영문 소문자·숫자·_ 이름이어야 합니다.')
if (password.length < 12) fail('SQLSERVER_PASSWORD는 12자 이상이어야 합니다.')
if (password === adminPassword) fail('앱 계정 비밀번호는 관리자(sa) 비밀번호와 달라야 합니다.')
if (!adminPassword) fail('SQL_ADMIN_PASSWORD가 없습니다.')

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
      IF USER_ID(@login) IS NULL BEGIN CREATE USER ' + QUOTENAME(@login) + N' FOR LOGIN ' + QUOTENAME(@login) + N'; END;
      IF IS_ROLEMEMBER(N''db_owner'', @login) = 0 BEGIN ALTER ROLE db_owner ADD MEMBER ' + QUOTENAME(@login) + N'; END;';
    EXEC sp_executesql @q, N'@login nvarchar(128)', @login = @login;
    SELECT @created AS created;
  `)
  console.log(`[db-init] ${database}: 앱 로그인 ${login} ${result.recordset[0].created ? '생성' : '확인'}(db_owner, 서버 권한 없음)`)
} catch (error) {
  fail(`앱 로그인을 만들지 못했습니다: ${error.message}`)
} finally {
  await pool.close()
}
