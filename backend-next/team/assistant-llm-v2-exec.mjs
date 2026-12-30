// 스키마 v2 실행(2026-12-04): 어댑터(assistant-llm-v2.mjs)가 만든 호출을 기존 조회 코드로 실행한다. 질문 원문은 받지 않는다.
// 권한은 기존 함수가 확인한다. 조직 정보는 인증된 직원 누구나 보는 사내 디렉터리다(docs/PERMISSIONS.md).
import { readOrg } from './assistant-insights.mjs'
import { unassignedActiveCount, visibleTeamCounts } from './team-org.mjs'
import { query } from '../db/db.mjs'
import { reportData } from './team-reports.mjs'
import { resolveTeam } from './assistant-entities.mjs'
import { canManageTeam, canViewMeetings, canViewReports, isInitialAdmin, uniqueTitles } from './team-auth.mjs'

const teamKeyOf = name => String(name).replace(/\s+/gu, '')

// 조직: { op: 'members'|'headcount'|'teams', team, company } → { kind:'org', answer, criteria, sources, facts }
// facts는 답 검증용 숫자(인원·부서 수). 팀 목록 결과의 업무 건수(todayCount·overdueCount)는 조직 답에 쓰지 않는다(조사서 org 권한 절).
export async function runOrg(db, user, call) {
  if (call.op === 'members') {
    const result = await readOrg(db, user, call.company ? { type: 'companyMembers' } : { type: 'members', team: call.team })
    return { kind: 'org', sources: [], unavailable: false, ...result }
  }
  if (call.op === 'whois') {
    // 사내 디렉터리: 활성 직원 이름(팀 접미사 무시)으로 소속·직책. 같은 이름이 여럿이면 모두 보여 준다(추측하지 않는다).
    const rows = await query(db, `SELECT u.name,COALESCE(t.name,N'소속 팀 없음') AS team,COALESCE((SELECT j.name FROM job_titles j WHERE j.code=u.title),u.title) AS title FROM team_users u LEFT JOIN teams t ON t.id=u.team_id
      WHERE u.is_active=1 AND (u.name=@p OR u.name LIKE @p+N' (%') ORDER BY t.sort_order,u.id`, { p: call.person })
    const line = row => `· ${shortName(row.name)} — ${row.team}${row.title ? ` (${row.title})` : ''}`
    if (!rows.length) return { kind: 'org', sources: [], unavailable: false, answer: `‘${call.person}’ 이름의 활성 직원을 찾지 못했습니다.` }
    return { kind: 'org', sources: [], unavailable: false, criteria: ['조직관리 기준, 활성 직원'], facts: { people: rows.length },
      answer: rows.length === 1 ? `${shortName(rows[0].name)}님은 ${rows[0].team}${rows[0].title ? ` ${rows[0].title}` : ''}입니다.` : [`‘${call.person}’ 이름의 직원이 ${rows.length}명입니다.`, ...rows.map(line)].join('\n') }
  }
  if (call.op === 'teams') {
    const all = await visibleTeamCounts(db, user, null, { directory: true })
    const rows = call.keyword ? all.filter(row => teamKeyOf(row.name).includes(teamKeyOf(call.keyword))) : all
    if (call.keyword && !rows.length) return { kind: 'org', sources: [], unavailable: false, answer: `이름에 ‘${call.keyword}’ 포함된 부서가 없습니다.` }
    const teams = rows.map(row => ({ name: row.name, members: row.memberCount }))
    return { kind: 'org', sources: [], unavailable: false, criteria: ['조직관리 기준, 활성 구성원'], facts: { teams: teams.length },
      answer: teams.length ? [call.keyword ? `이름에 ‘${call.keyword}’ 포함된 부서는 ${teams.length}개입니다.` : `부서는 ${teams.length}개입니다.`, ...teams.map(t => `· ${t.name} (${t.members}명)`)].join('\n') : '등록된 부서가 없습니다.' }
  }
  if (call.op === 'headcount') {
    if (call.company) {
      const rows = await visibleTeamCounts(db, user, null, { directory: true })
      const unassigned = await unassignedActiveCount(db)
      const total = rows.reduce((sum, row) => sum + row.memberCount, 0) + unassigned
      return { kind: 'org', sources: [], unavailable: false, criteria: ['회사 전체 활성 계정 기준(부서 미소속 포함)'], facts: { headcount: total },
        answer: `회사 전체 활성 인원은 ${total}명입니다${unassigned ? `(부서 미소속 ${unassigned}명 포함)` : ''}.` }
    }
    const rows = await visibleTeamCounts(db, user, call.team === '우리팀' ? '우리팀' : teamKeyOf(call.team), { directory: true })
    if (rows.length !== 1) return { kind: 'org', sources: [], unavailable: false, answer: `‘${call.team}’ 부서를 찾지 못했습니다. 부서 이름을 확인해 주세요.` }
    return { kind: 'org', sources: [], unavailable: false, criteria: ['활성 소속 구성원 기준'], facts: { headcount: rows[0].memberCount },
      answer: `${rows[0].name} 인원은 ${rows[0].memberCount}명입니다.` }
  }
  throw new TypeError(`알 수 없는 조직 조회: ${call.op}`)
}

