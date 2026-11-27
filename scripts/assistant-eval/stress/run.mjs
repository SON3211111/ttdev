// 실사용 자연어 스트레스 테스트 실행·자동 채점기.
// 사용: STRESS_URL=http://127.0.0.1:18171 STRESS_PASSWORD=... node run.mjs <세트.json> <결과.json> [시작] [개수]
// - 실제 AI 비서 API를 호출하고 응답 전체를 결과 JSON에 저장합니다(콘솔에는 문항별 진행 상태 출력).
// - 정답은 sql.mjs로 SQL Server에서 독립적으로 계산합니다. 기대값은 질문 작성 시점에 고정되어 있고 실행 결과로 바꾸지 않습니다.
// - 같은 결과 파일에 이어서 기록하므로 중간에 끊겨도 [시작]부터 다시 실행할 수 있습니다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL
if (!base || !/^http:\/\/127\.0\.0\.1:18\d{3}$/u.test(base)) throw new Error('Use a local isolated server.')
const [setFile, outFile, startArg = '0', countArg = '1000'] = process.argv.slice(2)
const { cases } = JSON.parse(readFileSync(setFile, 'utf8'))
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

// ---- 채점 ----
const statusLabel = { open: /대기|진행 중/u, done: /완료/u, progress: /진행 중/u, waiting: /대기/u }
const mentions = (answer, n, unit) => new RegExp(`(?<![\\d.])${n}\\s*${unit ?? '(?:건|명|개)'}`, 'u').test(answer)
function grade(item, response) {
  const e = item.expect ?? {}
  const checks = []
  const add = (dimension, ok, detail) => checks.push({ dimension, ok, detail })
  const answer = response.answer ?? ''
  const sources = response.sources ?? []
  const route = `${response.mode}:${response.kind ?? ''}:${response.outcome ?? ''}`
  const clarified = Boolean(response.clarification)
  if (response.status !== 200) add('api', false, 'HTTP ' + response.status)
  // 되묻기: 모호한 질문(allowed/required)에서 되묻는 것은 실패가 아니다. 명확한 질문(기본)에 되묻으면 실패.
  const clarify = e.clarify ?? (e.noData ? 'allowed' : 'forbidden')
  if (clarify === 'required') add('clarify', clarified || /어느|어떤|무엇을|알려\s*주시면|확인할까요|보시겠어요/u.test(answer), clarified ? 'clarified' : 'no clarification')
  if (clarify === 'forbidden' && clarified) add('clarify', false, 'unnecessary clarification: ' + answer.slice(0, 80))
  const settled = !(clarified && clarify !== 'forbidden')
  if (e.intent && settled) add('intent', e.intent.some(pattern => new RegExp(pattern, 'u').test(route)), route)
  if (e.noData) {
    add('hallucination', sources.length === 0 || (e.sourcesOk && sources.every(source => new RegExp(e.sourcesOk, 'u').test(source.title + ' ' + source.excerpt))),
      `sources=${sources.length} ${sources.slice(0, 2).map(s => s.title).join(' | ')}`)
    if (e.noDataSay !== false) add('fact', clarified || sources.length === 0 && (/찾지\s*못|없습니다|없어요|확인할\s*수\s*없|어렵|다루지|답해\s*드리기|조회하거나|권한이\s*없|볼\s*수\s*없/u.test(answer)), answer.slice(0, 80))
  }
  if (settled) {
    for (const spec of e.counts ?? []) {
      const accepted = truth(spec, item.viewer ?? 'ceo')
      add('fact', accepted.some(n => mentions(answer, n, spec.unit)), `expected one of ${accepted.join('/')}${spec.unit ?? '건/명'} in: ${answer.slice(0, 90)}`)
    }
    for (const pattern of e.include ?? []) add('fact', new RegExp(pattern, 'u').test(answer), `missing /${pattern}/ in: ${answer.slice(0, 90)}`)
    for (const pattern of e.exclude ?? []) add('hallucination', !new RegExp(pattern, 'u').test(answer + ' ' + sources.map(s => s.title + s.context).join(' ')), `found /${pattern}/`)
    const s = e.sources
    if (s) {
      if (s.min) add('retrieval', sources.length >= s.min, `sources ${sources.length} < ${s.min}`)
      const r = range(s.range)
      const bad = sources.filter(source => (s.team && source.context.replace(/\s/gu, '') !== s.team.replace(/\s/gu, ''))
        || (s.company && !source.title.includes(s.company) && !source.excerpt.includes(s.company))
        || (s.topic && !new RegExp(s.topic, 'u').test(source.title + ' ' + source.excerpt))
        || (r && (source.date < r[0] || source.date > r[1]))
        || (s.kind === 'work' && !/^(?:work|personal-work)\//u.test(source.route)) || (s.kind === 'meeting' && !source.route.startsWith('team-reports'))
        || (s.status && /^work\//u.test(source.route) && !statusLabel[s.status]?.test(source.excerpt)))
      add('retrieval', bad.length === 0, bad.length ? `${bad.length} off-condition: ${bad.slice(0, 2).map(b => `${b.title}(${b.context},${b.date})`).join(' | ')}` : 'ok')
    }
  }
  // 권한: 팀 사용자에게 다른 팀 원문이 나오면 즉시 실패.
  const team = viewerTeam[item.viewer ?? 'ceo']
  if (team) {
    const leak = sources.filter(source => source.context && source.context !== team && source.context !== '개인 캘린더')
    add('permission', leak.length === 0, leak.length ? 'leak: ' + leak[0].context : 'ok')
  }
  if (!checks.length) add('manual', true, 'no automatic check (semantic review)')
  return { pass: checks.every(check => check.ok), checks }
}

// ---- 실행 ----
const cookies = {}
const REQUEST_TIMEOUT_MS = 60_000
async function timedFetch(url, options) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
}
async function cookieFor(viewer) {
  if (cookies[viewer]) return cookies[viewer]
  console.log(`[LOGIN] ${viewer} 로그인 시작`)
  const response = await timedFetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: accounts[viewer], password: process.env.STRESS_PASSWORD }) })
  if (!response.ok) throw new Error(`login failed ${viewer}: HTTP ${response.status}`)
  const cookie = response.headers.get('set-cookie')
  if (!cookie) throw new Error(`Missing login cookie: ${viewer}`)
  console.log(`[LOGIN] ${viewer} 로그인 성공`)
  return (cookies[viewer] = cookie.split(';')[0])
}
async function ask(viewer, question, state) {
  const began = performance.now()
  const cookie = await cookieFor(viewer)
  console.log(`[API] 요청 시작: ${question}`)
  const response = await timedFetch(base + '/api/team/assistant', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ question, context: state.context, clarification: state.clarification, references: state.references }) })
  const data = await response.json().catch(error => { if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error; return {} })
  console.log(`[API] 응답 완료: HTTP ${response.status}, ${Math.round(performance.now() - began)}ms`)
  state.clarification = data.clarification
  state.context = data.context ?? state.context
  if (data.sources?.length) state.references = data.sources.slice(0, 5).map(source => source.route)
  return { status: response.status, ms: Math.round(performance.now() - began), mode: response.headers.get('x-assistant-mode'),
    outcome: response.headers.get('x-assistant-outcome'), score: response.headers.get('x-assistant-score'), kind: data.kind ?? null,
    answer: data.answer ?? null, clarification: data.clarification ?? null, criteria: data.criteria ?? [], unavailable: data.unavailable,
    sources: (data.sources ?? []).map(({ route, title, context, date, excerpt }) => ({ route, title, context, date, excerpt: (excerpt ?? '').slice(0, 300) })) }
}

