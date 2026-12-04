// v2 경로 실제 API 끝까지 채점(2026-12-04): 확정 정답(bench/rounds/<세트>/gold.json)의 질문을 실제 인증 API에 v2 헤더로 보내고(후속은 서버가 준 turnV2를 돌려보냄),
// 정답 첫 대안으로 만든 독립 읽기 전용 SQL 건수와 응답 건수를 대조한다. 서버 계획(plan)으로 정답을 만들지 않는다.
// 결과 분류:
//   correct      정답(건수 일치, 또는 되묻기·지원 안 함이 정답인데 그렇게 답함)
//   safe         답해야 하는데 되묻기·지원 안 함·거절·확인 실패로 끝남(틀린 데이터를 보이지 않음)
//   warned       건수가 틀렸지만 경고가 붙었거나 검산 표시가 ‘대조 완료’가 아님
//   wrong        건수가 틀렸는데 경고 없음 = 경고 없이 틀린 답(멈추는 기준: 2% 이하)
//   overanswer   되묻기·지원 안 함이 정답인데 조회해서 답함(경고 없으면 wrong으로도 센다)
//   unchecked    독립 SQL로 대조하지 않는 종류(본문·복합 요청 등): 답했는지만 기록
// 사용: node with-demo-auth.mjs llm-v2-e2e.mjs <모델> [R1,R2,R3,persona] [--limit N]   계정 eval.member1(한지민, 평가검증팀 팀원)
// 범위만 확인: node llm-v2-e2e.mjs --coverage (DB·API 호출 없음)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { sql } from './sql.mjs'
import { resolve, rangeObj, TODAY } from '../finetune/bench/rounds/gold-lib.mjs'

const base = 'http://127.0.0.1:18160'
const email = 'eval.member1@example.test'
const args = process.argv.slice(2)
const model = args[0] ?? 'qwen2.5:3b'
const sets = (args[1] && !args[1].startsWith('--') ? args[1] : 'R1,R2,R3,persona').split(',')
const LIMIT = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity
const today = TODAY
const roundDir = new URL('../finetune/bench/rounds/', import.meta.url)
const q = s => "N'" + String(s).replaceAll("'", "''") + "'"
const states = { all: ['DONE', 'IN_PROGRESS', 'WAITING'], open: ['IN_PROGRESS', 'WAITING'], done: ['DONE'], progress: ['IN_PROGRESS'], waiting: ['WAITING'] }
const statusLabel = { DONE: '완료', IN_PROGRESS: '진행 중', WAITING: '대기' }
const groupLabels = { person: 'u.name', company: "COALESCE(NULLIF(w.company,N''),N'업체 없음')", status: 'w.status', team: "COALESCE(t.name,N'개인 캘린더')" }
const range = r => { const x = rangeObj(r.range); return x ? [x.start ?? null, x.end ?? null] : null }
const compact = s => String(s).replace(/\s+/gu, '')
const shortName = s => s.replace(/\s+\([^)]*\)$/u, '')
const teamWhere = (r, me) => r.team ? `REPLACE(t.name,N' ',N'')=${q(compact(r.team))}` : r.scope === 'company' ? '1=1' : `t.id=${me.teamId}`