// 업무 집계: workGroupCall → 기존 통계(권한·열람 조건 포함). 결과에 표(display.table)와 기준(criteria)이 붙는다.
export async function runWorkGroup(db, user, call, today) {
  const { assistantStats } = await import('./team-assistant.mjs')
  return assistantStats(db, user, call.params, today)
}

// 업무보고: reportCall → 제출 현황(전 직원) 또는 내용(기존 화면 권한, team-reports.mjs reportData).
const plusDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const nameKey = name => String(name).replace(/\s+\([^)]*\)$/u, '').replace(/\s+/gu, '')
const shortName = name => String(name).replace(/\s+\([^)]*\)$/u, '')
const reply = (answer, extra = {}) => ({ kind: 'reports', sources: [], unavailable: false, answer, ...extra })

async function reportTeams(db, user, team, directory) {
  if (team === null) return { ids: (await visibleTeamCounts(db, user, null, { directory: true })).map(row => row.id), label: '전체 부서' }
  if (team === '우리팀') return user.teamId ? { ids: [user.teamId], label: '우리 팀' } : { message: '소속 부서가 없어 우리 팀 업무보고를 찾을 수 없습니다.' }
  const resolved = await resolveTeam(db, user, team, { directory, can: canViewReports })
  if (resolved.team) return { ids: [resolved.team.id], label: resolved.team.name }
  if (resolved.teamIds) return { ids: resolved.teamIds, label: team }
  if (resolved.denied) return { message: `${team}의 업무보고 내용은 그 팀 팀장과 조회 권한이 있는 사람만 볼 수 있습니다. 제출 현황은 알려 드릴 수 있어요.` }
  return { message: `‘${team}’ 부서를 ${resolved.issue === 'ambiguous' ? '하나로 정할 수 없습니다' : '찾지 못했습니다'}. 부서 이름을 확인해 주세요.`, teamChoices: resolved.candidates }
}

