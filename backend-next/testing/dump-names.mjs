// 채점용 이름 목록(읽기 전용): 서버가 LLM에 주는 것과 같은 등록 업체·직원 이름(knownCompanies·knownPeople 쿼리와 같음)을 JSON으로 출력한다.
// 사용: docker exec -w /app dev-backend node testing/dump-names.mjs > ../scripts/assistant-eval/finetune/bench/rounds/names-db.json
import { database, query } from '../db/db.mjs'
const db = await database()
const companies = (await query(db, 'SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL AND LEN(company)>=2')).map(r => r.company).filter(n => typeof n === 'string').sort()
const people = [...new Set((await query(db, 'SELECT DISTINCT name FROM team_users WHERE name IS NOT NULL')).map(r => String(r.name).replace(/\s+\([^)]*\)$/u, '').trim()).filter(n => n.length >= 2))].sort()
console.log(JSON.stringify({ at: '2026-12-04', companies, people }))
process.exit(0)