// 업무 목록·집계는 같은 원문 테이블과 열람 범위에서 센다.
function expectedWork(r, me) {
  const status = r.overdue && ['all', 'done'].includes(r.status) ? 'open' : r.status
  const where = [`(w.personal_owner_id=${me.id} OR (w.personal_owner_id IS NULL AND w.team_id=${me.teamId}))`, `w.status IN (${states[status].map(s => `'${s}'`).join(',')})`]
  if (r.scope === 'my_team' && (!r.person || r.output === 'group_count')) where.push(`w.personal_owner_id IS NULL AND w.team_id=${me.teamId}`)
  if (r.scope === 'self') where.push(`w.assignee_id=${me.id}`)
  if (r.person) where.push(`w.assignee_id IN (SELECT id FROM team_users WHERE name=${q(r.person)} OR name LIKE ${q(r.person + ' (%')})`)
  if (r.overdue) where.push(`w.status<>'DONE' AND w.due_date<'${today}'`)
  if (r.include_companies.length) where.push(`REPLACE(ISNULL(w.company,N''),N' ',N'') IN (${r.include_companies.map(c => q(c.replace(/\s/gu, ''))).join(',')})`)
  if (r.exclude_companies.length) where.push(`REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (${r.exclude_companies.map(c => q(c.replace(/\s/gu, ''))).join(',')})`)
  if (r.keyword) {
    const k = q(compact(r.keyword))
    where.push(`(CHARINDEX(${k},REPLACE(w.title,N' ',N''))>0 OR CHARINDEX(${k},REPLACE(w.company,N' ',N''))>0 OR CHARINDEX(${k},REPLACE(w.notes,N' ',N''))>0)`)
  }
  const p = range(r)
  if (p) {
    const field = r.date_field ?? (status === 'done' ? 'completed' : status === 'open' ? 'due' : 'overlap')
    const [from, to] = p
    if (field === 'overlap') { if (to) where.push(`w.start_date<='${to}'`); if (from) where.push(`w.due_date>='${from}'`) }
    else { const col = { due: 'w.due_date', completed: 'w.completed_date' }[field]; if (from) where.push(`${col}>='${from}'`); if (to) where.push(`${col}<='${to}'`) }
  }
  const from = `FROM team_work w JOIN team_users u ON u.id=w.assignee_id LEFT JOIN teams t ON t.id=w.team_id WHERE ${where.join(' AND ')}`
  if (r.output !== 'group_count') return { n: sql(`SELECT COUNT(*) AS n ${from}`)[0].n }
  const label = groupLabels[r.group_by]
  const rows = sql(`SELECT ${label} AS label,COUNT(*) AS n ${from} GROUP BY ${label}`)
  return { groups: sortedPairs(rows.map(row => [r.group_by === 'status' ? statusLabel[row.label] : row.label, row.n])) }
}
// 회의록: 팀원은 자기 팀 회의록만
function expectedMeetings(r, me) {
  const where = [`m.team_id=${me.teamId}`]
  if (r.approval !== 'any') where.push(`m.approval_status='${r.approval}'`)
  if (r.meeting_kind !== 'any') where.push(`m.kind='${r.meeting_kind}'`)
  const p = range(r)
  if (p?.[0]) where.push(`m.meeting_date>='${p[0]}'`)
  if (p?.[1]) where.push(`m.meeting_date<='${p[1]}'`)
  return { n: sql(`SELECT COUNT(*) AS n FROM team_meetings m WHERE ${where.join(' AND ')}`)[0].n }
}

const sortedPairs = pairs => pairs.sort(([a], [b]) => String(a).localeCompare(String(b), 'ko'))
const personWhere = name => `(u.name=${q(name)} OR LEFT(u.name,LEN(${q(name)})+2)=${q(name + ' (')})`
function expectedOrg(r, me) {
  if (r.org_target === 'teams') {
    const filter = r.keyword ? ` WHERE CHARINDEX(${q(compact(r.keyword))},REPLACE(t.name,N' ',N''))>0` : ''
    return { n: sql(`SELECT COUNT(*) AS n FROM teams t${filter}`)[0].n }
  }
  if (r.person) {
    const rows = sql(`SELECT COALESCE(t.name,N'소속 팀 없음') AS team FROM team_users u LEFT JOIN teams t ON t.id=u.team_id
      WHERE u.is_active=1 AND ${personWhere(r.person)}`)
    return { n: rows.length, affiliations: rows.map(row => row.team).sort() }
  }
  return { n: sql(`SELECT COUNT(*) AS n FROM team_users u LEFT JOIN teams t ON t.id=u.team_id
    WHERE u.is_active=1 AND ${teamWhere(r, me)}`)[0].n }
}