export async function runReport(db, user, call, today) {
  const end = plusDays(call.week, 6)
  const weekText = `${call.week} ~ ${end} 주`
  if (call.op === 'status') {
    const teams = await reportTeams(db, user, call.team, true)
    if (teams.message) return reply(teams.message, teams.teamChoices?.length > 1 ? { teamChoices: teams.teamChoices } : {})
    // 제출 여부만 읽는다(본문·스냅샷은 가져오지 않음). 모집단: 그 팀의 현재 활성 구성원.
    const rows = await query(db, `SELECT t.name AS teamName,u.name,
        CASE WHEN EXISTS (SELECT 1 FROM team_reports r WHERE r.user_id=u.id AND r.team_id=u.team_id AND r.kind='personal'
          AND r.week_start=@week AND r.submitted_at IS NOT NULL) THEN 1 ELSE 0 END AS submitted,
        (SELECT CONVERT(char(16),DATEADD(hour,9,r.submitted_at),120) FROM team_reports r WHERE r.user_id=u.id AND r.team_id=u.team_id AND r.kind='personal' AND r.week_start=@week) AS submittedAt
      FROM team_users u JOIN teams t ON t.id=u.team_id
      WHERE u.is_active=1 AND u.team_id IN (SELECT id FROM OPENJSON(@teams) WITH (id int '$'))
      ORDER BY t.sort_order,t.id,u.name`, { week: call.week, teams: JSON.stringify(teams.ids) })
    if (call.person) {
      const found = rows.filter(row => nameKey(row.name).includes(nameKey(call.person)))
      if (found.length !== 1) return reply(found.length ? `‘${call.person}’에 해당하는 사람이 여럿입니다. 이름을 정확히 알려 주세요.` : `${teams.label}에서 ‘${call.person}’을 찾지 못했습니다.`)
      return reply(`${shortName(found[0].name)}님은 ${weekText} 업무보고를 ${found[0].submitted ? `제출했습니다(${found[0].submittedAt} 제출)` : '아직 제출하지 않았습니다'}.`, { criteria: ['개인 주간 업무보고 제출 여부(임시 저장은 미제출)'], facts: { submitted: found[0].submitted ? 1 : 0 } })
    }
    const done = rows.filter(row => row.submitted), missing = rows.filter(row => !row.submitted)
    const shown = call.target === 'missing' ? missing : done
    const many = teams.ids.length > 1
    const names = list => many ? Object.entries(Object.groupBy(list, row => row.teamName)).map(([team, members]) => `· ${team}: ${members.map(m => shortName(m.name)).join(', ')}`)
      : list.length ? [`· ${list.map(m => shortName(m.name)).join(', ')}`] : []
    const head = `${teams.label} ${weekText} 업무보고: 제출 ${done.length}명, 미제출 ${missing.length}명(활성 구성원 ${rows.length}명 기준).`
    const criteria = ['개인 주간 업무보고를 제출한 사람(임시 저장은 미제출)', '현재 소속 활성 구성원 기준']
    if (end < today) criteria.push('지난 주는 현재 소속 기준이라 그때와 다를 수 있음')
    return reply([head, ...(call.count ? [] : [call.target === 'missing' ? (missing.length ? '미제출:' : '미제출자가 없습니다.') : (done.length ? '제출:' : '아직 제출한 사람이 없습니다.'), ...names(shown)])].join('\n'),
      { criteria, facts: { submitted: done.length, missing: missing.length, members: rows.length } })
  }
  if (call.op === 'content') {
    const teams = await reportTeams(db, user, call.team, false)
    if (teams.message) return reply(teams.message, teams.teamChoices?.length > 1 ? { teamChoices: teams.teamChoices } : {})
    if (teams.ids.length !== 1) return reply('업무보고 내용은 한 부서씩 볼 수 있습니다. 부서를 하나 정해 주세요.')
    const teamId = teams.ids[0]
    const data = await reportData(db, call.week, user, teamId)
    const route = kind => `team-reports?kind=${kind}&date=${call.week}&team=${teamId}`
    // 회사 주간보고 양식(2026-12-10): 금주·차주 두 칸(이슈·지원 요청 칸은 뺐다)
    const body = report => [`· 금주: ${report.accomplishments || '(없음)'}`, `· 차주: ${report.nextPlan || '(없음)'}`]
    const source = (kind, title) => [{ route: route(kind), title, context: teams.label, date: call.week }]
    // 자기 이름을 말한 경우도 본인 보고다(‘내/제가’ 고정과 같은 뜻)
    if (call.person === 'self' || (call.person && user.name && nameKey(user.name) === nameKey(call.person))) {
      if (!data.personal) return reply(`${weekText}에 작성한 개인 업무보고가 없습니다.`)
      return reply([`내 ${weekText} 업무보고(${data.personal.submittedAt ? '제출' : '임시 저장'}):`, ...body(data.personal)].join('\n'), { sources: source('personal', `${call.week} 개인 업무보고`) })
    }
    if (call.person) {
      if (!canManageTeam(user, teamId) && !canViewReports(user)) return reply('팀원의 개인 업무보고 내용은 그 팀 팀장과 조회 권한이 있는 사람만 볼 수 있습니다. 제출 여부는 알려 드릴 수 있어요.')
      const found = data.submissions.filter(row => nameKey(row.name).includes(nameKey(call.person)))
      if (found.length !== 1) return reply(found.length ? `‘${call.person}’에 해당하는 사람이 여럿입니다. 이름을 정확히 알려 주세요.` : `${shortName(call.person)}님의 ${weekText} 제출된 업무보고가 없습니다.`)
      return reply([`${shortName(found[0].name)}님 ${weekText} 업무보고:`, ...body(found[0])].join('\n'), { sources: source('personal', `${call.week} 개인 업무보고`) })
    }
    if (!data.team) return reply(`${teams.label} ${weekText} 게시된 팀 업무보고가 없습니다.${data.submissions.length ? ` 팀원 제출본은 ${data.submissions.length}건 있습니다.` : ''}`)
    return reply([`${teams.label} ${weekText} 팀 업무보고${data.team.submittedAt ? '' : '(초안)'}:`, ...body(data.team)].join('\n'), { sources: source('team', `${call.week} 팀 업무보고`) })
  }
  throw new TypeError(`알 수 없는 업무보고 조회: ${call.op}`)
}

