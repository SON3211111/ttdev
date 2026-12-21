// 업무 협업자 표(team_work_collaborators)를 데모 DB에 만든다(2026-12-21). 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-work-collaborators.mjs
// 운영은 배포 때 db-init(관리자 계정 마이그레이션, db/db.mjs의 migrateWorkCollaborators)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateWorkCollaborators, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, tx => migrateWorkCollaborators(tx))
  const [row] = await query(db, "SELECT OBJECT_ID(N'dbo.team_work_collaborators', N'U') AS id")
  console.log('team_work_collaborators', row.id ? 'ready' : 'missing')
} finally {
  await db.close()
}
