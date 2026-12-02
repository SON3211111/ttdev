// 평가용 팀(2026-12-02, 로드맵 5번 평가 데이터 다양화). 기존 7개 팀과 분포가 다른 별도 팀을 ttech_demo에만 추가한다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/seed-eval-team.mjs
// 원칙: 이미 ‘평가검증팀’이 있으면 아무것도 하지 않는다(반복 실행 안전). 기존 팀·업무·회의록은 바꾸지 않는다.
// 계정 비밀번호는 코드에 쓰지 않고 기존 데모 계정의 해시를 복사한다(출력하지 않음).
// 분포(기존 팀: 83건·완료 61·진행 16·대기 6·담당자 4명·업체 4곳과 다르게):
//   담당자 6명(팀장 포함), 한 명에게 업무가 몰림 · 업체 6곳(대기 0건 업체·완료만 있는 업체·미완료만 있는 업체 포함)
//   오늘 이후 마감(7일·14일 이내, 다음 달) · 기한 초과 미완료 · 지난주 회의록(승인 3·결재 대기 1)
import { database, query, transaction } from './db/db.mjs'
import { seoulToday, shiftDay } from './lib/validation.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const TEAM = '평가검증팀'
const today = seoulToday()
const db = await database()
// [업체, 상태, 마감일(오늘 기준 일수)] — 상태: D 완료, P 진행 중, W 대기
const plan = [
  ...['KT'].flatMap(c => [[c, 'P', -48], [c, 'W', -41], [c, 'D', -30], [c, 'D', -20], [c, 'P', -5], [c, 'P', 0], [c, 'W', 2], [c, 'P', 5], [c, 'W', 9], [c, 'D', -12], [c, 'P', 16], [c, 'D', -2]]),
  ...['네이버'].flatMap(c => [[c, 'D', -25], [c, 'D', -18], [c, 'D', -9], [c, 'D', -4], [c, 'D', -1], [c, 'D', -15], [c, 'P', 1], [c, 'P', 4], [c, 'P', 12], [c, 'P', -3]]),
  ...['한빛상사'].flatMap(c => [[c, 'P', -6], [c, 'W', -2], [c, 'P', 3], [c, 'W', 5], [c, 'W', 6], [c, 'P', 10], [c, 'W', 20], [c, 'P', 35]]),
  ...['가온테크'].flatMap(c => [[c, 'D', -22], [c, 'D', -16], [c, 'D', -11], [c, 'D', -8], [c, 'D', -3], [c, 'D', 0]]),
  ...['대한항공'].flatMap(c => [[c, 'D', -14], [c, 'D', -7], [c, 'P', -1], [c, 'P', 2], [c, 'P', 7], [c, 'W', 4], [c, 'W', 8], [c, 'W', 13], [c, 'W', 25], [c, 'W', 40]]),
  ...['셀트리온'].flatMap(c => [[c, 'D', -19], [c, 'D', -10], [c, 'D', -6], [c, 'P', -9], [c, 'P', 6], [c, 'W', -4], [c, 'W', 11], [c, 'W', 30]]),
]
const statusOf = { D: 'DONE', P: 'IN_PROGRESS', W: 'WAITING' }
const topics = ['기능 검증', '대시보드 개선', '현장 지원', '이해관계자 협의', '후속 일정 정리']
const categories = ['TEST', 'DEVELOP', 'FIELD', 'MEETING', 'OTHER']

try {
  const summary = await transaction(db, async tx => {
    const [existing] = await query(tx, 'SELECT id FROM teams WHERE name=@name', { name: TEAM })
    if (existing) return { skipped: true, team: existing.id }
    const [{ hash }] = await query(tx, "SELECT password_hash AS hash FROM team_users WHERE email=N'team5.member1@example.test'")
    const [{ id: team }] = await query(tx, `INSERT INTO teams(name,kind,location,sort_order) OUTPUT inserted.id VALUES (@name,'DEV',N'대구 본사',80)`, { name: TEAM })
    const people = []
    for (const [i, name] of ['강도윤', '한지민', '오세훈', '서유나', '문태오', '배수아'].entries()) {
      const lead = i === 0
      const [{ id }] = await query(tx, `INSERT INTO team_users(email,name,title,role,team_id,managed_team_id,is_admin,password_hash)
        OUTPUT inserted.id VALUES (@email,@name,@title,@role,@team,@managed,0,@hash)`,
      { email: `eval.${lead ? 'lead' : 'member' + i}@example.test`, name: `${name} (${TEAM})`, title: lead ? '팀장' : '프로', role: lead ? 'LEAD' : 'MEMBER',
        team, managed: lead ? team : null, hash })
      people.push(id)
    }
    // 담당자 쏠림: 한지민(member1)이 절반 이상, 나머지는 돌아가며. 팀장도 몇 건 맡는다.
    const assignee = i => i % 9 < 5 ? people[1] : people[[0, 2, 3, 4, 5][i % 5]]
    let work = 0
    for (const [i, [company, s, offset]] of plan.entries()) {
      const due = shiftDay(today, offset), status = statusOf[s]
      await query(tx, `INSERT INTO team_work(title,company,category,notes,start_date,due_date,status,assignee_id,created_by,team_id,completed_date,work_time,end_time,reminder_offsets)
        VALUES (@title,@company,@category,@notes,@start,@due,@status,@owner,@lead,@team,@completed,'10:00','11:30',@alerts)`,
      { title: `[평가] ${company} ${topics[i % topics.length]}`, company, category: categories[i % categories.length],
        notes: `${TEAM} 평가용 업무입니다. ${company}의 ${topics[i % topics.length]} 진행 상황을 확인합니다.`,
        start: shiftDay(due, -3), due, status, owner: assignee(i), lead: people[0], team,
        completed: status === 'DONE' ? (due <= today ? due : today) : null, alerts: JSON.stringify(['1일 전', '당일']) })
      work++
    }
    // 지난주(월~일) 회의록: 승인 3건, 결재 대기 1건
    const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
    const lastMonday = shiftDay(today, -weekday - 7)
    const meetings = [[0, 'weekly', 'APPROVED'], [1, 'daily', 'APPROVED'], [3, 'daily', 'APPROVED'], [4, 'daily', 'PENDING']]
    for (const [d, kind, status] of meetings) {
      const date = shiftDay(lastMonday, d)
      await query(tx, `INSERT INTO team_meetings(meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,team_id,approved_by,approved_at)
        VALUES (@date,@kind,@actor,@agenda,@decisions,@followups,'[]',@status,@team,@approver,CASE WHEN @approver IS NOT NULL THEN CONVERT(datetime2,@date) END)`,
      { date, kind, actor: people[1], team, status, approver: status === 'APPROVED' ? people[0] : null,
        agenda: `[평가] ${TEAM} ${kind === 'weekly' ? '주간' : '일일'}회의 · ${date}`, decisions: '대한항공 대기 업무의 착수 순서를 정합니다.',
        followups: '한빛상사 미완료 업무의 담당자를 다시 확인합니다.' })
    }
    return { team, accounts: people.length, work, meetings: meetings.length, lastMonday }
  })
  console.log(JSON.stringify(summary))
} finally {
  await db.close()
}