// ── 회의록 내용·검색어(meetingToolCall → { content }) ──
// 열람 범위는 회의록 도구·화면과 같다: 소속 팀(관리자는 전 부서). 화면은 팀을 볼 수 있으면 결재 상태와 관계없이 회의록을 보여 준다.
// 검색어는 안건·결정·후속 조치 본문에서 찾는다. 찾지 못하면 다른 데이터로 대신 답하지 않고 없다고 말한다.
const meetingKindLabel = { daily: '일일회의', weekly: '주간회의' }
const approvalText = { APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' }
const oneLine = (value, size = 160) => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, size)
// 작성자·결재자(R1: ‘누가 올렸어·결재한 분’은 내용 보기로 답한다). 화면 회의록에도 나오는 정보다.
const meetingSelect = `m.team_id AS teamId,t.name AS teamName,m.kind,CONVERT(char(10),m.meeting_date,23) AS day,m.approval_status AS approvalStatus,
  m.agenda,m.decisions,m.followups,(SELECT a.name FROM team_users a WHERE a.id=m.author_id) AS author,(SELECT b.name FROM team_users b WHERE b.id=m.approved_by) AS approver`
const meetingSource = row => ({ route: `team-reports?kind=${row.kind}&date=${row.day}&team=${row.teamId}`, title: `${row.day} ${meetingKindLabel[row.kind]}`,
  context: row.teamName, date: row.day, excerpt: oneLine([row.agenda && `안건: ${row.agenda}`, row.decisions && `결정: ${row.decisions}`, row.followups && `후속 조치: ${row.followups}`].filter(Boolean).join(' / '), 200),
  approvalStatus: row.approvalStatus })
function periodText(period) {
  if (!period) return null
  const { start, end } = period
  if (!start) return `${end}까지`
  if (!end) return `${start}부터`
  return start === end ? start : `${start} ~ ${end}`
}

function applyMeetingPeriod(where, params, period) {
  if (period.start) { where.push('m.meeting_date>=@from'); params.from = period.start }
  if (period.end) { where.push('m.meeting_date<=@to'); params.to = period.end }
}

// 목록·건수는 전부 보낸다(화면이 10건씩 펼친다). 안전 상한만 둔다.
const meetingListLimit = 500
async function meetingRows(db, where, params, order, limit) {
  const from = `FROM team_meetings m JOIN teams t ON t.id=m.team_id WHERE ${where.join(' AND ')}`
  const [{ total }] = await query(db, `SELECT COUNT(*) AS total ${from}`, params)
  const rows = await query(db, `SELECT TOP (${limit}) ${meetingSelect} ${from} ORDER BY m.meeting_date ${order === 'asc' ? 'ASC' : 'DESC'},t.sort_order,m.kind`, params)
  return { total, rows }
}

