// 2026-12 데모 데이터 추가(시연 준비, 2026-12-07). seed-demo.mjs·seed-demo-weekly.mjs와 같은 규칙으로 12월을 채운다.
// 실행: docker exec -i dev-backend node --input-type=module < scripts/seed-demo-december.mjs (SQLSERVER_DATABASE=ttech_demo)
// - 업무: 데모 7팀 × 12월 평일 × 하루 2건. 상태는 오늘 기준: 지난 마감 = 완료(5일에 1번 진행 중), 이번 주 마감 = 진행 중/대기 섞음, 그 뒤 = 대기.
// - 회의록: 오늘까지만(미래 회의록은 만들지 않는다). 일일회의 평일마다, 주간회의 주마다 월요일 날짜. 오늘 것은 초안.
// - 업무보고: 12월 주차(오늘이 속한 주까지). 팀마다 한 명은 미제출, 팀 보고는 일부 초안. 제출 시각은 그 주 금요일과 오늘 중 이른 날.
// 이미 12월 [테스트] 업무가 있으면 아무것도 넣지 않는다.
import { database, query, transaction } from './db/db.mjs'
import { categoriesByKind, readWork } from './team/team-work.mjs'
import { seoulToday, shiftDay } from './lib/validation.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const db = await database()
const topics = {
  QUOTE: '장비 견적 검토', DELIVERY: '납품 일정 확인', MEETING: '이해관계자 협의', OTHER: '후속 일정 정리',
  DEVELOP: '대시보드 개선', TEST: '기능 검증', FIELD: '현장 지원', PURCHASE: '구매 요청 검토',
  APPROVAL: '결재 서류 검토', HR: '온보딩 준비', ACCOUNTING: '정산 내역 검토',
}
const companiesByTeam = [
  ['삼성전자', '현대자동차', 'LG화학', 'SK하이닉스'],
  ['포스코', '한화에어로스페이스', '두산에너빌리티', 'HD현대중공업'],
  ['LG디스플레이', '삼성SDI', '기아', '롯데케미칼'],
  ['네이버', '카카오', 'LG CNS', '삼성SDS'],
  ['SK텔레콤', 'KT', '포스코DX', '현대오토에버'],
  ['한국전력공사', 'CJ제일제당', '신한은행', '대한항공'],
  ['LG에너지솔루션', '셀트리온', '삼성바이오로직스', '한국항공우주산업'],
]
const today = seoulToday()
const start = '2026-12-01', next = '2027-01-01'
const weekday = day => new Date(day).getUTCDay()
const mondayOf = day => shiftDay(day, 1 - (weekday(day) || 7))
const thisWeekEnd = shiftDay(mondayOf(today), 6)