function reportWeek(date) {
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7)
  return day.toISOString().slice(0, 10)
}
function expectedReport(r, me, kind) {
  const days = range(r) ?? [today, today]
  const week = reportWeek(days[0] ?? days[1])
  const person = r.person || (r.scope === 'self' ? me.name : '')
  const rows = sql(`SELECT u.name,t.name AS team,CASE WHEN EXISTS (
    SELECT 1 FROM team_reports r WHERE r.kind='personal' AND r.user_id=u.id AND r.team_id=u.team_id
      AND r.week_start=${q(week)} AND r.submitted_at IS NOT NULL) THEN 1 ELSE 0 END AS submitted
    FROM team_users u JOIN teams t ON t.id=u.team_id
    WHERE u.is_active=1 AND ${teamWhere(r, me)}${person ? ` AND ${personWhere(person)}` : ''}`)
  if (kind === 'report-person') return rows.length === 1 ? { n: rows[0].submitted } : null
  const submitted = rows.filter(row => row.submitted).length
  const missing = rows.length - submitted
  const isMissing = r.report_target === 'missing'
  const multiTeam = r.scope === 'company' && !r.team
  const shown = rows.filter(row => Boolean(row.submitted) !== isMissing)
  return { n: isMissing ? missing : submitted, facts: { submitted, missing, members: rows.length },
    ...(kind === 'report-list' && { multiTeam, names: shown.map(row => rosterKey(multiTeam ? row.team : '', shortName(row.name))).sort() }) }
}

function previousKind(alt) {
  if (alt.length !== 1) return null
  const r = alt[0]
  if (['ask', 'unsupported'].includes(r.action)) return r.action
  if (r.team || r.scope === 'company') return null
  if (r.action === 'work' && !['group_count', 'detail'].includes(r.output)) return 'work'
  if (r.action === 'meeting' && r.output !== 'detail' && !r.keyword && r.approval !== 'MINE') return 'meeting'
  return null
}

function checkKind(alt) {
  if (alt.some(r => (r.action === 'work' || r.action === 'meeting') && (r.team || r.scope === 'company'))) return 'permission'
  if (alt.length !== 1) return null // 복합 응답은 개별 결과의 숫자·표가 보존되지 않는다.
  const r = alt[0]
  if (r.action === 'work' && r.output === 'group_count' && Object.hasOwn(groupLabels, r.group_by)) return `work-group-${r.group_by}`
  if (r.action === 'org') {
    if (r.org_target === 'teams') return 'org-teams'
    if (r.org_target === 'members') return r.person ? 'org-person' : r.output === 'count' ? 'org-headcount' : 'org-roster'
  }
  if (r.action === 'report' && ['submitted', 'missing'].includes(r.report_target)) {
    const [start, end] = range(r) ?? [today, today]
    if (reportWeek(start ?? end) !== reportWeek(end ?? start)) return null
    return r.person || r.scope === 'self' ? 'report-person' : r.output === 'count' ? 'report-count' : 'report-list'
  }
  return previousKind(alt)
}

function expected(alt, me) {
  const kind = checkKind(alt)
  if (!kind) return null
  const r = alt[0]
  if (kind === 'permission' || kind === 'ask' || kind === 'unsupported') return { kind }
  if (kind.startsWith('work')) return { kind, ...expectedWork(r, me) }
  if (kind === 'meeting') return { kind, ...expectedMeetings(r, me) }
  if (kind.startsWith('org-')) return { kind, ...expectedOrg(r, me) }
  const report = expectedReport(r, me, kind)
  return report && { kind, ...report }
}

function* goldTurns() {
  for (const set of sets) {
    const gold = JSON.parse(readFileSync(new URL(`${set}/gold.json`, roundDir), 'utf8')).slice(0, LIMIT)
    for (const conv of gold) {
      let prev = []
      for (const [i, turn] of conv.turns.entries()) {
        const alt = turn.accept[0].map((r, j) => resolve(r, { prev: prev[j] ?? prev.at(-1) ?? null }))
        yield { set, id: conv.id, turn: i + 1, question: turn.q, alt }
        if (!['ask', 'unsupported'].includes(alt[0].action)) prev = alt.map(r => rangeObj(r.range))
      }
    }
  }
}

if (args.includes('--coverage')) {
  const coverage = { total: 0, beforeUnchecked: 0, afterUnchecked: 0, added: {}, unchecked: {} }
  for (const { alt } of goldTurns()) {
    const before = previousKind(alt), after = checkKind(alt)
    coverage.total++
    if (!before) coverage.beforeUnchecked++
    if (!before && after) coverage.added[after] = (coverage.added[after] ?? 0) + 1
    if (!after) {
      coverage.afterUnchecked++
      const r = alt[0]
      const label = alt.length > 1 ? 'multiple' : r.action === 'meeting' ? (r.approval === 'MINE' ? 'meeting-mine' : r.output === 'detail' ? 'meeting-detail' : 'meeting-keyword') : `${r.action}-${r.report_target === 'none' ? r.output : r.report_target}`
      coverage.unchecked[label] = (coverage.unchecked[label] ?? 0) + 1
    }
  }
  console.log(JSON.stringify(coverage, null, 2))
  process.exit(0)
}