export async function runMeetingContent(db, user, c, today) {
  const reply = (answer, extra = {}) => ({ kind: 'meeting', sources: [], unavailable: false, answer, ...extra })
  const all = canViewMeetings(user)
  const where = ['(@allTeams=1 OR m.team_id=@viewerTeam)'], params = { allTeams: all ? 1 : 0, viewerTeam: user.teamId ?? null }
  let label = '전체 부서'
  if (c.scope === 'company') {
    if (!all) return reply('전체 부서 회의록은 관리자만 볼 수 있습니다. 우리 팀 회의록은 찾아 드릴 수 있어요.')
  } else if (c.team === '우리팀') {
    if (!user.teamId) return reply('소속 부서가 없어 우리 팀 회의록을 찾을 수 없습니다.')
    where.push('m.team_id=@selected'); params.selected = user.teamId; label = '우리 팀'
  } else {
    const resolved = await resolveTeam(db, user, c.team, { can: canViewMeetings })
    if (resolved.denied) return reply(`${c.team} 회의록은 그 팀 구성원과 조회 권한이 있는 사람만 볼 수 있습니다.`)
    if (!resolved.team) return reply(`‘${c.team}’ 부서를 ${resolved.issue === 'ambiguous' || resolved.teamIds ? '하나로 정할 수 없습니다' : '찾지 못했습니다'}. 부서 이름을 확인해 주세요.`, resolved.candidates?.length > 1 ? { teamChoices: resolved.candidates } : {})
    where.push('m.team_id=@selected'); params.selected = resolved.team.id; label = resolved.team.name
  }
  if (c.meetingKind) { where.push('m.kind=@kind'); params.kind = c.meetingKind }
  if (c.approval) { where.push('m.approval_status=@approval'); params.approval = c.approval }
  if (c.period) applyMeetingPeriod(where, params, c.period)
  const withoutKeyword = { where: [...where, ...(c.period ? [] : ['m.meeting_date<=@today'])], params: { ...params, ...(c.period ? {} : { today }) } }
  if (!c.period && !c.keyword) { where.push('m.meeting_date<=@today'); params.today = today }
  if (c.keyword) { where.push('(CHARINDEX(@keyword,m.agenda)>0 OR CHARINDEX(@keyword,m.decisions)>0 OR CHARINDEX(@keyword,m.followups)>0)'); params.keyword = c.keyword }
  const { total, rows } = await meetingRows(db, where, params, c.order, c.output === 'detail' ? 3 : meetingListLimit)
  const kindText = meetingKindLabel[c.meetingKind] ?? '회의록'
  const criteria = [label, periodText(c.period) ?? (c.keyword ? null : '오늘까지 최근'), c.keyword && `안건·결정·후속 조치에 ‘${c.keyword}’ 포함`, c.approval && approvalText[c.approval], kindText].filter(Boolean)
  const extra = { criteria, facts: { total }, sources: rows.map(meetingSource) }
  const subject = `${kindText}${kindText.endsWith('록') ? '이' : '가'}`
  if (!total && c.keyword && (c.period || c.approval || c.meetingKind)) {
    // 검색어 하나 때문에 0건이면 단정하지 않는다: 검색어만 뺀 같은 조건의 회의록을 밝혀 보여 준다(검색어는 모델이 고른 말이라 틀릴 수 있다).
    // 기간·결재 상태·종류 같은 다른 조건이 있을 때만(없으면 최근 회의록 전체라 도움이 안 된다). (2026-12-09)
    const loose = await meetingRows(db, withoutKeyword.where, withoutKeyword.params, c.order, meetingListLimit)
    if (loose.total) {
      const looseCriteria = [label, periodText(c.period) ?? '오늘까지 최근', c.approval && approvalText[c.approval], kindText].filter(Boolean)
      return reply([`‘${c.keyword}’ 언급이 있는 ${subject} 없습니다.`,
        `검색어를 빼면 같은 조건(${looseCriteria.join(' · ')})의 ${kindText} ${loose.total}건이 있습니다.`,
        ...loose.rows.slice(0, 10).map(row => `· ${row.day} ${meetingKindLabel[row.kind]} (${row.teamName}, ${approvalText[row.approvalStatus] ?? row.approvalStatus})`),
        ...(loose.rows.length > 10 ? [`나머지 ${loose.rows.length - 10}건은 아래 목록에서 볼 수 있습니다.`] : [])].join('\n'),
      { ...extra, criteria: looseCriteria, facts: { total: 0, withoutKeyword: loose.total }, sources: loose.rows.map(meetingSource), keywordRelaxed: c.keyword })
    }
  }
  if (!total) return reply(c.keyword ? `‘${c.keyword}’ 언급이 있는 ${subject} 없습니다.` : `조건에 맞는 ${subject} 없습니다.`, extra)
  if (c.output === 'count') return reply(`${kindText} ${total}건입니다.`, extra)
  if (c.output === 'detail') {
    const lines = rows.flatMap(row => [`· ${row.day} ${meetingKindLabel[row.kind]} (${row.teamName}, ${approvalText[row.approvalStatus] ?? row.approvalStatus})`,
      `  작성: ${row.author ? shortName(row.author) : '알 수 없음'}${row.approver ? ` · 결재: ${shortName(row.approver)}` : ''}`,
      ...(row.agenda ? [`  안건: ${oneLine(row.agenda)}`] : []), ...(row.decisions ? [`  결정: ${oneLine(row.decisions)}`] : []), ...(row.followups ? [`  후속 조치: ${oneLine(row.followups)}`] : [])])
    const head = total > rows.length ? `${kindText} ${total}건 중 ${c.order === 'asc' ? '이른' : '최근'} ${rows.length}건의 내용입니다.` : `${kindText} ${total}건의 내용입니다.`
    return reply([head, ...lines].join('\n'), extra)
  }
  const head = total > rows.length ? `${kindText} ${total}건 중 ${rows.length}건입니다.` : `${kindText} ${total}건입니다.`
  // 답 본문은 앞 10건만 적고, 전체는 아래 목록(10건씩 더 보기)에서 본다.
  const lines = rows.slice(0, 10).map(row => `· ${row.day} ${meetingKindLabel[row.kind]} (${row.teamName}, ${approvalText[row.approvalStatus] ?? row.approvalStatus})`)
  return reply([head, ...lines, ...(rows.length > 10 ? [`나머지 ${rows.length - 10}건은 아래 목록에서 볼 수 있습니다.`] : [])].join('\n'), extra)
}

