// v2 별칭 확인(읽기 전용): 등록 업체·한지민 팀 직원으로 별칭 표를 만들고, 별칭 질문과 정식 이름 질문의 결과가 같은지 본다.
// 사용: docker exec dev-backend node testing/v2-alias-probe.mjs
import { database, query } from '../db/db.mjs'
import { companyAliasesFor, personAliasesFor } from '../team/assistant-aliases.mjs'
import { BASE_V2, workListCall } from '../team/assistant-llm-v2.mjs'
import { runWorkList } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const today = '2026-12-04'
const [u] = await query(db, "SELECT TOP 1 id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId FROM team_users WHERE name LIKE N'한지민%' AND is_active=1")
const user = { ...u, isAdmin: !!u.isAdmin }
const companies = (await query(db, 'SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL AND LEN(company)>=2')).map(r => r.company)
const people = (await query(db, 'SELECT name FROM team_users WHERE team_id=@t AND is_active=1', { t: user.teamId })).map(r => r.name.replace(/\s+\(.*$/u, ''))
const ca = companyAliasesFor(companies), pa = personAliasesFor(people)
console.log('등록 업체', companies.length, '별칭 쓰는 업체', Object.keys(ca).length, JSON.stringify(Object.fromEntries(Object.entries(ca).slice(0, 6))))
console.log('팀 직원 별칭', JSON.stringify(pa))
const ctx = question => ({ question, today, viewerName: user.name.replace(/\s+\(.*$/u, ''), companies, context: null, people, companyAliases: ca, personAliases: pa })
const total = async (q, r) => (await runWorkList(db, user, workListCall({ ...BASE_V2, action: 'work', ...r }, ctx(q)), { question: q, today })).result
for (const [a, b, r] of [['케이티 업무 보여줘', 'KT 업무 보여줘', { include_companies: ['KT'] }], ['도윤씨 업무 보여줘', '강도윤 업무 보여줘', { person: '강도윤' }]]) {
  const x = await total(a, r), y = await total(b, r)
  console.log(a, x.sources.length, '/', b, y.sources.length, '→', x.answer.split('\n')[0])
}
process.exit(0)
