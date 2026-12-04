// R1 결정 반영 확인(읽기 전용): 소속 조회·부서 이름 거르기·회의록 작성자/결재자·제출 시각. 사용: docker exec dev-backend node testing/v2-r1-probe.mjs
import { database, query } from '../db/db.mjs'
import { BASE_V2, orgCall, meetingToolCall } from '../team/assistant-llm-v2.mjs'
import { runOrg, runMeetingContent, runReport } from '../team/assistant-llm-v2-exec.mjs'
const db = await database()
const today = '2026-12-04'
const [u] = await query(db, "SELECT TOP 1 id,name,team_id AS teamId,is_admin AS isAdmin,title,managed_team_id AS managedTeamId FROM team_users WHERE name LIKE N'한지민%' AND is_active=1")
const user = { ...u, isAdmin: !!u.isAdmin }
const show = (label, r) => console.log(label, '\n  →', r.answer.split('\n').slice(0, 6).join(' / '))
show('서유나 부서', await runOrg(db, user, orgCall({ ...BASE_V2, action: 'org', org_target: 'members', person: '서유나' })))
show('김지우 부서', await runOrg(db, user, orgCall({ ...BASE_V2, action: 'org', org_target: 'members', person: '김지우' })))
show('기술영업 부서들', await runOrg(db, user, orgCall({ ...BASE_V2, action: 'org', org_target: 'teams', keyword: '기술영업' })))
show('서울지사', await runOrg(db, user, orgCall({ ...BASE_V2, action: 'org', org_target: 'teams', keyword: '서울지사' })))
const c = meetingToolCall({ ...BASE_V2, action: 'meeting', output: 'detail', period_text: '11월 27일' }, { today, question: '11월 27일 회의록 누가 올렸어' }).content
show('11-27 회의록 작성자', await runMeetingContent(db, user, c, today))
show('11-24 결재자', await runMeetingContent(db, user, { ...c, period: { start: '2026-11-24', end: '2026-11-24' } }, today))
show('경영지원팀 이민준 제출', await runReport(db, user, { op: 'status', target: 'submitted', week: '2026-11-30', team: '경영지원팀', count: false, person: '이민준' }, today))
process.exit(0)
