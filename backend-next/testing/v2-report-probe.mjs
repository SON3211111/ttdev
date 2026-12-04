// v2 업무보고 실행 확인(읽기 전용): 한지민(평가검증팀 일반 팀원)과 그 팀 팀장으로 runReport를 실행하고, 제출 수를 독립 SQL과 대조한다.
// 사용: docker exec dev-backend node testing/v2-report-probe.mjs
import { database, query } from '../db/db.mjs'
import { runReport } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const today = '2026-12-04'
const asUser = u => ({ ...u, isAdmin: u.isAdmin === true || u.isAdmin === 1 })
const cols = 'id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId'
const [member] = await query(db, `SELECT TOP 1 ${cols} FROM team_users WHERE name LIKE N'한지민%' AND is_active=1 ORDER BY id`)
const [lead] = await query(db, `SELECT TOP 1 ${cols} FROM team_users WHERE managed_team_id=@t AND is_active=1`, { t: member.teamId })
// 데이터가 있는 주(가장 최근 제출 주)
const weeks = await query(db, `SELECT CONVERT(char(10),week_start,23) AS week,COUNT(*) AS n FROM team_reports WHERE kind='personal' AND submitted_at IS NOT NULL GROUP BY week_start ORDER BY week_start DESC`)
console.log('제출 있는 주(최근 5):', JSON.stringify(weeks.slice(0, 5)))
const week = weeks[0]?.week ?? '2026-11-30'
for (const [who, user] of [['팀원', asUser(member)], ['팀장', lead && asUser(lead)]]) {
  if (!user) { console.log(who, '없음'); continue }
  for (const call of [{ op: 'status', target: 'missing', week, team: '우리팀', count: false, person: '' }, { op: 'status', target: 'submitted', week, team: null, count: true, person: '' },
    { op: 'status', target: 'submitted', week, team: '경영지원팀', count: false, person: '' }, { op: 'content', week, team: '우리팀', person: 'self' },
    { op: 'content', week, team: '우리팀', person: '' }, { op: 'content', week, team: '경영지원팀', person: '' }]) {
    const r = await runReport(db, user, call, today)
    console.log(who, call.op, call.target ?? call.person ?? '', call.team, '\n  →', r.answer.split('\n').slice(0, 4).join(' / '), r.facts ? JSON.stringify(r.facts) : '')
  }
}
// 독립 SQL: 회사 전체 제출 인원(활성·소속 팀과 같은 팀 보고)
const [ind] = await query(db, `SELECT COUNT(DISTINCT r.user_id) AS submitted FROM team_reports r JOIN team_users u ON u.id=r.user_id
  WHERE r.kind='personal' AND r.week_start=@week AND r.submitted_at IS NOT NULL AND u.is_active=1 AND r.team_id=u.team_id`, { week })
const [members] = await query(db, 'SELECT COUNT(*) AS n FROM team_users WHERE is_active=1 AND team_id IS NOT NULL')
console.log('독립 SQL', week, '제출', ind.submitted, '활성 소속', members.n)
process.exit(0)
