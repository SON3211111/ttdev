// v2 업무 정렬·비교 확인(읽기 전용). 사용: docker exec dev-backend node testing/v2-work-probe.mjs
import { database, query } from '../db/db.mjs'
import { BASE_V2, workListCall, workCompareCall } from '../team/assistant-llm-v2.mjs'
import { runWorkList, runWorkCompare } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const today = '2026-12-04'
const [u] = await query(db, "SELECT TOP 1 id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId FROM team_users WHERE name LIKE N'한지민%' AND is_active=1")
const user = { ...u, isAdmin: !!u.isAdmin }
const people = (await query(db, 'SELECT name FROM team_users WHERE team_id=@t AND is_active=1', { t: user.teamId })).map(r => r.name.replace(/\s+\(.*$/u, ''))
const companies = (await query(db, "SELECT DISTINCT company AS c FROM team_work WHERE team_id=@t AND company<>N''", { t: user.teamId })).map(r => r.c)
const ctx = question => ({ question, today, viewerName: user.name, companies, context: null, people })
const base = { ...BASE_V2, action: 'work' }
for (const [q, r] of [['진행 중인 업무 마감 늦은 순으로', { status: 'progress', status_text: '진행 중', sort: 'due_desc' }], ['진행 중인 업무 마감 빠른 순으로', { status: 'progress', status_text: '진행 중', sort: 'due_asc' }]]) {
  const ran = await runWorkList(db, user, workListCall({ ...base, ...r }, ctx(q)), { question: q, today })
  const dates = ran.result.sources.map(s => s.date)
  console.log(q, '\n  →', ran.result.answer.split('\n').join(' / '), '\n  검증', ran.verification.status, ran.verification.checks.map(c => `${c.label}:${c.ok}`).join(', '), '\n  처음·끝', dates[0], dates.at(-1))
}
const [p1, p2] = people.map(n => n.replace(/\s+\(.*$/u, '')).filter(n => n !== '한지민')
const q1 = `${p1}이랑 ${p2} 중에 누가 진행 중인 업무 많아`
const c1 = workCompareCall([{ ...base, status: 'progress', status_text: '진행 중', person: p1 }, { ...base, status: 'progress', status_text: '진행 중', person: p2 }], ctx(q1))
const r1 = await runWorkCompare(db, user, c1, { question: q1, today })
console.log(q1, '\n  →', r1.answer?.split('\n').join(' / '), r1.verification?.status)
const [k1, k2] = companies
const q2 = `${k1}랑 ${k2} 중 마감 먼저 오는 미완료 업무`
const c2 = workCompareCall([{ ...base, status: 'open', status_text: '미완료', include_companies: [k1], sort: 'due_asc' }, { ...base, status: 'open', status_text: '미완료', include_companies: [k2], sort: 'due_asc' }], ctx(q2))
const r2 = await runWorkCompare(db, user, c2, { question: q2, today })
console.log(q2, '\n  →', r2.answer?.split('\n').join(' / '), r2.verification?.status)
// 독립 SQL
const cnt = async (where, p) => (await query(db, `SELECT COUNT(*) AS n FROM team_work w JOIN team_users a ON a.id=w.assignee_id WHERE w.team_id=@t AND w.personal_owner_id IS NULL AND ${where}`, { t: user.teamId, ...p }))[0].n
const first = async c => (await query(db, `SELECT TOP 1 CONVERT(char(10),due_date,23) AS d FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND status<>'DONE' AND company=@c ORDER BY due_date`, { t: user.teamId, c }))[0]?.d
console.log('독립 SQL: 진행', p1, await cnt("w.status='IN_PROGRESS' AND a.name LIKE @n", { n: p1 + '%' }), p2, await cnt("w.status='IN_PROGRESS' AND a.name LIKE @n", { n: p2 + '%' }),
  '| 우리 팀 진행', await cnt("w.status='IN_PROGRESS'", {}), '| 미완료 가장 이른 마감', k1, await first(k1), k2, await first(k2))
process.exit(0)