try {
  const summary = await transaction(db, async tx => {
    const [lock] = await query(tx, "DECLARE @result int; EXEC @result=sp_getapplock @Resource=N'ttech-demo-seed',@LockMode='Exclusive'; SELECT @result AS result")
    if (lock.result < 0) throw new Error('Cannot acquire seed lock.')
    const [{ existing }] = await query(tx, "SELECT COUNT(*) AS existing FROM team_work WHERE start_date>=@start AND LEFT(title,5)=N'[테스트]'", { start })
    if (existing) return { skipped: true, existing }
    const [{ ceo }] = await query(tx, "SELECT id AS ceo FROM team_users WHERE email='ceo@example.test'")
    const teams = await query(tx, 'SELECT id,name,kind FROM teams ORDER BY sort_order,id')
    const counts = { work: 0, daily: 0, weekly: 0, personal: 0, team: 0 }
    for (const [index, team] of teams.entries()) {
      // seed-demo.mjs가 만든 팀원(팀장 먼저)만 쓴다. 데모 계정이 없는 팀(평가검증팀)은 건너뛴다.
      const people = (await query(tx, `SELECT id FROM team_users WHERE team_id=@team AND email LIKE 'team%.%@example.test' ORDER BY id`, { team: team.id })).map(row => row.id)
      if (people.length !== 4) continue
      const projects = companiesByTeam[index % companiesByTeam.length]
      let weekWork = [], dayIndex = 0
      for (let day = start; day < next; day = shiftDay(day, 1)) {
        const wd = weekday(day)
        if (!wd || wd === 6) continue
        const ids = []
        for (let n = 0; n < 2; n++) {
          const categories = categoriesByKind[team.kind]
          const category = categories[(dayIndex * 2 + n) % categories.length]
          const project = projects[(Math.floor(dayIndex / 5) + n + index) % projects.length]
          const due = shiftDay(day, n)
          const status = due < today ? (dayIndex % 5 === 0 ? 'IN_PROGRESS' : 'DONE')
            : due <= thisWeekEnd ? ((dayIndex + n + index) % 3 === 0 ? 'WAITING' : 'IN_PROGRESS')
            : 'WAITING'
          const [{ id }] = await query(tx, `INSERT INTO team_work(title,company,category,notes,start_date,due_date,status,assignee_id,created_by,team_id,completed_date,work_time,end_time,reminder_offsets)
            OUTPUT inserted.id VALUES (@title,@project,@category,@notes,@day,@due,@status,@owner,@lead,@team,@completed,'09:30','11:00',@alerts)`,
          { title: `[테스트] ${project} ${topics[category]}`, project, category, day, due, status, completed: status === 'DONE' ? due : null,
            notes: `${team.name} 담당자가 ${project}의 ${topics[category]} 결과를 확인합니다. 변경 사항은 다음 회의에서 공유하고 마감일 ${due}까지 반영합니다.`,
            owner: people[(dayIndex * 2 + n + index) % people.length], lead: people[0], team: team.id,
            alerts: JSON.stringify(['3일 전', '1일 전', '당일']) })
          ids.push(id)
          counts.work++
        }
        weekWork.push(...ids)
        const meeting = async (kind, date, linked) => {
          const status = date >= today ? 'DRAFT' : dayIndex % 4 === 0 ? 'PENDING' : 'APPROVED'
          await query(tx, `INSERT INTO team_meetings(meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,team_id,approved_by,approved_at)
            VALUES (@date,@kind,@actor,@agenda,@decisions,@followups,@linked,@status,@team,@approver,
              CASE WHEN @approver IS NOT NULL THEN CONVERT(datetime2,@date) END)`,
          { date, kind, actor: people[dayIndex % people.length], team: team.id, status, linked: JSON.stringify(linked),
            approver: status === 'APPROVED' ? (dayIndex % 2 ? people[0] : ceo) : null,
            agenda: `[테스트] ${team.name} ${kind === 'weekly' ? '주간' : '일일'}회의 · ${date} 업무 진행과 마감 점검`,
            decisions: dayIndex % 3 ? '진행 중인 업무를 우선 처리하고 검토 결과를 팀에 공유합니다.' : '검토를 마친 항목을 완료 처리하고 다음 일정의 담당자를 확인합니다.',
            followups: '연결된 캘린더 업무의 진행 상태와 지연 사유를 다음 회의에서 확인합니다.' })
        }
        if (day <= today) { await meeting('daily', day, ids); counts.daily++ }
        // 주간회의: 그 주의 마지막 평일(또는 오늘)에 월요일 날짜로 만든다. 11-30 주의 주간회의는 기존 시드에 있다.
        const monday = mondayOf(day)
        const lastOfWeek = wd === 5 || day === today
        if (lastOfWeek && day <= today && monday >= start) { await meeting('weekly', monday, weekWork); counts.weekly++ }
        if (wd === 5) weekWork = []
        dayIndex++
      }
    }
    // 업무보고: 12월 주간회의 주차(오늘이 속한 주까지)
    const weeks = await query(tx, `SELECT DISTINCT team_id AS team,CONVERT(char(10),meeting_date,23) AS week
      FROM team_meetings WHERE kind='weekly' AND LEFT(agenda,5)=N'[테스트]' AND meeting_date>=@start ORDER BY team,week`, { start })
    for (const [index, { team, week }] of weeks.entries()) {
      const members = await query(tx, `SELECT id,name,CASE WHEN managed_team_id=@team THEN 1 ELSE 0 END AS lead
        FROM team_users WHERE team_id=@team AND email LIKE 'team%.%@example.test' ORDER BY id`, { team })
      const end = shiftDay(week, 6), nextWeek = shiftDay(week, 7), nextEnd = shiftDay(week, 13)
      const bound = { week, end, next: nextWeek, nextEnd }
      const completed = await readWork(tx, "w.status='DONE' AND w.completed_date BETWEEN @week AND @end", bound, false, { team })
      const upcoming = await readWork(tx, "w.status<>'DONE' AND w.start_date<=@nextEnd AND w.due_date>=@next", bound, false, { team })
      const titles = items => items.slice(0, 4).map(item => item.title).join(' / ')
      const brief = ({ id, title, startDate, dueDate, status }) => ({ id, title, startDate, dueDate, status })
      const friday = shiftDay(week, 4)
      const submittedDay = friday < today ? friday : today
      async function insert(userId, kind, submit, done, planned, name) {
        const snapshot = submit && kind === 'personal' ? JSON.stringify({ completed: done.map(brief), upcoming: planned.map(brief) }) : null
        const rows = await query(tx, `INSERT INTO team_reports(week_start,user_id,kind,accomplishments,issues,next_plan,snapshot,submitted_at,team_id)
          OUTPUT inserted.user_id
          SELECT @week,@userId,@kind,@accomplishments,@issues,@plan,@snapshot,
            CASE WHEN @submit=1 THEN CONVERT(datetime2,@day) END,@team
          WHERE NOT EXISTS (SELECT 1 FROM team_reports WITH (UPDLOCK,HOLDLOCK)
            WHERE team_id=@team AND week_start=@week AND user_id=@userId AND kind=@kind)`,
        { week, team, userId, kind, submit: Number(submit), day: submittedDay, snapshot,
          accomplishments: `[테스트] ${name} 업무보고. 완료 ${done.length}건. ${titles(done)}`,
          issues: index % 3 ? '진행 중인 업무는 다음 회의에서 담당자와 마감일을 확인합니다.' : '업무 검토 결과 공유가 지연되어 다음 주 초에 일정을 다시 확인합니다.',
          plan: planned.length ? titles(planned) : '다음 주 회의에서 후속 업무와 일정을 확정합니다.' })
        counts[kind] += rows.length
      }
      // 팀마다 한 명은 미제출(주차마다 다른 사람). 초안은 남긴다.
      const missing = (index + team) % members.length
      for (const [i, person] of members.entries()) {
        await insert(person.id, 'personal', i !== missing, completed.filter(item => item.assigneeId === person.id), upcoming.filter(item => item.assigneeId === person.id), person.name)
      }
      const lead = members.find(person => person.lead)
      if (lead) await insert(lead.id, 'team', index % 5 !== 0, completed, upcoming, '팀')
    }
    return { start, end: shiftDay(next, -1), today, ...counts }
  })
  console.log(JSON.stringify(summary))
} finally {
  await db.close()
}
