// 평가 정답 계산(읽기 전용 SQL). run.mjs(v1)와 grade-v2.mjs가 같은 정답을 쓴다. 내용은 run.mjs에서 옮긴 그대로다.
import { sql } from './sql.mjs'

const today = process.env.STRESS_TODAY ?? '2026-11-26'
const accounts = { ceo: 'ceo@example.test', lead1: 'team1.lead@example.test', member1: 'team1.member1@example.test' }
const viewerTeam = { ceo: null, lead1: '기술영업 1팀', member1: '기술영업 1팀' }

const day = offset => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10) }
const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
const ranges = {
  today: [today, today], yesterday: [day(-1), day(-1)], tomorrow: [day(1), day(1)],
  thisWeek: [day(-weekday), day(6 - weekday)], lastWeek: [day(-weekday - 7), day(-weekday - 1)], nextWeek: [day(7 - weekday), day(13 - weekday)],
  thisMonth: [today.slice(0, 8) + '01', today.slice(0, 8) + '30'], lastMonth: ['2026-10-01', '2026-10-31'], nextMonth: ['2026-12-01', '2026-12-31'],
}
const range = value => Array.isArray(value) ? value : ranges[value] ?? null
const q = value => "N'" + String(value).replaceAll("'", "''") + "'"

// ---- SQL 정답 ----
function workWhere(spec, viewer) {
  const where = ['w.personal_owner_id IS NULL']
  const team = spec.team ?? viewerTeam[viewer]
  if (team) where.push(`REPLACE(t.name,N' ',N'')=${q(team.replace(/\s/gu, ''))}`)
  if (spec.company) where.push(`w.company=${q(spec.company)}`)
  if (spec.excludeCompany) where.push(`ISNULL(w.company,N'')<>${q(spec.excludeCompany)}`)
  if (spec.assignee) where.push(`u.name LIKE ${q(spec.assignee + '%')}`)
  if (spec.topic) where.push(`w.title LIKE ${q('%' + spec.topic + '%')}`)
  const status = spec.status ?? 'open'
  if (status === 'open') where.push("w.status<>'DONE'")
  if (status === 'done') where.push("w.status='DONE'")
  if (status === 'progress') where.push("w.status='IN_PROGRESS'")
  if (status === 'waiting') where.push("w.status='WAITING'")
  if (status === 'overdue') where.push(`w.status<>'DONE' AND w.due_date<'${today}'`)
  return where
}
function workCounts(spec, viewer) {
  const r = range(spec.range)
  const fields = spec.field ? [spec.field] : r ? ['overlap', 'due'] : ['none']
  return [...new Set(fields.map(field => {
    const where = workWhere(spec, viewer)
    if (r && field === 'due') where.push(`w.due_date BETWEEN '${r[0]}' AND '${r[1]}'`)
    if (r && field === 'overlap') where.push(`w.start_date<='${r[1]}' AND w.due_date>='${r[0]}'`)
    if (r && field === 'start') where.push(`w.start_date BETWEEN '${r[0]}' AND '${r[1]}'`)
    return sql(`SELECT COUNT(*) AS n FROM team_work w JOIN teams t ON t.id=w.team_id JOIN team_users u ON u.id=w.assignee_id WHERE ${where.join(' AND ')}`)[0].n
  }))]
}
function memberCount(spec) {
  if (spec.all) return [sql('SELECT COUNT(*) AS n FROM team_users WHERE is_active=1')[0].n]
  return [sql(`SELECT COUNT(*) AS n FROM team_users u JOIN teams t ON t.id=u.team_id WHERE u.is_active=1 AND REPLACE(t.name,N' ',N'')=${q(spec.team.replace(/\s/gu, ''))}`)[0].n]
}
function meetingCount(spec, viewer) {
  const where = ['1=1']
  const team = spec.team ?? viewerTeam[viewer]
  if (team) where.push(`REPLACE(t.name,N' ',N'')=${q(team.replace(/\s/gu, ''))}`)
  if (spec.kind) where.push(`m.kind='${spec.kind}'`)
  if (spec.approval) where.push(`m.approval_status='${spec.approval}'`)
  const r = range(spec.range)
  if (r) where.push(`m.meeting_date BETWEEN '${r[0]}' AND '${r[1]}'`)
  return [sql(`SELECT COUNT(*) AS n FROM team_meetings m JOIN teams t ON t.id=m.team_id WHERE ${where.join(' AND ')}`)[0].n]
}
const truthCache = new Map()
function truth(spec, viewer) {
  const key = JSON.stringify([spec, viewer])
  if (!truthCache.has(key)) truthCache.set(key, spec.anyOf ? [...new Set(spec.anyOf.flatMap(part => truth(part, viewer)))] : spec.work ? workCounts(spec.work, viewer) : spec.members ? memberCount(spec.members)
    : spec.meetings ? meetingCount(spec.meetings, viewer) : spec.value != null ? [spec.value] : [])
  return truthCache.get(key)
}


export { today, accounts, viewerTeam, day, weekday, range, ranges, truth, q, workWhere }
