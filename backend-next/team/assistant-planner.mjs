// P1·P2 업무 지원(읽기 전용): 출근·퇴근 브리핑, 자동 보고서, 업무 계획 추천, 업무량·불균형 분석, 지연 위험.
// 원칙: 수치는 모두 이 파일의 SQL 집계에서 나온다. 원문(보고서 이슈·회의 결정)은 인용만 하고 원인을 확정하지 않는다.
// 추천은 추천으로 표시하고 실제 업무·일정을 바꾸지 않는다. 소요 시간·가용 시간 데이터가 없으므로 시간 배분은 하지 않는다.
// 열람 범위: 기존 정책과 같다(본인 개인 업무 + 소속 팀, 회사 관리자는 전체 팀). 팀 지정은 resolveTeam으로 권한을 확인한다.
import { query } from '../db/db.mjs'
import { canViewAll } from './team-auth.mjs'
import { resolveTeam } from './assistant-entities.mjs'
import { shiftDay } from '../lib/validation.mjs'

const visible = `(w.personal_owner_id=@owner OR (w.personal_owner_id IS NULL AND ((@allTeams=1 AND w.team_id IS NOT NULL) OR w.team_id=@team)))`
const scopeParams = user => ({ owner: user.id, team: user.teamId ?? -1, allTeams: canViewAll(user) ? 1 : 0 })
const route = `CASE WHEN w.personal_owner_id IS NULL THEN CONCAT('work/',w.id,'?team=',w.team_id) ELSE CONCAT('personal-work/',w.id) END`
const rowFields = `w.id, w.title, ${route} AS route, CONVERT(char(10),w.start_date,23) AS startDate, CONVERT(char(10),w.due_date,23) AS dueDate,
  CONVERT(char(10),w.completed_date,23) AS completedDate, w.status, COALESCE(t.name, N'개인 업무') AS teamName, u.name AS assignee`
