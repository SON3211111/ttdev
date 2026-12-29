// 직급 표(job_titles)를 데모 DB에 만든다(2026-12-29). 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다. 여러 번 실행해도 안전하다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-job-titles.mjs
// 운영은 배포 때 db-init(db/db.mjs)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateJobTitles, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, migrateJobTitles)
  const [row] = await query(db, `SELECT (SELECT COUNT(*) FROM job_titles) AS titles, (SELECT COUNT(*) FROM team_users) AS users,
    (SELECT COUNT(*) FROM team_users u WHERE u.title IS NOT NULL AND NOT EXISTS (SELECT 1 FROM job_titles j WHERE j.code=u.title)) AS unknownTitles,
    OBJECT_ID(N'dbo.team_users_title_fk',N'F') AS fk, OBJECT_ID(N'dbo.team_users_title_check',N'C') AS oldCheck, OBJECT_ID(N'dbo.team_users_membership_by_title',N'C') AS membership`)
  console.log(JSON.stringify({ ...row, fk: !!row.fk, oldCheck: !!row.oldCheck, membership: !!row.membership }))
} finally {
  await db.close()
}
