// v2 업무보고 내용 확인(읽기 전용): 경영지원팀 팀장·팀원으로 내용 조회. 사용: docker exec dev-backend node testing/v2-report-probe2.mjs
import { database, query } from '../db/db.mjs'
import { runReport } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const cols = 'u.id,u.name,u.team_id AS teamId,u.is_admin AS isAdmin,u.managed_team_id AS managedTeamId'
const [team] = await query(db, "SELECT id FROM teams WHERE REPLACE(name,N' ',N'')=N'경영지원팀'")
const [lead] = await query(db, `SELECT ${cols} FROM team_users u WHERE u.managed_team_id=@t AND u.is_active=1`, { t: team.id })
const people = await query(db, `SELECT ${cols} FROM team_users u WHERE u.team_id=@t AND u.is_active=1 AND (u.managed_team_id IS NULL OR u.managed_team_id<>@t) ORDER BY u.id`, { t: team.id })
const week = '2026-11-30'
if (process.env.WHO) people.push({ name: process.env.WHO })
const other = people[0]
for (const [who, user] of [['팀장 ' + lead?.name, lead], ['팀원 ' + other.name, other]]) {
  if (!user) continue
  for (const call of [{ op: 'content', week, team: '우리팀', person: 'self' }, { op: 'content', week, team: '우리팀', person: '' },
    { op: 'content', week, team: '우리팀', person: people.at(-1).name.replace(/\s+\(.*$/u, '') }, { op: 'status', target: 'submitted', week, team: '우리팀', count: false, person: people.at(-1).name.replace(/\s+\(.*$/u, '') }]) {
    const r = await runReport(db, { ...user, isAdmin: !!user.isAdmin }, call, '2026-12-04')
    console.log(who, call.op, call.person, '\n  →', r.answer.split('\n').slice(0, 4).join(' / ').slice(0, 260))
  }
}
process.exit(0)