const joins = `LEFT JOIN teams t ON t.id=w.team_id LEFT JOIN team_users u ON u.id=w.assignee_id`
const days = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000)
const md = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`
const src = (r, context) => ({ route: r.route, title: r.title, context: context ?? r.teamName, date: r.dueDate, excerpt: `담당 ${r.assignee ?? '-'} · 기간 ${r.startDate} ~ ${r.dueDate} · ${statusKo[r.status] ?? r.status}` })
const statusKo = { DONE: '완료', IN_PROGRESS: '진행 중', WAITING: '대기' }
const uniq = rows => [...new Map(rows.map(r => [r.route, r])).values()]

export function weekRange(day) { const wd = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7; const s = shiftDay(day, -wd); return [s, shiftDay(s, 6)] }
export function monthRange(day) { const s = day.slice(0, 8) + '01'; const n = new Date(s + 'T00:00:00Z'); n.setUTCMonth(n.getUTCMonth() + 1); n.setUTCDate(0); return [s, n.toISOString().slice(0, 10)] }

// 대상 범위 → SQL 조건. target: { kind: 'self' | 'team' | 'company' | 'visible', teamName? }
async function targetScope(db, user, target) {
  if (target.kind === 'self') return { where: `(w.assignee_id=@me OR w.personal_owner_id=@me)`, params: { me: user.id }, label: `${user.name}님` }
  if (target.kind === 'team') {
    if (!target.teamName || target.teamName === '우리팀') {
      if (!user.teamId) return { issue: '소속 팀이 없는 계정입니다. 팀 이름을 알려주세요.' }
      const [t] = await query(db, 'SELECT name FROM teams WHERE id=@id', { id: user.teamId })
      return { where: `w.personal_owner_id IS NULL AND w.team_id=@scopeTeam`, params: { scopeTeam: user.teamId }, label: t?.name ?? '우리 팀', teamId: user.teamId }
    }
    const resolved = await resolveTeam(db, user, target.teamName)
    if (resolved.denied) return { issue: '열람 권한이 없는 팀입니다. 소속 팀과 본인 업무만 볼 수 있습니다.' }
    if (!resolved.team) return { issue: '열람 범위에서 그 팀을 확인하지 못했습니다. 팀 이름을 확인해 주세요.' }
    return { where: `w.personal_owner_id IS NULL AND w.team_id=@scopeTeam`, params: { scopeTeam: resolved.team.id }, label: resolved.team.name, teamId: resolved.team.id }
  }
  if (target.kind === 'company') {
    if (!canViewAll(user)) return { issue: '회사 전체 현황은 회사 관리자만 볼 수 있습니다. 소속 팀 기준으로 다시 물어봐 주세요.' }
    return { where: `w.personal_owner_id IS NULL`, params: {}, label: '회사 전체' }
  }
  return { where: '1=1', params: {}, label: canViewAll(user) ? '열람 가능한 전체' : '소속 팀·내 업무' }
}
const rows = (db, user, scope, where, extra = {}, order = 'w.due_date, w.id') =>
  query(db, `SELECT ${rowFields} FROM team_work w ${joins} WHERE ${visible} AND ${scope.where} AND ${where} ORDER BY ${order}`, { ...scopeParams(user), ...scope.params, ...extra })

// ── 1. 출근·퇴근 브리핑 ──
export async function briefing(db, user, { kind = 'morning', today }) {
  const target = canViewAll(user) && !user.teamId ? { kind: 'company' } : { kind: 'visible' }
  const scope = await targetScope(db, user, target)
  const tomorrow = shiftDay(today, 1)
  const [week0, week1] = weekRange(today)
  const open = await rows(db, user, scope, `w.status<>'DONE' AND (w.due_date<=@tomorrow OR w.start_date IN (@today,@tomorrow))`, { today, tomorrow })
  const overdue = open.filter(r => r.dueDate < today), dueToday = open.filter(r => r.dueDate === today)
  const startToday = open.filter(r => r.startDate === today && r.dueDate !== today), dueTomorrow = open.filter(r => r.dueDate === tomorrow)
  const [done] = await query(db, `SELECT SUM(CASE WHEN w.completed_date=@today THEN 1 ELSE 0 END) AS today, SUM(CASE WHEN w.completed_date BETWEEN @w0 AND @w1 THEN 1 ELSE 0 END) AS week
    FROM team_work w WHERE ${visible} AND ${scope.where} AND w.status='DONE'`, { ...scopeParams(user), ...scope.params, today, w0: week0, w1: week1 })
  const [pending] = await query(db, `SELECT COUNT(*) AS n FROM team_meetings m WHERE m.approval_status='PENDING' AND (@allTeams=1 OR m.team_id=@team)`, scopeParams(user))
  const list = (label, items, fmt) => items.length ? [`· ${label} ${items.length}건`, ...items.slice(0, 3).map(r => `   - ${r.title} (${fmt(r)})`), ...(items.length > 3 ? [`   - 외 ${items.length - 3}건`] : [])] : [`· ${label} 없음`]
  const late = r => `${days(r.dueDate, today)}일 지남, ${r.assignee ?? '-'}`
  const lines = kind === 'evening'
    ? [`${today} 퇴근 브리핑 · ${scope.label}`, `· 오늘 완료 ${done?.today ?? 0}건 (이번 주 누적 ${done?.week ?? 0}건)`,
      ...list('오늘 마감인데 아직 미완료', dueToday, r => `${statusKo[r.status]}, ${r.assignee ?? '-'}`), ...list('내일 마감', dueTomorrow, r => `${statusKo[r.status]}, ${r.assignee ?? '-'}`),
      ...list('기한 초과 누적', overdue, late)]
    : [`${today} 출근 브리핑 · ${scope.label}`, ...list('기한 초과', overdue, late), ...list('오늘 마감', dueToday, r => `${statusKo[r.status]}, ${r.assignee ?? '-'}`),
      ...list('오늘 시작', startToday, r => `마감 ${md(r.dueDate)}`), ...list('내일 마감', dueTomorrow, r => `${statusKo[r.status]}`), `· 이번 주 완료 ${done?.week ?? 0}건`]
  if ((pending?.n ?? 0) > 0) lines.push(`· 결재 대기 회의록 ${pending.n}건(열람 범위)`)
  return { kind: 'assignment', unavailable: false, answer: lines.join('\n'),
    sources: uniq([...overdue.slice(0, 3), ...dueToday.slice(0, 3), ...dueTomorrow.slice(0, 3), ...startToday.slice(0, 3)]).map(r => src(r)),
    criteria: ['미완료 업무 기준(완료 업무는 추천하지 않음)', '회의 일정은 저장된 일정이 없어 포함하지 않음', scope.label] }
}

// ── 2. 자동 보고서(일·주·월, 개인·팀·전사) ──
export async function generatedReport(db, user, { period, range, target, today }) {
  const scope = await targetScope(db, user, target)
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  const [from, to] = range
  const label = { day: '일간', week: '주간', month: '월간' }[period]
  const p = { ...scopeParams(user), ...scope.params, from, to, today }
  const [c] = await query(db, `SELECT
      SUM(CASE WHEN w.status='DONE' AND w.completed_date BETWEEN @from AND @to THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN w.start_date BETWEEN @from AND @to THEN 1 ELSE 0 END) AS started,
      SUM(CASE WHEN w.status<>'DONE' AND w.due_date BETWEEN @from AND @to THEN 1 ELSE 0 END) AS dueOpen,
      SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdueNow,
      SUM(CASE WHEN w.start_date<=@to AND w.due_date>=@from THEN 1 ELSE 0 END) AS active
    FROM team_work w WHERE ${visible} AND ${scope.where}`, p)
  const group = target.kind === 'company' || target.kind === 'visible' ? `COALESCE(t.name, N'개인 업무')` : `COALESCE(u.name, N'-')`
  const breakdown = await query(db, `SELECT ${group} AS name,
      SUM(CASE WHEN w.status='DONE' AND w.completed_date BETWEEN @from AND @to THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN w.status<>'DONE' AND w.start_date<=@to AND w.due_date>=@from THEN 1 ELSE 0 END) AS [open]
    FROM team_work w ${joins} WHERE ${visible} AND ${scope.where} GROUP BY ${group} ORDER BY ${group}`, p)
  const nextFrom = shiftDay(to, 1), nextTo = shiftDay(to, period === 'day' ? 1 : period === 'week' ? 7 : 31)
  const upcoming = await rows(db, user, scope, `w.status<>'DONE' AND w.due_date BETWEEN @nf AND @nt`, { nf: nextFrom, nt: nextTo })
  const overdueRows = await rows(db, user, scope, `w.status<>'DONE' AND w.due_date<@today AND w.due_date<=@to`, { today, to }, 'w.due_date, w.id')
  // 원문 인용: 기간 내 게시된 팀 주간보고 이슈, 회의 결정사항(열람 가능한 팀, 개인 보고 제외)
  const teamFilter = scope.teamId ? 'AND r.team_id=@scopeTeam' : target.kind === 'self' ? 'AND 1=0' : ''
  const issues = await query(db, `SELECT TOP 20 r.issues AS text, CONVERT(char(10),r.week_start,23) AS day, r.team_id AS team, t.name AS teamName
    FROM team_reports r JOIN teams t ON t.id=r.team_id WHERE r.kind='team' AND r.submitted_at IS NOT NULL AND LEN(r.issues)>0
      AND r.week_start BETWEEN DATEADD(day,-6,@from) AND @to AND (@allTeams=1 OR r.team_id=@team) ${teamFilter} ORDER BY r.week_start DESC`, p)
  const meetingFilter = scope.teamId ? 'AND m.team_id=@scopeTeam' : target.kind === 'self' ? 'AND 1=0' : ''
  const decisions = await query(db, `SELECT TOP 20 m.decisions AS text, CONVERT(char(10),m.meeting_date,23) AS day, m.kind, m.team_id AS team, t.name AS teamName
    FROM team_meetings m JOIN teams t ON t.id=m.team_id WHERE m.approval_status='APPROVED' AND LEN(m.decisions)>0 AND m.meeting_date BETWEEN @from AND @to
      AND (@allTeams=1 OR m.team_id=@team) ${meetingFilter} ORDER BY m.meeting_date DESC`, p)
  const distinct = list => [...new Map(list.map(x => [x.text.trim(), x])).values()].slice(0, 3)
  const lines = [`${scope.label} ${label} 보고서 (${from} ~ ${to})`, '■ 현황(DB 집계)',
    `· 완료 ${c.completed ?? 0}건 · 신규 시작 ${c.started ?? 0}건 · 기간 중 진행 대상 ${c.active ?? 0}건`,
    `· 기간 내 마감인데 미완료 ${c.dueOpen ?? 0}건 · 현재 기한 초과 누적 ${c.overdueNow ?? 0}건`]
  if (breakdown.length > 1) lines.push(`■ ${target.kind === 'company' || target.kind === 'visible' ? '팀별' : '담당자별'} (완료 / 미완료 / 기한 초과)`, ...breakdown.slice(0, 10).map(b => `· ${b.name}: ${b.completed} / ${b.open} / ${b.overdue}`))
  lines.push(`■ 다음 ${{ day: '날', week: '주', month: '달' }[period]} 마감 예정 ${upcoming.length}건`, ...upcoming.slice(0, 5).map(r => `· ${r.title} (${md(r.dueDate)}, ${r.assignee ?? '-'}, ${statusKo[r.status]})`))
  const di = distinct(issues), dd = distinct(decisions)
  if (di.length || dd.length) {
    lines.push('■ 원문에 기록된 이슈·결정(인용, 원인 판단 아님)')
    for (const x of di) lines.push(`· [주간보고 ${x.teamName} ${x.day}] “${x.text.trim().slice(0, 120)}”`)
    for (const x of dd) lines.push(`· [${x.kind === 'weekly' ? '주간' : '일일'}회의 ${x.teamName} ${x.day}] “${x.text.trim().slice(0, 120)}”`)
  } else lines.push('■ 기간 내 원문 이슈·회의 결정 기록 없음')
  const sources = [...overdueRows.slice(0, 3).map(r => src(r)), ...upcoming.slice(0, 3).map(r => src(r)),
    ...dd.map(x => ({ route: `team-reports?kind=${x.kind}&date=${x.day}&team=${x.team}`, title: `${x.day} ${x.kind === 'weekly' ? '주간' : '일일'}회의`, context: x.teamName, date: x.day, excerpt: x.text.slice(0, 200) }))]
  return { kind: 'reports', unavailable: false, answer: lines.join('\n'), sources: uniq(sources),
    criteria: [`${from} ~ ${to}`, '완료는 완료일 기준, 기한 초과는 오늘 기준 누적', '이슈·결정은 원문 인용(AI 해석 없음)'] }
}

// ── 3. 업무 계획 추천(마감 기준, 시간 배분 없음) ──
export async function workPlan(db, user, { horizon = 'today', today }) {
  const scope = await targetScope(db, user, { kind: 'self' })
  const [, weekEnd] = weekRange(today)
  const end = horizon === 'week' ? weekEnd : today
  const open = await rows(db, user, scope, `w.status<>'DONE' AND (w.due_date<=@end OR w.start_date<=@end)`, { end }, 'w.due_date, w.start_date, w.id')
  if (!open.length) return { kind: 'assignment', unavailable: false, sources: [], answer: `${horizon === 'week' ? '이번 주' : '오늘'} 처리할 미완료 업무가 없습니다.`, criteria: ['담당자 또는 개인 업무 소유자가 본인인 미완료 업무'] }
  const reason = r => r.dueDate < today ? `기한 ${days(r.dueDate, today)}일 지남` : r.dueDate === today ? '오늘 마감' : `마감 D-${days(today, r.dueDate)}`
  const late = r => (r.dueDate < today ? 0 : 1), working = r => (r.status === 'IN_PROGRESS' ? 0 : 1)
  const ranked = [...open].sort((a, b) => late(a) - late(b) || a.dueDate.localeCompare(b.dueDate) || working(a) - working(b) || a.id - b.id)
  const focus = ranked.slice(0, 5), rest = ranked.slice(5)
  const byDue = new Map()
  for (const r of open.filter(r => r.dueDate >= today && r.dueDate <= end)) byDue.set(r.dueDate, (byDue.get(r.dueDate) ?? 0) + 1)
  const crunch = [...byDue].filter(([, n]) => n >= 3)
  const lines = [`${user.name}님 ${horizon === 'week' ? '이번 주' : '오늘'} 업무 계획 추천(실제 일정 변경 아님)`, '■ 먼저 처리 권장 순서',
    ...focus.map((r, i) => `${i + 1}. ${r.title} — ${reason(r)} · ${statusKo[r.status]}${r.status === 'WAITING' && r.dueDate <= shiftDay(today, 2) ? ' · 아직 미착수' : ''}`),
    ...(rest.length ? [`■ 이후 ${rest.length}건: ${rest.slice(0, 3).map(r => `${r.title}(${md(r.dueDate)})`).join(', ')}${rest.length > 3 ? ' 등' : ''}`] : []),
    ...(crunch.length ? ['■ 마감 몰림 주의', ...crunch.map(([d, n]) => `· ${md(d)} 마감 ${n}건`)] : []),
    '※ 순서는 기한 초과 → 마감일 → 진행 중 우선 규칙입니다. 업무 소요 시간·가용 시간 데이터가 없어 시간대 배치는 하지 않았습니다.']
  return { kind: 'assignment', unavailable: false, answer: lines.join('\n'), sources: focus.map(r => src(r)),
    criteria: ['본인 담당·개인 업무 중 미완료', horizon === 'week' ? `~ ${weekEnd}` : today, '추천(사실 아님)'] }
}

// ── 4. 업무량·불균형 분석 + 배분 참고 ──
export async function workload(db, user, { target, today }) {
  const scope = await targetScope(db, user, target)
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  const soon = shiftDay(today, 7)
  const people = await query(db, `SELECT COALESCE(u.name,N'-') AS name, COALESCE(t.name,N'개인 업무') AS teamName,
      SUM(CASE WHEN w.status<>'DONE' THEN 1 ELSE 0 END) AS [open], SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN w.status='WAITING' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN w.status<>'DONE' AND w.due_date BETWEEN @today AND @soon THEN 1 ELSE 0 END) AS soon
    FROM team_work w ${joins} WHERE ${visible} AND ${scope.where} AND w.personal_owner_id IS NULL GROUP BY u.name, t.name ORDER BY [open] DESC`, { ...scopeParams(user), ...scope.params, today, soon })
  if (!people.length) return { kind: 'stats', unavailable: false, sources: [], answer: `${scope.label}에서 집계할 업무가 없습니다.` }
  const sorted = people.map(p => p.open).sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const heavy = people.filter(p => p.open >= Math.max(median * 1.5, median + 3))
  const light = [...people].sort((a, b) => a.open - b.open).filter(p => !heavy.includes(p)).slice(0, 2)
  const lines = [`${scope.label} 담당자별 업무량 (미완료 / 기한 초과 / 미착수 / 7일 내 마감)`, ...people.slice(0, 15).map(p => `· ${p.name}${target.kind === 'company' ? ` (${p.teamName})` : ''}: ${p.open} / ${p.overdue} / ${p.waiting} / ${p.soon}`),
    `■ 중앙값 미완료 ${median}건`]
  if (heavy.length) lines.push(`■ 업무가 몰린 담당자: ${heavy.map(p => `${p.name}(${p.open}건)`).join(', ')}`,
    `■ 배분 참고(추천, 실제 변경 아님): 미완료가 적은 ${light.map(p => `${p.name}(${p.open}건)`).join(', ')}. 역량·가용 시간 데이터가 없어 적합성은 판단하지 않았습니다.`)
  else lines.push('■ 중앙값 대비 업무가 크게 몰린 담당자는 없습니다(기준: 중앙값의 1.5배 이상이면서 3건 이상 많음).')
  return { kind: 'stats', unavailable: false, answer: lines.join('\n'), sources: [], criteria: ['팀 업무(개인 업무 제외)', scope.label, '불균형 기준: 중앙값×1.5 이상 & +3건'] }
}

// ── 5. 지연 위험 ──
export async function delayRisk(db, user, { target, today }) {
  const scope = await targetScope(db, user, target)
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  const near = shiftDay(today, 3)
  const atRisk = await rows(db, user, scope, `w.status='WAITING' AND w.due_date BETWEEN @today AND @near`, { today, near })
  const overdue = await rows(db, user, scope, `w.status<>'DONE' AND w.due_date<@today`, { today }, 'w.due_date, w.id')
  const [hist] = await query(db, `SELECT COUNT(DISTINCT h.work_id) AS moved FROM team_work_history h JOIN team_work w ON w.id=h.work_id
    WHERE ${visible} AND ${scope.where} AND w.status<>'DONE' AND (h.changes LIKE '%dueDate%' OR h.changes LIKE '%due_date%')`, { ...scopeParams(user), ...scope.params })
  const lines = [`${scope.label} 지연 위험 (${today} 기준)`,
    `· 3일 내 마감인데 아직 미착수: ${atRisk.length}건`, ...atRisk.slice(0, 5).map(r => `   - ${r.title} (마감 ${md(r.dueDate)}, ${r.assignee ?? '-'})`),
    `· 이미 기한 초과(미완료): ${overdue.length}건${overdue.length ? `, 가장 오래된 것 ${days(overdue[0].dueDate, today)}일 지남` : ''}`,
    `· 마감일을 바꾼 이력이 있는 미완료 업무: ${hist?.moved ?? 0}건${(hist?.moved ?? 0) === 0 ? '(변경 이력 기록 없음)' : ''}`,
    '※ 위험 판단 기준은 마감 임박·미착수·기한 초과·마감 변경 이력입니다. 지연 원인은 원문에 기록된 경우에만 확인할 수 있습니다.']
  return { kind: 'stats', unavailable: false, answer: lines.join('\n'), sources: uniq([...atRisk.slice(0, 5), ...overdue.slice(0, 3)]).map(r => src(r)), criteria: [scope.label, '미착수 = 대기 상태'] }
}

// 자연어 요청 → 하위 기능(NLU가 고른 도메인 안에서만). null이면 기존 실행기로 간다.
export function plannerSkill(domain, intent, question) {
  // 계획 요청은 브리핑으로 분류돼도 계획 추천으로 처리한다("오늘 업무 계획 짜줘").
  // 읽기 전용 추천이므로 '쓰기 요청'으로 분류돼도 계획·스케줄·플랜 요청은 계획 추천으로 보낸다("일정 잡아줘" 같은 등록 요청은 제외).
  if (['work', 'briefing', 'chat'].includes(domain) && (/계획|스케줄|플랜/u.test(question) || /일정\s*(?:을\s*)?(?:짜|세워)/u.test(question))) return 'plan'
  if (domain === 'briefing') return /퇴근|마무리|하루\s*정리|오늘\s*한\s*일|오늘\s*끝낸/u.test(question) ? 'briefing-evening' : 'briefing-morning'
  if (/보고서|보고/u.test(question) && /만들어|작성|생성|써\s*줘|뽑아|일간|일일|월간|월별|자동|정리해/u.test(question) && ['report', 'work', 'briefing'].includes(domain)) return 'report'
  if (domain !== 'work') return null
  if (/계획|스케줄|일정\s*(?:을\s*)?(?:짜|잡아|세워)|플랜/u.test(question)) return 'plan'
  if (/업무량|부하|몰려|몰린|불균형|편중|배분|과부하|여유\s*있는/u.test(question)) return 'workload'
  if (/위험|리스크|늦어질|지연될|못\s*끝낼/u.test(question)) return 'risk'
  return null
}

// ── 6. 스마트 일정(최소 기능): 이번 주·다음 주 일자별 마감·시작 배치와 몰림 경고. 일정 데이터(회의 시각·가용 시간)가 없어 시간대 배치는 하지 않는다. ──
export async function weekSchedule(db, user, { target = { kind: 'self' }, week = 'this', today }) {
  const scope = await targetScope(db, user, target)
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  const [from, to] = weekRange(week === 'next' ? shiftDay(today, 7) : today)
  const items = await rows(db, user, scope, `w.status<>'DONE' AND ((w.due_date BETWEEN @from AND @to) OR (w.start_date BETWEEN @from AND @to))`, { from, to }, 'w.due_date, w.start_date, w.id')
  const carried = week === 'this' ? await rows(db, user, scope, `w.status<>'DONE' AND w.due_date<@today`, { today }) : []
  const names = ['월', '화', '수', '목', '금', '토', '일']
  const lines = [`${scope.label} ${week === 'next' ? '다음 주' : '이번 주'} 업무 일정 (${from} ~ ${to}, 미완료 기준)`]
  for (let i = 0; i < 7; i++) {
    const day = shiftDay(from, i)
    const due = items.filter(r => r.dueDate === day), start = items.filter(r => r.startDate === day && r.dueDate !== day)
    if (!due.length && !start.length) continue
    lines.push(`· ${md(day)}(${names[i]})${day === today ? ' 오늘' : ''}: 마감 ${due.length}건${start.length ? ` · 시작 ${start.length}건` : ''}${due.length >= 3 ? ' ⚠ 마감 몰림' : ''}`,
      ...due.slice(0, 3).map(r => `   - ${r.title} (${statusKo[r.status]}, ${r.assignee ?? '-'})`))
  }
  if (lines.length === 1) lines.push('· 이 기간에 마감·시작하는 미완료 업무가 없습니다.')
  if (carried.length) lines.push(`■ 이전에 기한이 지난 미완료 ${carried.length}건이 이번 주로 넘어와 있습니다(가장 오래된 것 ${days(carried[0].dueDate, today)}일 지남).`)
  const crunch = [...new Set(items.map(r => r.dueDate))].filter(d => items.filter(r => r.dueDate === d).length >= 3)
  if (crunch.length) lines.push(`■ 제안(일정 변경 아님): ${crunch.map(md).join(', ')} 마감이 몰려 있습니다. 대기 상태인 업무를 먼저 착수하거나 마감 조정을 검토하세요.`)
  lines.push('※ 회의 시각·개인 가용 시간 데이터가 없어 시간대 배치와 일정 충돌 검사는 하지 않습니다. 실제 일정은 바꾸지 않습니다.')
  return { kind: 'assignment', unavailable: false, answer: lines.join('\n'), sources: uniq([...carried.slice(0, 2), ...items.slice(0, 6)]).map(r => src(r)),
    criteria: [scope.label, `${from} ~ ${to}`, '미완료 업무의 마감일·시작일 기준'] }
}

// ── 7. 회의 요약(최소 기능): 승인된 회의록의 안건·결정·후속 조치를 원문 그대로 모은다(생성형 요약 아님). ──
export async function meetingDigest(db, user, { target = { kind: 'team' }, range, today }) {
  const scope = target.kind === 'company' || target.kind === 'visible' ? await targetScope(db, user, target) : await targetScope(db, user, { kind: 'team', teamName: target.teamName })
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  const [from, to] = range ?? weekRange(today)
  const list = await query(db, `SELECT TOP 20 CONVERT(char(10),m.meeting_date,23) AS day, m.kind, m.team_id AS team, t.name AS teamName, m.agenda, m.decisions, m.followups
    FROM team_meetings m JOIN teams t ON t.id=m.team_id WHERE m.approval_status='APPROVED' AND m.meeting_date BETWEEN @from AND @to
      AND (@allTeams=1 OR m.team_id=@team) ${scope.teamId ? 'AND m.team_id=@scopeTeam' : ''} ORDER BY m.meeting_date DESC, t.name`, { ...scopeParams(user), ...scope.params, from, to })
  const cut = text => (text ?? '').trim().replace(/\s+/gu, ' ').slice(0, 140)
  const lines = [`${scope.label} 회의 요약 (${from} ~ ${to}, 승인된 회의록 ${list.length}건)`]
  for (const m of list.slice(0, 8)) {
    lines.push(`■ ${m.day} ${m.teamName} ${m.kind === 'weekly' ? '주간' : '일일'}회의`)
    if (cut(m.decisions)) lines.push(`· 결정: “${cut(m.decisions)}”`)
    if (cut(m.followups)) lines.push(`· 후속 조치: “${cut(m.followups)}”`)
    if (!cut(m.decisions) && !cut(m.followups) && cut(m.agenda)) lines.push(`· 안건: “${cut(m.agenda)}”`)
  }
  if (!list.length) lines.push('· 이 기간에 승인된 회의록이 없습니다(초안·결재 대기 회의록은 포함하지 않음).')
  if (list.length > 8) lines.push(`· 외 ${list.length - 8}건은 원문에서 확인하세요.`)
  lines.push('※ 원문 문장을 그대로 인용했습니다(AI 생성 요약 아님).')
  return { kind: 'meeting', unavailable: false, answer: lines.join('\n'),
    sources: list.slice(0, 8).map(m => ({ route: `team-reports?kind=${m.kind}&date=${m.day}&team=${m.team}`, title: `${m.day} ${m.kind === 'weekly' ? '주간' : '일일'}회의`, context: m.teamName, date: m.day, excerpt: cut(m.decisions || m.agenda) })),
    criteria: [scope.label, `${from} ~ ${to}`, '승인된 회의록만'] }
}

// ── 8. 업무 배정 참고(최소 기능): 후보만 보여주고 결정은 사용자. 점수·순위는 만들지 않고 객관 지표를 그대로 보여준다. ──
export async function assignCandidates(db, user, { target = { kind: 'team' }, company = null, today }) {
  const scope = await targetScope(db, user, target)
  if (scope.issue) return { kind: 'clarification', unavailable: false, sources: [], answer: scope.issue }
  if (!scope.teamId) return { kind: 'clarification', unavailable: false, sources: [], answer: '배정 참고는 팀 단위로만 볼 수 있습니다. 팀을 선택해 주세요.' }
  const soon = shiftDay(today, 7)
  const people = await query(db, `SELECT u.id, u.name,
      SUM(CASE WHEN w.status<>'DONE' THEN 1 ELSE 0 END) AS [open], SUM(CASE WHEN w.status<>'DONE' AND w.due_date<@today THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN w.status<>'DONE' AND w.due_date BETWEEN @today AND @soon THEN 1 ELSE 0 END) AS soon,
      SUM(CASE WHEN @company IS NOT NULL AND REPLACE(w.company,N' ',N'')=REPLACE(@company,N' ',N'') THEN 1 ELSE 0 END) AS sameCompany
    FROM team_users u LEFT JOIN team_work w ON w.assignee_id=u.id AND w.personal_owner_id IS NULL AND w.team_id=@scopeTeam
    WHERE u.team_id=@scopeTeam AND u.is_active=1 GROUP BY u.id, u.name ORDER BY [open], overdue, u.name`, { ...scope.params, today, soon, company })
  if (!people.length) return { kind: 'stats', unavailable: false, sources: [], answer: `${scope.label}에 배정할 수 있는 구성원을 찾지 못했습니다.` }
  const lines = [`${scope.label} 배정 참고${company ? ` (업체: ${company})` : ''} — 후보별 현재 업무 현황(추천 순위 아님)`,
    ...people.map(p => `· ${p.name}: 미완료 ${p.open}건 · 기한 초과 ${p.overdue}건 · 7일 내 마감 ${p.soon}건${company ? ` · ${company} 업무 이력 ${p.sameCompany}건` : ''}`),
    '※ 업무량은 건수 기준입니다. 역량·가용 시간·업무 난이도 데이터가 없어 적합성은 판단하지 않습니다. 최종 배정은 직접 결정하세요.']
  return { kind: 'stats', unavailable: false, answer: lines.join('\n'), sources: [], criteria: [scope.label, '팀 업무 기준(개인 업무 제외)', '건수 지표만 표시'] }
}