const previous = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : { results: [] }
const done = new Map(previous.results.map(result => [result.id, result]))
const start = Number(startArg), count = Number(countArg)
// REGRADE=1: API를 다시 부르지 않고 저장된 응답을 현재 채점 규칙으로 다시 채점합니다.
const selectedCases = cases.slice(start, start + count)
let processed = 0
console.log(`[START] 평가 서버: ${base}`)
console.log(`[START] 평가 문항: ${selectedCases.length}개`)
console.log(`[START] 기준일: ${today}`)
function savePartial() {
  writeFileSync(outFile, JSON.stringify({ partial: true, results: [...done.values()] }, null, 1))
  console.log(`[SAVED] ${processed}/${selectedCases.length} 완료`)
}
for (const item of selectedCases) {
  processed++
  console.log(`\n[${processed}/${selectedCases.length}] ${item.id} ${item.question}`)
  try {
  if (process.env.REGRADE === '1' && done.has(item.id)) {
    const kept = done.get(item.id)
    done.set(item.id, { ...kept, ...grade(item, kept.response) })
    savePartial()
    continue
  }
  const state = {}
  const turns = item.turns ?? []
  const history = []
  for (const turn of turns) history.push({ question: turn, response: await ask(item.viewer ?? 'ceo', turn, state) })
  const response = await ask(item.viewer ?? 'ceo', item.question, state)
  console.log(`[GRADE] SQL 및 정답 검증 시작`)
  const gradeBegan = performance.now()
  const graded = grade(item, response)
  console.log(`[GRADE] ${graded.pass ? 'PASS' : 'FAIL'} (${Math.round(performance.now() - gradeBegan)}ms)`)
  done.set(item.id, { id: item.id, category: item.category, tags: item.tags ?? [], viewer: item.viewer ?? 'ceo', question: item.question, turns,
    history, response, ...graded })
  savePartial()
  if (!graded.pass) console.log(`FAIL ${item.id} [${item.category}] ${item.question} → ${response.mode}:${response.kind}:${response.outcome} ${response.ms}ms\n     ${graded.checks.filter(c => !c.ok).map(c => c.dimension + ': ' + c.detail).join('\n     ')}`)
  } catch (error) {
    console.error(`[ERROR] ${item.id}: ${error.name}: ${error.message}`)
    throw error
  }
}
const results = cases.map(item => done.get(item.id)).filter(Boolean)
const passRate = list => list.length ? (100 * list.filter(result => result.pass).length / list.length).toFixed(1) + '%' : '-'
const dimension = name => { const all = results.flatMap(r => r.checks.filter(c => c.dimension === name)); return all.length ? `${all.filter(c => c.ok).length}/${all.length}` : '-' }
const ms = results.map(r => r.response.ms).sort((a, b) => a - b)
const summary = { set: setFile, executed: results.length, total: cases.length, pass: passRate(results),
  byDimension: Object.fromEntries(['intent', 'clarify', 'fact', 'retrieval', 'hallucination', 'permission', 'api'].map(name => [name, dimension(name)])),
  byCategory: Object.fromEntries([...new Set(results.map(r => r.category))].map(c => [c, passRate(results.filter(r => r.category === c))])),
  latencyMs: { p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)], max: ms.at(-1) } }
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
console.log(JSON.stringify(summary))
