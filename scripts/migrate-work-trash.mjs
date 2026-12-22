// 업무 휴지통 칸(team_work.deleted_at·deleted_by)을 데모 DB에 만든다(2026-12-22). 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-work-trash.mjs
// 운영은 배포 때 db-init(db/db.mjs의 migrateWorkTrash)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateWorkTrash, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, tx => migrateWorkTrash(tx))
  const [row] = await query(db, "SELECT COL_LENGTH('dbo.team_work','deleted_at') AS deletedAt, COL_LENGTH('dbo.team_work','deleted_by') AS deletedBy")
  console.log('team_work trash columns', row.deletedAt && row.deletedBy ? 'ready' : 'missing')
} finally {
  await db.close()
}