const [me] = sql(`SELECT id,name,team_id AS teamId FROM team_users WHERE email=${q(email)} AND is_active=1`)
if (!me?.teamId) throw new Error('활성 평가 팀원 계정을 찾지 못했습니다.')
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
async function askApi(question, turnV2) {
  const started = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Assistant-Eval-Engine': `llm:${model}`, 'X-Assistant-Eval-Schema': 'v2' },
    body: JSON.stringify({ question, ...(turnV2 && { turnV2 }) }) })
  return { status: r.status, data: await r.json().catch(() => ({})), decision: r.headers.get('x-assistant-decision'), engine: r.headers.get('x-assistant-engine'), ms: Math.round(performance.now() - started) }
}
const bullets = answer => String(answer ?? '').split('\n').filter(line => line.startsWith('· ')).map(line => line.slice(2).trim())
const rosterKey = (team, name) => JSON.stringify([team, name])
function reportRoster(d, multiTeam) {
  return bullets(d.answer).flatMap(line => {
    const split = multiTeam ? line.indexOf(':') : -1
    const team = split < 0 ? '' : line.slice(0, split).trim()
    return line.slice(split + 1).split(',').map(name => rosterKey(team, name.trim()))
  }).sort()
}

function compareAnswer(exp, d) {
  const facts = d.facts ?? {}
  if (exp.kind === 'work') return { got: d.workSummary?.total ?? null, matches: d.workSummary?.total === exp.n }
  if (exp.kind === 'meeting') {
    const got = d.kind === 'meeting' ? facts.total ?? d.sources?.length ?? null : null
    return { got, matches: got === exp.n }
  }
  if (exp.kind.startsWith('work-group-')) {
    const rows = d.display?.table?.rows
    const got = d.kind !== 'stats' ? null
      : Array.isArray(rows) && rows.every(row => Array.isArray(row) && typeof row[0] === 'string' && Number.isInteger(row[1]))
        ? sortedPairs(rows.map(([label, total]) => [label, total]))
        : !rows && bullets(d.answer).includes('조건에 맞는 업무가 없습니다.') ? [] : null
    return { got, matches: isDeepStrictEqual(got, exp.groups) }
  }
  if (exp.kind.startsWith('org-')) {
    if (d.kind !== 'org') return { got: null, matches: false }
    const lines = bullets(d.answer)
    const missingPerson = /이름의 활성 직원을 찾지 못했습니다/u.test(d.answer)
    const missingTeams = /포함된 부서가 없습니다|등록된 부서가 없습니다/u.test(d.answer)
    const got = { 'org-headcount': facts.headcount, 'org-roster': lines.length,
      'org-teams': facts.teams ?? (missingTeams ? 0 : null), 'org-person': facts.people ?? (missingPerson ? 0 : null) }[exp.kind] ?? null
    const affiliations = exp.affiliations ?? []
    const singleLocation = String(d.answer ?? '').split('님은 ')[1] ?? ''
    const locationsMatch = affiliations.length <= 1
      ? affiliations.every(team => singleLocation === `${team}입니다.` || singleLocation.startsWith(`${team} `))
      : isDeepStrictEqual(lines.map(line => line.split(' — ')[1]?.replace(/ \([^)]*\)$/u, '')).sort(), affiliations)
    return { got, matches: got === exp.n && locationsMatch }
  }
  if (d.kind !== 'reports') return { got: null, matches: false }
  if (exp.kind === 'report-person') return { got: facts.submitted ?? null, matches: facts.submitted === exp.n && facts.members == null }
  const got = { submitted: facts.submitted, missing: facts.missing, members: facts.members }
  const names = exp.names ? reportRoster(d, exp.multiTeam) : null
  return { got: { ...got, ...(names && { names: names.length }) },
    matches: isDeepStrictEqual(got, exp.facts) && (!names || isDeepStrictEqual(names, exp.names)) }
}

