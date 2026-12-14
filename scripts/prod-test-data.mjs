// 운영 DB에 확인용 테스트 데이터를 넣고(seed), 나중에 그것만 지운다(remove). 현황은 status.
// 실행: 백엔드 컨테이너 안에서 표준입력으로. 예) docker exec -i -e MODE=seed <backend> node --input-type=module < scripts/prod-test-data.mjs
//
// 표시 방법: 테스트 계정의 로그인 아이디는 'test.'로 시작하고 '@'가 없다(직원 계정은 이메일이라 겹치지 않는다).
// 지울 때는 테스트 계정이 만들었거나·맡았거나·개인 일정으로 가진 업무와, 그 계정이 쓴 회의·보고·알림·조직 기록을 모두 지운 뒤 계정을 지운다.
// 실제 직원 계정과 그 데이터는 건드리지 않는다. 테스트 중 실제 직원이 테스트 업무에 남긴 기록(이력·파일)은 업무와 함께 지워진다.
import { database, query, transaction } from './db/db.mjs'
import { hashPassword } from './team/team-auth.mjs'
import { categoriesByKind } from './team/team-work.mjs'
import { seoulToday, shiftDay } from './lib/validation.mjs'

const MODE = process.env.MODE
const PASSWORD = process.env.TEST_PASSWORD
if (!['seed', 'remove', 'status'].includes(MODE)) throw new Error('MODE must be seed, remove or status')
if (!['ttech', 'ttech_demo'].includes(process.env.SQLSERVER_DATABASE)) throw new Error('Unexpected database')

const TEST_USERS = "SELECT id FROM team_users WHERE email LIKE 'test.%' AND email NOT LIKE '%@%'"
const TEST_WORK = `SELECT id FROM team_work WHERE assignee_id IN (${TEST_USERS}) OR created_by IN (${TEST_USERS}) OR personal_owner_id IN (${TEST_USERS})`

const topics = {
  QUOTE: '장비 견적 검토', DELIVERY: '납품 일정 확인', MEETING: '고객사 협의', OTHER: '후속 일정 정리',
  DEVELOP: '대시보드 개선', TEST: '기능 검증', FIELD: '현장 지원', PURCHASE: '구매 요청 검토',
  APPROVAL: '결재 서류 검토', HR: '온보딩 준비', ACCOUNTING: '정산 내역 검토',
}
const companies = ['가나전자', '다라정밀', '마바산업', '사아테크', '자차물산', '카타솔루션', '파하에너지']
const people = ['김지우', '이민준', '박서연', '최현우']

async function counts(db) {
  const [row] = await query(db, `SELECT
    (SELECT COUNT(*) FROM team_users WHERE id IN (${TEST_USERS})) AS users,
    (SELECT COUNT(*) FROM team_work WHERE id IN (${TEST_WORK})) AS work,
    (SELECT COUNT(*) FROM team_meetings WHERE author_id IN (${TEST_USERS})) AS meetings,
    (SELECT COUNT(*) FROM team_reports WHERE user_id IN (${TEST_USERS})) AS reports,
    (SELECT COUNT(*) FROM team_notifications WHERE user_id IN (${TEST_USERS}) OR actor_id IN (${TEST_USERS})) AS notifications,
    (SELECT COUNT(*) FROM team_users) AS allUsers, (SELECT COUNT(*) FROM team_work) AS allWork, (SELECT COUNT(*) FROM team_meetings) AS allMeetings`)
  return row
}

