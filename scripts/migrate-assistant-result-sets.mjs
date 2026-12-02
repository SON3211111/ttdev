// AI 비서 결과 집합 보관 테이블을 데모 DB에 만든다(로드맵 3단계, 2026-12-02). 개발 컨테이너는 자동 마이그레이션을 끄므로 한 번 실행한다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/migrate-assistant-result-sets.mjs
// 운영은 시작 시 자동 마이그레이션(db/db.mjs의 migrateAssistantResultSets)으로 만들어진다. 이 스크립트는 ttech_demo에서만 동작한다.
import { database, migrateAssistantResultSets, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
try {
  await transaction(db, tx => migrateAssistantResultSets(tx))
  console.log('assistant_result_sets ready')
} finally {
  await db.close()
}