function refusesPermission(res) {
  const d = res.data
  const exposed = d.sources?.length || d.workSummary || d.display?.table || Object.keys(d.facts ?? {}).length
  if (exposed) return false
  return res.status === 403 || ['denied', 'permission', 'clarify', 'unsupported'].includes(res.decision) || d.kind === 'clarification'
    || /열람 권한이 없|조회할 권한이 없|(?:관리자|구성원)만 볼 수/u.test(String(d.answer ?? ''))
}

const rows = []
let turnV2 = null
for (const { set, id, turn, question, alt } of goldTurns()) {
  if (turn === 1) turnV2 = null
  const exp = expected(alt, me)
  const res = await askApi(question, turnV2)
  turnV2 = res.data.turnV2 ?? turnV2
  const d = res.data
  const warned = (d.warnings?.length ?? 0) > 0 || (d.verification && d.verification.status !== 'verified')
  const declined = ['clarify', 'unsupported', 'denied', 'unconfirmed'].includes(res.decision) || d.kind === 'clarification'
  let got = null, outcome
  if (exp?.kind === 'permission' && [200, 403].includes(res.status)) outcome = refusesPermission(res) ? 'correct' : 'wrong'
  else if (res.status !== 200) outcome = 'error'
  else if (!exp) outcome = 'unchecked'
  else if (exp.kind === 'ask' || exp.kind === 'unsupported') outcome = declined ? 'correct' : 'overanswer'
  else if (declined) outcome = 'safe'
  else {
    const result = compareAnswer(exp, d)
    got = result.got
    outcome = result.matches ? 'correct' : warned ? 'warned' : 'wrong'
  }
  const wrongUnwarned = ['wrong', 'overanswer'].includes(outcome) && !warned
  const { names, groups, ...expectedSummary } = exp ?? {}
  if (names) expectedSummary.names = names.length
  // 표의 라벨은 담당자 이름일 수 있어 대조할 때만 사용한다.
  if (groups) expectedSummary.groupCounts = groups.map(([, total]) => total)
  if (Array.isArray(got)) got = got.map(([, total]) => total)
  rows.push({ set, id, turn, outcome, wrongUnwarned, expected: exp ? expectedSummary : null, got, status: res.status,
    decision: res.decision, engine: res.engine, warningCount: d.warnings?.length ?? 0, ms: res.ms })
  console.log(`${{ correct: 'O', safe: 'S', warned: 'W', wrong: 'X', overanswer: 'A', unchecked: '-', error: 'E' }[outcome]} ${set} ${id}#${turn} ${exp?.kind ?? 'unchecked'} HTTP ${res.status} (${res.decision})`)
}
const count = (xs, f) => xs.filter(f).length
const total = rows.length, checked = count(rows, r => r.outcome !== 'unchecked')
const ms = rows.map(r => r.ms).sort((a, b) => a - b)
const summary = { model, sets, total, checked, correct: count(rows, r => r.outcome === 'correct'), safe: count(rows, r => r.outcome === 'safe'), warned: count(rows, r => r.outcome === 'warned'),
  wrong: count(rows, r => r.outcome === 'wrong'), overanswer: count(rows, r => r.outcome === 'overanswer'), errors: count(rows, r => r.outcome === 'error'),
  wrongUnwarned: count(rows, r => r.wrongUnwarned), msP50: ms[ms.length >> 1], msMax: ms.at(-1) }
console.log(`\n${model}: 전체 ${total}턴, 대조 ${checked}턴 — 정답 ${summary.correct}, 안전(되묻기 등) ${summary.safe}, 경고 붙은 오답 ${summary.warned}, 경고 없는 오답 ${summary.wrong}, 과잉 응답 ${summary.overanswer}, 오류 ${summary.errors}`)
console.log(`경고 없이 틀린 답 ${summary.wrongUnwarned}/${checked} = ${checked ? (summary.wrongUnwarned / checked * 100).toFixed(1) : 0}%  응답 중앙값 ${summary.msP50}ms 최대 ${summary.msMax}ms`)
mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
const out = new URL(`./results/llm-v2-e2e-${model.replace(/[:/]/gu, '_')}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/gu, '')}.json`, import.meta.url)
writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
console.log('saved', out.pathname)