const db = await database()
try {
  if (MODE === 'status') console.log(JSON.stringify(await counts(db)))

  if (MODE === 'seed') {
    if (!PASSWORD) throw new Error('Set TEST_PASSWORD')
    const passwordHash = await hashPassword(PASSWORD)
    const today = seoulToday()
    const start = shiftDay(today.slice(0, 7) + '-01', -1).slice(0, 7) + '-01'
    const next = shiftDay(today.slice(0, 7) + '-01', 32).slice(0, 7) + '-01'
    const summary = await transaction(db, async tx => {
      const [{ existing }] = await query(tx, `SELECT COUNT(*) AS existing FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id IN (${TEST_USERS})`)
      if (existing) throw new Error('Test data already exists. Run remove first.')
      const teams = await query(tx, 'SELECT id,name,kind FROM teams ORDER BY sort_order,id')
      let work = 0, meetings = 0
      for (const [index, team] of teams.entries()) {
        const members = []
        for (const [i, name] of people.entries()) {
          // 모두 '프로'(팀원)로 만든다. 팀 안 권한은 직급과 관계없이 같고, 팀장 자리는 팀마다 하나라 나중에 실제 팀장 지정과 부딪히지 않게 한다.
          const [{ id }] = await query(tx, `INSERT INTO team_users(email,name,title,role,team_id,managed_team_id,is_admin,password_hash)
            OUTPUT inserted.id VALUES (@email,@name,@title,'MEMBER',@team,NULL,0,@passwordHash)`,
          { email: `test.t${index + 1}.m${i + 1}`, name: `${name}(테스트)`, title: '프로', team: team.id, passwordHash })
          members.push(id)
        }
        let week = []
        let dayIndex = 0
        for (let day = start; day < next; day = shiftDay(day, 1)) {
          const weekday = new Date(day).getUTCDay()
          if (!weekday || weekday === 6) continue
          const ids = []
          for (let n = 0; n < 2; n++) {
            const categories = categoriesByKind[team.kind]
            const category = categories[(dayIndex * 2 + n) % categories.length]
            const company = companies[(Math.floor(dayIndex / 5) + n + index) % companies.length]
            const due = shiftDay(day, n)
            const status = due > today ? 'WAITING' : dayIndex % 5 === 0 ? 'IN_PROGRESS' : 'DONE'
            const [{ id }] = await query(tx, `INSERT INTO team_work(title,company,category,notes,start_date,due_date,status,assignee_id,created_by,team_id,completed_date,work_time,end_time,reminder_offsets)
              OUTPUT inserted.id VALUES (@title,@company,@category,@notes,@day,@due,@status,@owner,@lead,@team,@completed,'09:30','11:00',@alerts)`,
            { title: `[테스트] ${company} ${topics[category]}`, company, category, day, due, status, completed: status === 'DONE' ? due : null,
              notes: `테스트 데이터입니다. ${company} ${topics[category]} 결과를 확인하고 마감일 ${due}까지 반영합니다.`,
              owner: members[(dayIndex * 2 + n) % members.length], lead: members[0], team: team.id,
              alerts: JSON.stringify(['1일 전', '당일']) })
            ids.push(id)
            work++
          }
          week.push(...ids)
          // 회의록은 팀·날짜·종류마다 하나뿐이다. 실제 회의록 작성을 막지 않도록 오늘 이전의 빈 자리에만 넣는다.
          const meeting = async (kind, date, linked) => {
            if (date >= today) return
            const [{ n }] = await query(tx, `IF NOT EXISTS (SELECT 1 FROM team_meetings WHERE team_id=@team AND meeting_date=@date AND kind=@kind)
              INSERT INTO team_meetings(meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,team_id)
              VALUES (@date,@kind,@author,@agenda,@decisions,@followups,@linked,'DRAFT',@team);
              SELECT @@ROWCOUNT AS n`,
            { date, kind, author: members[dayIndex % members.length], team: team.id, linked: JSON.stringify(linked),
              agenda: `[테스트] ${team.name} ${kind === 'weekly' ? '주간' : '일일'}회의 · ${date}`,
              decisions: '진행 중인 업무를 우선 처리하고 결과를 팀에 공유합니다.',
              followups: '연결된 업무의 진행 상태를 다음 회의에서 확인합니다.' })
            meetings += n
          }
          if (dayIndex % 2 === 0) await meeting('daily', day, ids)
          if (weekday === 5) { await meeting('weekly', shiftDay(day, -4), week); week = [] }
          dayIndex++
        }
      }
      return { teams: teams.length, accounts: teams.length * people.length, work, meetings, range: [start, shiftDay(next, -1)] }
    })
    console.log(JSON.stringify(summary))
  }

  if (MODE === 'remove') {
    const removed = await transaction(db, async tx => {
      const step = async (name, sql) => { const result = await query(tx, sql + '; SELECT @@ROWCOUNT AS n'); return [name, result.at(-1)?.n ?? 0] }
      const users = await query(tx, `SELECT id FROM team_users WITH (UPDLOCK,HOLDLOCK) WHERE id IN (${TEST_USERS})`)
      if (!users.length) return { users: 0 }
      const done = []
      done.push(await step('notifications', `DELETE FROM team_notifications WHERE user_id IN (${TEST_USERS}) OR actor_id IN (${TEST_USERS})`))
      done.push(await step('quoteLinks', `UPDATE team_work SET source_quote_id=NULL WHERE source_quote_id IN (${TEST_WORK}) AND id NOT IN (${TEST_WORK})`))
      done.push(await step('otherWorkFiles', `DELETE FROM team_work_files WHERE uploaded_by IN (${TEST_USERS}) AND work_id NOT IN (${TEST_WORK})`))
      done.push(await step('otherWorkHistory', `DELETE FROM team_work_history WHERE actor_id IN (${TEST_USERS}) AND work_id NOT IN (${TEST_WORK})`))
      done.push(await step('work', `DELETE FROM team_work WHERE id IN (${TEST_WORK})`))
      done.push(await step('meetings', `DELETE FROM team_meetings WHERE author_id IN (${TEST_USERS})`))
      done.push(await step('meetingApprovals', `UPDATE team_meetings SET approved_by=NULL WHERE approved_by IN (${TEST_USERS})`))
      done.push(await step('reports', `DELETE FROM team_reports WHERE user_id IN (${TEST_USERS})`))
      done.push(await step('orgHistory', `DELETE FROM team_org_history WHERE actor_id IN (${TEST_USERS}) OR target_id IN (${TEST_USERS})`))
      done.push(await step('invites', `DELETE FROM team_invites WHERE invited_by IN (${TEST_USERS})`))
      done.push(await step('users', `DELETE FROM team_users WHERE id IN (SELECT id FROM (${TEST_USERS}) AS t)`))
      return Object.fromEntries(done)
    })
    console.log(JSON.stringify(removed))
    console.log(JSON.stringify(await counts(db)))
  }
} finally {
  await db.close()
}
