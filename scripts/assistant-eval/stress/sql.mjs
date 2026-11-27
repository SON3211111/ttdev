// 정답 확인용 읽기 전용 SQL 조회. AI 비서 API와 별개로 SQL Server(dev-sqlserver)를 직접 읽습니다.
// 비밀번호는 컨테이너 환경변수로만 쓰고 출력하지 않습니다. SELECT 문만 허용합니다.
import { execFileSync } from 'node:child_process'

export const database = process.env.STRESS_DB ?? 'ttech_demo'

export function sql(statement) {
  if (!/^\s*(?:WITH|SELECT)\b/iu.test(statement) || /\b(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|EXEC|TRUNCATE)\b/iu.test(statement)) {
    throw new Error('Read-only SELECT only')
  }
  const wrapped = `SET NOCOUNT ON; SELECT (${statement.replace(/;\s*$/u, '')} FOR JSON PATH, INCLUDE_NULL_VALUES) AS j`
  const out = execFileSync('docker', ['exec', '-i', 'dev-sqlserver', 'sh', '-c',
    `/opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -d ${database} -y 0 -i /dev/stdin`],
  { input: wrapped, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const start = out.indexOf('['), end = out.lastIndexOf(']')
  return start >= 0 && end > start ? JSON.parse(out.slice(start, end + 1)) : []
}

if (import.meta.url === `file://${process.argv[1].replaceAll('\\', '/').replace(/^\/?/u, '/')}` || process.argv[1]?.endsWith('sql.mjs')) {
  const statement = process.argv.slice(2).join(' ')
  if (statement) console.log(JSON.stringify(sql(statement), null, 1))
}
