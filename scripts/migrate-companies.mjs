// 업체 표(companies·company_contacts)를 데모 DB에 만들고 팀·전체 공개 업무에 적힌 업체 이름을 등록한다(2026-12-29). 여러 번 실행해도 안전하다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-companies.mjs
// 운영은 배포 때 db-init(db/db.mjs)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateCompanies, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, migrateCompanies)
  // 작성자 칸이 생기기 전에 만든 데모 표를 맞춘다. 운영은 처음부터 이 칸과 함께 만들어진다.
  await query(db, `IF COL_LENGTH('dbo.companies','created_by') IS NULL ALTER TABLE dbo.companies ADD created_by int NULL REFERENCES dbo.team_users(id),
    created_at datetime2 NOT NULL CONSTRAINT companies_created_default DEFAULT SYSUTCDATETIME()`)
  const [row] = await query(db, `SELECT (SELECT COUNT(*) FROM companies) AS companies,(SELECT COUNT(*) FROM company_contacts) AS contacts,
    (SELECT COUNT(*) FROM team_work w WHERE w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND LEN(w.company)>0 AND NOT EXISTS (SELECT 1 FROM companies c WHERE c.name=w.company)) AS unregisteredWork`)
  console.log(JSON.stringify(row))
} finally {
  await db.close()
}
