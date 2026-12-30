import { query } from '../db/db.mjs'
import { canViewAll } from './team-auth.mjs'

const key = value => value.normalize('NFKC').toLowerCase().replace(/\s/gu, '')
const baseName = name => name.replace(/\s+\([^)]*\)$/u, '')
const department = /^(?<stem>.+?)(?<number>\d*)(?<suffix>팀|부서|연구소|본부|센터|지사|실)$/u

function abbreviation(short, full) {
  let index = 0
  for (const char of full) if (char === short[index]) index++
  return index === short.length
}

function oneEdit(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false
  if (left.length > right.length) return oneEdit(right, left)
  const index = [...left].findIndex((char, i) => char !== right[i])
  if (index < 0) return true
  return left.slice(index + Number(left.length === right.length)) === right.slice(index + 1)
}

export function matchEntity(input, entities, kind, approximate = true) {
  const target = key(input)
  const exact = entities.filter(entity => key(entity.name) === target)
  if (kind === 'person' && !input.includes('(')) {
    const people = entities.filter(entity => key(baseName(entity.name)) === target)
    if (people.length) return people
  }
  if (exact.length) return exact
  if (kind === 'team') {
    const qualified = entities.filter(entity => key(entity.name).match(/\(([^()]+)\)$/u)?.[1] === target)
    if (qualified.length) return qualified
  }
  if (!approximate) return []

  if (kind === 'team') {
    // 접미어만 말한 경우("연구소", "지사"): 그 접미어로 끝나는 등록 팀(괄호 한정어 제외)을 후보로 한다. 여럿이면 호출부가 되묻는다.
    if (/^(?:연구소|본부|센터|지사|실)$/u.test(target)) return entities.filter(entity => key(baseName(entity.name)).endsWith(target))
    const requested = target.match(department)?.groups
    if (!requested) return []
    const possible = entities.flatMap(entity => {
      // 괄호 한정어(‘기술영업팀(서울지사)’)는 떼고 부서 모양을 본다(2026-12-09: ‘영업팀’ 후보에서 빠지던 문제)
      const candidate = key(entity.name.replace(/\s*\([^()]*\)$/u, '')).match(department)?.groups
      return candidate && (requested.suffix === '부서' || candidate.suffix === requested.suffix)
        && (!requested.number || candidate.number === requested.number)
        ? [{ entity, stem: candidate.stem }] : []
    })
    const prefix = possible.filter(item => requested.stem.length >= 2 && item.stem.startsWith(requested.stem))
    if (prefix.length) return prefix.map(item => item.entity)
    const corrected = possible.filter(item => requested.stem.length >= 3 && oneEdit(requested.stem, item.stem))
    if (corrected.length) return corrected.map(item => item.entity)
    return possible.filter(item => requested.stem.length >= 2 && abbreviation(requested.stem, item.stem)).map(item => item.entity)
  }

  if (target.length < (kind === 'person' ? 3 : 4)) return []
  return entities.filter(entity => {
    const name = key(kind === 'person' ? baseName(entity.name) : entity.name)
    return (kind === 'company' && name.startsWith(target)) || oneEdit(target, name)
  })
}

const scopeOf = user => ({ owner: user.id, team: user.teamId, allTeams: canViewAll(user) ? 1 : 0 })
const visibleWork = '(w.deleted_at IS NULL AND (w.personal_owner_id=@owner OR (w.personal_owner_id IS NULL AND ((@allTeams=1 AND w.team_id IS NOT NULL) OR w.team_id=@team))))'

export async function resolveTeam(db, user, input, { directory = false, can = canViewAll } = {}) {
  const teams = await query(db, 'SELECT name,id FROM teams ORDER BY id')
  const candidates = teams.filter(team => Number.isInteger(team.id) && typeof team.name === 'string')
  const visible = team => directory || can(user) || team.id === user.teamId
  const exact = matchEntity(input, candidates, 'team', false)
  if (exact.length === 1) return visible(exact[0]) ? { team: exact[0] } : { denied: true }
  if (exact.length > 1) return { issue: 'ambiguous', candidates: exact.filter(visible).map(team => team.name) }
  const matches = matchEntity(input, candidates.filter(visible), 'team')
  if (matches.length === 1) return { team: matches[0] }
  const requested = key(input).match(department)?.groups
  if (matches.length > 1 && requested && !requested.number && matches.every(team => key(team.name).match(department)?.groups.stem === requested.stem)) {
    return { teamIds: matches.map(team => team.id) }
  }
  // 후보(2026-12-09): 여럿이면 이름을 함께 돌려준다(되묻기에서 고르게 한다)
  return matches.length ? { issue: 'ambiguous', candidates: matches.map(team => team.name) } : { issue: 'missing' }
}

export async function resolveWorkSubject(db, user, { name, keyword, teamIds }, { companyOnly = false } = {}) {
  if (!name && !keyword) return {}
  if (!companyOnly) {
    const people = await query(db, `SELECT u.id,u.name FROM team_users u
      WHERE ((u.is_active=1 AND (@allTeams=1 OR u.id=@owner OR u.team_id=@team OR u.managed_team_id=@team))
        OR EXISTS (SELECT 1 FROM team_work w WHERE w.assignee_id=u.id AND ${visibleWork}))
      AND (@selectedTeams IS NULL OR EXISTS (
        SELECT 1 FROM OPENJSON(@selectedTeams) WITH (id int '$') s
        WHERE s.id IN (u.team_id,u.managed_team_id) OR EXISTS (
          SELECT 1 FROM team_work w WHERE w.assignee_id=u.id AND w.team_id=s.id
            AND w.personal_owner_id IS NULL AND ${visibleWork})))`,
    { ...scopeOf(user), selectedTeams: teamIds ? JSON.stringify(teamIds) : null })
    const matches = matchEntity(name ?? keyword, people.filter(person => Number.isInteger(person.id) && typeof person.name === 'string'), 'person', Boolean(name))
    if (matches.length === 1) return { person: matches[0] }
    if (matches.length > 1 || name) return { issue: matches.length ? 'ambiguous-person' : 'missing-person' }
  }
  if (!keyword) return {}
  const companies = await query(db, `SELECT DISTINCT w.company AS name FROM team_work w
    WHERE ${visibleWork} AND NULLIF(LTRIM(RTRIM(w.company)),N'') IS NOT NULL`, scopeOf(user))
  const distinct = [...new Map(companies.filter(company => typeof company.name === 'string').map(company => [key(company.name), company])).values()]
  const matches = matchEntity(keyword, distinct, 'company')
  if (matches.length === 1) return { company: matches[0].name }
  if (matches.length > 1 || companyOnly) return { issue: matches.length ? 'ambiguous-company' : 'missing-company' }
  return {}
}