// ── 내가 결재할 회의록(meetingToolCall → { mine }) ──
// 결재 자격은 team-meetings.mjs 승인과 같다: 대표·본부장 직함이거나 처음 관리자인 관리자는 전 부서, 팀장은 맡은 팀. 그 외는 결재할 회의록이 없다.
export async function runMyApprovals(db, user, c) {
  const reply = (answer, extra = {}) => ({ kind: 'approval', sources: [], unavailable: false, answer, ...extra })
  const everyTeam = !!user.isAdmin && (isInitialAdmin(user) || uniqueTitles.includes(user.title))
  if (!everyTeam && !user.managedTeamId) return reply('회의록 결재는 팀장과 대표·본부장(관리자)이 합니다. 지금 결재할 회의록이 없습니다.', { facts: { total: 0 }, criteria: ['결재 권한 없음'] })
  const where = ["m.approval_status='PENDING'"], params = {}
  if (!everyTeam) { where.push('m.team_id=@managed'); params.managed = user.managedTeamId }
  if (c.meetingKind) { where.push('m.kind=@kind'); params.kind = c.meetingKind }
  if (c.period) applyMeetingPeriod(where, params, c.period)
  const { total, rows } = await meetingRows(db, where, params, 'asc', meetingListLimit)
  const criteria = [everyTeam ? '결재할 수 있는 전 부서' : '내가 팀장인 팀', '결재 대기', periodText(c.period), meetingKindLabel[c.meetingKind]].filter(Boolean)
  const extra = { criteria, facts: { total }, sources: rows.map(meetingSource) }
  if (!total) return reply('결재할 회의록이 없습니다.', extra)
  if (c.output === 'count') return reply(`결재할 회의록이 ${total}건 있습니다.`, extra)
  return reply([`결재할 회의록이 ${total}건 있습니다(오래된 순).`, ...rows.slice(0, 10).map(row => `· ${row.day} ${meetingKindLabel[row.kind]} (${row.teamName})`),
    ...(rows.length > 10 ? [`나머지 ${rows.length - 10}건은 아래 목록에서 볼 수 있습니다.`] : [])].join('\n'), extra)
}

