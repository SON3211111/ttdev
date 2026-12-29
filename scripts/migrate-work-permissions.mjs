// 직원별 권한 칸과 마지막 로그인 칸(team_users.can_manage_team_work·can_view_all_teams·can_manage_system·last_login_at)을 데모 DB에 만든다(2026-12-29). 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다. 여러 번 실행해도 안전하다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-work-permissions.mjs
// 운영은 배포 때 db-init(db/db.mjs)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateManagerPermissions, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, migrateManagerPermissions)
  const [row] = await query(db, `SELECT COUNT(*) AS users,SUM(CAST(can_manage_team_work AS int)) AS managers,SUM(CAST(can_view_all_teams AS int)) AS viewers FROM team_users`)
  console.log(JSON.stringify(row))
} finally {
  await db.close()
}
