// 평가 전용 격리 DB(ttech_rag_eval)에 평가 원문을 넣고, 원문 키 → route 대응표를 JSON으로 출력합니다.
// 백엔드 이미지 안에서 실행합니다: node /eval/seed.mjs
import { database, query, transaction } from '/app/db/db.mjs'
import { hashPassword } from '/app/team/team-auth.mjs'
import { seoulToday, shiftDay } from '/app/lib/validation.mjs'
import { fillers, meetings, teamNames, works } from './corpus.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_rag_eval') throw new Error('Use only the ttech_rag_eval database.')
const password = process.env.EVAL_PASSWORD
if (!password) throw new Error('EVAL_PASSWORD is required.')
const db = await database()
const today = seoulToday()
const monday = day => shiftDay(day, 1 - (new Date(day).getUTCDay() || 7))

try {
  const routes = await transaction(db, async tx => {
    const [{ total }] = await query(tx, 'SELECT COUNT(*) AS total FROM team_users')
    if (total) throw new Error('Evaluation database is not empty.')
    const teams = Object.fromEntries((await query(tx, 'SELECT id,name FROM teams')).map(team => [team.name, team.id]))
    const passwordHash = await hashPassword(password)
    const account = async (email, name, title, team, admin = 0) => (await query(tx,
      `INSERT INTO team_users(email,name,title,role,team_id,managed_team_id,is_admin,password_hash)
       OUTPUT inserted.id VALUES (@email,@name,@title,@role,@team,@managed,@admin,@passwordHash)`,
      { email, name, title, role: title === '팀장' ? 'LEAD' : 'MEMBER', team, managed: title === '팀장' ? team : null, admin, passwordHash }))[0].id
    await account('admin@eval.test', '평가 대표', '대표', null, 1)
    const people = {}
    for (const [key, name] of Object.entries(teamNames)) {
      const team = teams[name]
      if (!team) throw new Error('Missing team ' + name)
      people[key] = []
      for (const [i, person] of ['강도윤', '서하린', '문태오', '윤채아'].entries()) {
        const email = key === 'D1' && i === 1 ? 'd1member@eval.test' : `${key.toLowerCase()}.${i}@eval.test`
        people[key].push(await account(email, `${person}${key}`, i ? '프로' : '팀장', team))
      }
    }
    const routes = {}
    const workIds = {}
    for (const [key, team, title, company, category, notes, startOffset, dueOffset, who] of [...works, ...fillers]) {
      const start = shiftDay(today, startOffset)
      const due = shiftDay(today, dueOffset)
      const status = due < today ? 'DONE' : start <= today ? 'IN_PROGRESS' : 'WAITING'
      const [{ id }] = await query(tx, `INSERT INTO team_work(title,company,category,notes,start_date,due_date,status,assignee_id,created_by,team_id,completed_date,work_time,end_time,reminder_offsets)
        OUTPUT inserted.id VALUES (@title,@company,@category,@notes,@start,@due,@status,@owner,@lead,@team,@completed,'09:30','11:00',N'[]')`,
      { title, company: company || null, category, notes, start, due, status, owner: people[team][who], lead: people[team][0],
        team: teams[teamNames[team]], completed: status === 'DONE' ? due : null })
      workIds[key] = id
      routes[key] = `work/${id}?team=${teams[teamNames[team]]}`
    }
    for (const [key, team, kind, offset, agenda, decisions, followups, linked] of meetings) {
      const date = kind === 'weekly' ? monday(shiftDay(today, offset)) : shiftDay(today, offset)
      await query(tx, `INSERT INTO team_meetings(meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,team_id,approved_by,approved_at)
        VALUES (@date,@kind,@author,@agenda,@decisions,@followups,@linked,'APPROVED',@team,@lead,CONVERT(datetime2,@date))`,
      { date, kind, author: people[team][1], agenda, decisions, followups, linked: JSON.stringify(linked.map(item => workIds[item])),
        team: teams[teamNames[team]], lead: people[team][0] })
      routes[key] = `team-reports?kind=${kind}&date=${date}&team=${teams[teamNames[team]]}`
    }
    return routes
  })
  console.log(JSON.stringify(routes))
} finally {
  await db.close()
}
