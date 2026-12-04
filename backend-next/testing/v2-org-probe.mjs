// v2 조직 실행 확인(읽기 전용): 한지민(평가검증팀 일반 팀원)으로 runOrg를 실행한다. 사용: docker exec dev-backend node testing/v2-org-probe.mjs
import { database, query } from '../db/db.mjs'
import { runOrg } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const [u] = await query(db, "SELECT TOP 1 id,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId FROM team_users WHERE name LIKE N'한지민%' AND is_active=1 ORDER BY id")
const user = { ...u, isAdmin: u.isAdmin === true || u.isAdmin === 1 }
for (const call of [{ op: 'members', team: '우리팀', company: false }, { op: 'headcount', team: '경영지원팀', company: false }, { op: 'headcount', team: '우리팀', company: false },
  { op: 'headcount', team: null, company: true }, { op: 'teams' }, { op: 'headcount', team: '없는팀', company: false }]) {
  const r = await runOrg(db, user, call)
  console.log(JSON.stringify(call), '\n  →', r.answer.split('\n').slice(0, 4).join(' / '), r.facts ? JSON.stringify(r.facts) : '')
}
process.exit(0)
