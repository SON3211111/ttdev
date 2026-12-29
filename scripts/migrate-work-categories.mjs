// 업무구분 표(work_categories)와 관리 메뉴 권한 칸(team_users.can_manage_org·can_manage_work)을 데모 DB에 만든다(2026-12-29).
// 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다. 여러 번 실행해도 안전하다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-work-categories.mjs
// 운영은 배포 때 db-init(db/db.mjs)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateManagerPermissions, migrateWorkCategories, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, async tx => {
    await migrateWorkCategories(tx)
    await migrateManagerPermissions(tx)
  })
  const [row] = await query(db, `SELECT (SELECT COUNT(*) FROM work_categories) AS categories,
    (SELECT COUNT(*) FROM team_work) AS works,
    (SELECT COUNT(*) FROM team_work w CROSS APPLY STRING_SPLIT(COALESCE(w.categories,w.category),',') x
      WHERE NOT EXISTS (SELECT 1 FROM work_categories c WHERE c.code=x.value)) AS unknownCodes,
    OBJECT_ID(N'dbo.team_work_category_fk',N'F') AS fk, OBJECT_ID(N'dbo.team_work_category',N'C') AS oldCheck,
    COL_LENGTH('dbo.team_users','can_manage_work') AS permissions`)
  console.log(JSON.stringify({ ...row, fk: !!row.fk, oldCheck: !!row.oldCheck, permissions: !!row.permissions }))
} finally {
  await db.close()
}
