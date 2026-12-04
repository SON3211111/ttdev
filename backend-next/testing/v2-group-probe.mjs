// v2 업무 집계 실행 확인(읽기 전용): 한지민으로 workGroupCall → runWorkGroup, 합계를 독립 SQL과 대조. 사용: docker exec -w /app dev-backend node testing/v2-group-probe.mjs
import { database, query } from '../db/db.mjs'
import { BASE_V2, workGroupCall } from '../team/assistant-llm-v2.mjs'
import { runWorkGroup } from '../team/assistant-llm-v2-exec.mjs'
const today = '2026-12-04'
const db = await database()
const [u] = await query(db, "SELECT TOP 1 id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId FROM team_users WHERE name LIKE N'한지민%' AND is_active=1 ORDER BY id")
const user = { ...u, isAdmin: u.isAdmin === true || u.isAdmin === 1 }
const cases = [
  { group_by: 'company', status: 'waiting' },
  { group_by: 'person', status: 'progress' },
  { group_by: 'status', period: 'none', period_text: '', date_field: 'due' },
  { group_by: 'company', status: 'done', period: 'last_month', period_text: '지난달', date_field: 'completed' },
]
for (const c of cases) {
  const call = workGroupCall({ ...BASE_V2, action: 'work', output: 'group_count', ...c }, { today })
  const r = await runWorkGroup(db, user, call, today)
  const rows = r.display?.table?.rows ?? []
  console.log(JSON.stringify(call.params), '\n  →', r.answer.split('\n').slice(0, 5).join(' / '), '| 행 합계', rows.reduce((s, x) => s + x[1], 0))
}
// 독립 SQL: 평가검증팀 업무(팀 업무만, 열람 조건 단순화) 상태별 합계
const [own] = await query(db, `SELECT COUNT(*) AS total, SUM(CASE WHEN status='WAITING' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN status='IN_PROGRESS' THEN 1 ELSE 0 END) AS progress FROM team_work WHERE team_id=@t`, { t: user.teamId })
console.log('독립 SQL(팀 업무 전체):', JSON.stringify(own))
process.exit(0)
