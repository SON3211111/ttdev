// v2 회의록 내용·검색어·내 결재 확인(읽기 전용). 사용: docker exec dev-backend node testing/v2-meeting-probe.mjs
// 한지민(일반 팀원), 그 팀 팀장, 대표·본부장·처음 관리자 중 한 명으로 실행하고 독립 SQL 건수와 대조한다.
import { database, query } from '../db/db.mjs'
import { meetingToolCall, BASE_V2 } from '../team/assistant-llm-v2.mjs'
import { runMeetingContent, runMyApprovals } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const today = '2026-12-04'
const cols = 'id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId'
const as = u => u && ({ ...u, isAdmin: !!u.isAdmin })
const [member] = await query(db, `SELECT TOP 1 ${cols} FROM team_users WHERE name LIKE N'한지민%' AND is_active=1`)
const [lead] = await query(db, `SELECT TOP 1 ${cols} FROM team_users WHERE managed_team_id=@t AND is_active=1`, { t: member.teamId })
const [boss] = await query(db, `SELECT TOP 1 ${cols} FROM team_users WHERE is_admin=1 AND is_active=1 AND (title IS NULL OR title IN (N'대표',N'본부장')) ORDER BY id`)
// 우리 팀 회의록에서 자주 나오는 낱말 하나를 검색어로 고른다
const [{ text }] = await query(db, "SELECT TOP 1 decisions AS text FROM team_meetings WHERE team_id=@t AND LEN(decisions)>4 ORDER BY meeting_date DESC", { t: member.teamId })
const word = text.split(/\s+/u).find(w => w.length >= 2 && !/[.,]/u.test(w)) ?? text.slice(0, 2)
const run = async (who, user, req) => {
  const c = meetingToolCall({ ...BASE_V2, action: 'meeting', ...req }, { today })
  const r = c.mine ? await runMyApprovals(db, user, c.mine) : await runMeetingContent(db, user, c.content, today)
  console.log(who, JSON.stringify(req), '\n  →', r.answer.split('\n').slice(0, 4).join(' / ').slice(0, 300), r.facts ? JSON.stringify(r.facts) : '')
  return r
}
const m = as(member)
await run('팀원', m, { output: 'detail' })
await run('팀원', m, { output: 'detail', period: 'last_week', meeting_kind: 'weekly' })
const kw = await run('팀원', m, { output: 'count', keyword: word })
const none = await run('팀원', m, { output: 'list', keyword: '존재하지않는검색어xyz', period: 'last_month' })
await run('팀원', m, { output: 'detail', scope: 'company' })
await run('팀원', m, { output: 'detail', team: '경영지원팀' })
await run('팀원', m, { approval: 'MINE' })
if (lead) await run('팀장 ' + lead.name, as(lead), { approval: 'MINE', output: 'count' })
if (boss) await run('관리자 ' + boss.name, as(boss), { approval: 'MINE', output: 'count' })
// 독립 SQL
const [ind] = await query(db, `SELECT COUNT(*) AS n FROM team_meetings WHERE team_id=@t AND (CHARINDEX(@w,agenda)>0 OR CHARINDEX(@w,decisions)>0 OR CHARINDEX(@w,followups)>0)`, { t: member.teamId, w: word })
const [pl] = await query(db, "SELECT COUNT(*) AS n FROM team_meetings WHERE team_id=@t AND approval_status='PENDING'", { t: member.teamId })
const [pa] = await query(db, "SELECT COUNT(*) AS n FROM team_meetings WHERE approval_status='PENDING'")
console.log(`독립 SQL: 검색어 ‘${word}’ 우리 팀 ${ind.n}건(어댑터 ${kw.facts.total}) / 우리 팀 결재 대기 ${pl.n} / 전사 결재 대기 ${pa.n}`)
// 검색어만으로 0건이면 검색어를 뺀 같은 조건(우리 팀·지난달)을 밝혀 보여 준다(2026-12-09)
const [loose] = await query(db, 'SELECT COUNT(*) AS n FROM team_meetings WHERE team_id=@t AND meeting_date BETWEEN @a AND @b', { t: member.teamId, a: '2026-11-01', b: '2026-11-30' })
console.log(`독립 SQL: 검색어 뺀 우리 팀 지난달 ${loose.n}건(어댑터 ${none.facts.withoutKeyword}) ${loose.n === none.facts.withoutKeyword && none.facts.total === 0 ? '일치' : '불일치'}`)
process.exit(0)