// ── 업무 목록·건수(workListCall)와 비교(workCompareCall) ──
// 실행·검증은 기존 업무 경로(team-assistant.mjs assistantWorkRun = executeWorkPlan + verifyOutcome). 검증이 어긋나면 답하지 않는다.
export async function runWorkList(db, user, plan, { question = '', today, exact = false } = {}) {
  const { assistantWorkRun } = await import('./team-assistant.mjs')
  return assistantWorkRun(db, user, plan, { question, today, exact })
}

export async function runWorkCompare(db, user, call, { question = '', today, exact = false } = {}) {
  const { assistantWorkRun } = await import('./team-assistant.mjs')
  const runs = []
  for (const plan of call.plans) runs.push(await assistantWorkRun(db, user, plan, { question, today, exact }))
  // 한쪽이라도 권한 거절·확인 질문이면 그 답을 그대로 돌려준다(다른 쪽만으로 비교하지 않는다).
  const stop = runs.find(run => run.denied || run.result.clarification || !run.result.workList)
  if (stop) return { stopped: true, result: stop.result }
  if (runs.some(run => run.verification?.status === 'mismatch')) return { mismatch: true }
  const sides = runs.map((run, i) => ({ label: call.labels[i], sources: run.result.sources ?? [] }))
  const counts = sides.map(side => `${side.label} ${side.sources.length}건`).join(', ')
  let verdict
  if (call.measure === 'count') {
    const max = Math.max(...sides.map(side => side.sources.length)), top = sides.filter(side => side.sources.length === max)
    const min = Math.min(...sides.map(side => side.sources.length))
    verdict = top.length === sides.length ? `건수가 같습니다.` : `${top.map(side => side.label).join('·')}${top.length > 1 ? '가' : ' 쪽이'} ${max - min}건 더 많습니다.`
  } else {
    const pick = side => side.sources.length ? side.sources.reduce((best, x) => (call.direction === 'desc' ? x.date > best.date : x.date < best.date) ? x : best) : null
    const picks = sides.map(side => ({ ...side, item: pick(side) })).filter(side => side.item)
    if (!picks.length) verdict = '두 쪽 모두 조건에 맞는 업무가 없어 마감을 비교할 수 없습니다.'
    else {
      const edge = picks.reduce((best, x) => (call.direction === 'desc' ? x.item.date > best.item.date : x.item.date < best.item.date) ? x : best).item.date
      const winners = picks.filter(side => side.item.date === edge)
      const word = call.direction === 'desc' ? '늦은' : '먼저 오는'
      verdict = [`마감이 ${word} 쪽은 ${winners.map(side => side.label).join('·')}입니다(${edge}).`,
        ...picks.map(side => `· ${side.label}: ${side.item.title} (마감 ${side.item.date})`),
        ...sides.filter(side => !side.sources.length).map(side => `· ${side.label}: 조건에 맞는 업무 없음`)].join('\n')
    }
  }
  return { kind: 'assignment', unavailable: false, answer: [`비교(${counts}):`, verdict].join('\n'),
    sources: sides.flatMap(side => side.sources), criteria: [...new Set(runs.flatMap(run => run.result.criteria ?? []))],
    verification: { status: runs.every(run => run.verification?.status === 'verified') ? 'verified' : 'counted', checks: runs.flatMap(run => run.verification?.checks ?? []) },
    facts: { counts: sides.map(side => side.sources.length) }, parts: runs.map((run, i) => ({ label: call.labels[i], plan: run.plan, total: sides[i].sources.length })) }
}
