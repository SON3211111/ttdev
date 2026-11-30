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

// ---- v2 구조 검증용 정답(추가). 위의 v1 정답 계산은 바꾸지 않는다. ----
// 추가 평가 계정(개인 업무 소유자 포함). 기존 v1 문항은 이 계정을 쓰지 않는다.
Object.assign(accounts, { lead5: 'team5.lead@example.test', member5: 'team5.member1@example.test' })
Object.assign(viewerTeam, { lead5: '솔루션개발 2팀', member5: '솔루션개발 2팀' })
const stateOf = { DONE: 'done', IN_PROGRESS: 'progress', WAITING: 'waiting' }
const infoCache = new Map()
// 인증 계정의 실제 권한 정보(조직 DB 기준)
export function viewerInfo(viewer) {
  if (!infoCache.has(viewer)) {
    const [row] = sql(`SELECT id, team_id AS teamId, CAST(is_admin AS int) AS isAdmin FROM team_users WHERE email=${q(accounts[viewer])}`)
    if (!row) throw new Error('unknown viewer ' + viewer)
    infoCache.set(viewer, row)
  }
  return infoCache.get(viewer)
}
// 사용자가 열람할 수 있는 모든 업무(개인 업무는 소유자 본인, 팀 업무는 관리자 또는 같은 팀). 제품 SQL과 독립적으로 조직 규칙에서 계산한다.
export function visibleWork(viewer) {
  const v = viewerInfo(viewer)
  const rows = sql(`SELECT w.id, w.personal_owner_id AS owner, w.team_id AS team FROM team_work w
    WHERE w.personal_owner_id=${v.id} OR (w.personal_owner_id IS NULL AND (${v.isAdmin ? '1=1' : `w.team_id=${v.teamId ?? -1}`}))`)
  return new Map(rows.map(r => [String(r.id), { owner: r.owner, team: r.team }]))
}
// 기대 업무 행(ID·상태). spec: workWhere 조건 + companies(복수 업체), range/field(due|overlap|start|completed), personal: exclude(기본)|own|only
export function expectedWork(spec, viewer) {
  const r = range(spec.range)
  const field = spec.field ?? (r ? 'overlap' : null)
  const period = !r ? [] : field === 'due' ? [`w.due_date BETWEEN '${r[0]}' AND '${r[1]}'`] : field === 'start' ? [`w.start_date BETWEEN '${r[0]}' AND '${r[1]}'`]
    : field === 'completed' ? [`w.completed_date BETWEEN '${r[0]}' AND '${r[1]}'`] : [`w.start_date<='${r[1]}' AND w.due_date>='${r[0]}'`]
  const companies = spec.companies?.length ? [`w.company IN (${spec.companies.map(q).join(',')})`] : []
  const team = spec.personal === 'only' ? [] : [...workWhere(spec, viewer), ...companies, ...period]
  const select = where => sql(`SELECT w.id, w.status FROM team_work w LEFT JOIN teams t ON t.id=w.team_id JOIN team_users u ON u.id=w.assignee_id WHERE ${where.join(' AND ')}`)
  const rows = team.length ? select(team) : []
  if (spec.personal === 'own' || spec.personal === 'only') {
    const own = workWhere({ ...spec, team: undefined }, viewer).filter(c => c !== 'w.personal_owner_id IS NULL' && !c.startsWith('REPLACE(t.name'))
    rows.push(...select([`w.personal_owner_id=${viewerInfo(viewer).id}`, ...own, ...companies, ...period]))
  }
  return rows.map(row => ({ id: String(row.id), status: stateOf[row.status] ?? row.status }))
}
