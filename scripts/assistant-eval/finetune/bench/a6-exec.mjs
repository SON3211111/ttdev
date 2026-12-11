// A6 답 쓰기 측정(2026-12-07): gold-exec.mjs(고정 채점기)를 복사해 가짜 Ollama만 바꾼 실행기. 고정 채점기는 그대로 둔다.
// 질문 이해는 정답 요청으로 고정(gold-exec과 같음). 답 쓰기 호출(format에 answer)만 모드에 따라 처리한다:
//   WRITE_MODE=record: 요청 본문을 결과 행(writes)에 남기고 빈 답을 돌려준다(→ 템플릿 답). Kaggle 내보내기용
//   WRITE_MODE=replay: WRITE_OUTPUTS(JSON: 요청 해시 → 원문)에서 원문을 돌려준다. 없으면 실행 중단
//   WRITE_MODE=live:   실제 Ollama(OLLAMA_REAL, 기본 http://ollama:11434)에 그대로 보낸다
// 늘 x-assistant-phrase: 1과 ASSISTANT_V2_ARCH로 실행한다(A6는 스위치를 켰을 때만 동작).
// 답변 단계 측정(2026-12-07): 질문 이해를 정답으로 고정하고 서버 실행·검산·답 문장만 잰다.
// 모델 대신 가짜 Ollama가 정답 요청(gold 첫 대안)을 돌려준다. 그 밖의 경로(검증·경고·실행·독립 SQL 검산·템플릿 답)는 실제 서버 코드 그대로.
// 실행(개발 컨테이너 안, DB ttech_demo):
//   docker cp gold.json dev-backend:/tmp/gold.json
//   docker exec -i -e GOLD=/tmp/gold.json -e EMAIL=eval.member1@example.test dev-backend node --input-type=module < scripts/assistant-eval/finetune/bench/gold-exec.mjs > out.json
// 결과: 턴마다 질문 원문, 넣은 요청, 결정(X-Assistant-Decision), 서버 보조 규칙 개입(X-Assistant-Server-Assists), 검산 상태, 경고, 답 원문, 결과 건수.
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { database, query } from './db/db.mjs'
import { assistant } from './team/team-assistant.mjs'
import { BASE_V2 } from './team/assistant-llm-v2.mjs'
import { issueToken, tokenHash, currentUser } from './team/team-auth.mjs'

const gold = JSON.parse(readFileSync(process.env.GOLD, 'utf8'))
// ── 독립 정답(서버 변환 코드를 쓰지 않음): 정답 요청 → 기간 계산 → SQL 건수 ──
const TODAY = process.env.ASSISTANT_TODAY
const day = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
const monday = d => day(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7))
const monthStart = (d, k = 0) => { const t = new Date(d.slice(0, 7) + '-01T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() + k); return t.toISOString().slice(0, 10) }
function goldRange(r, prev) {
  if (r.period_range) return { start: r.period_range[0], end: r.period_range[1] }
  const p = r.period ?? 'none'
  if (p === 'none') return null
  if (p === 'previous') return prev
  if (p === 'today') return { start: TODAY, end: TODAY }
  if (p === 'tomorrow') return { start: day(TODAY, 1), end: day(TODAY, 1) }
  if (p === 'this_week') return { start: monday(TODAY), end: day(monday(TODAY), 6) }
  if (p === 'last_week') return { start: day(monday(TODAY), -7), end: day(monday(TODAY), -1) }
  if (p === 'next_week') return { start: day(monday(TODAY), 7), end: day(monday(TODAY), 13) }
  if (p === 'this_month') return { start: monthStart(TODAY), end: day(monthStart(TODAY, 1), -1) }
  if (p === 'last_month') return { start: monthStart(TODAY, -1), end: day(monthStart(TODAY), -1) }
  if (p === 'next_days') return { start: TODAY, end: day(TODAY, r.days ?? 0) }
  return undefined
}
const STATES = { all: ['DONE', 'IN_PROGRESS', 'WAITING'], open: ['IN_PROGRESS', 'WAITING'], progress: ['IN_PROGRESS'], waiting: ['WAITING'], done: ['DONE'] }
async function truthCount(db, user, r, range) {
  if ((r.action ?? 'work') !== 'work' || r.output === 'group_count' || range === undefined) return null
  const where = ['(w.personal_owner_id=@me OR (w.personal_owner_id IS NULL AND w.team_id IS NOT NULL AND (@admin=1 OR w.team_id=@myTeam)))', 'w.status IN (SELECT value FROM OPENJSON(@states))']
  const p = { me: user.id, admin: user.isAdmin ? 1 : 0, myTeam: user.teamId ?? -1, states: JSON.stringify(STATES[r.status ?? 'all']), today: TODAY }
  const scope = r.scope ?? 'my_team'
  if (r.team) { where.push("w.personal_owner_id IS NULL AND w.team_id IN (SELECT id FROM teams WHERE REPLACE(name,N' ',N'')=@team)"); p.team = r.team.replaceAll(' ', '') }
  else if (scope === 'self') where.push('(w.assignee_id=@me OR w.personal_owner_id=@me)')
  else if (scope === 'my_team' && !r.person) where.push('w.personal_owner_id IS NULL AND w.team_id=@myTeam')
  else if (scope === 'company') where.push('w.personal_owner_id IS NULL')
  if (r.person) { where.push("w.assignee_id IN (SELECT id FROM team_users WHERE name=@person OR name LIKE @person+N' (%')"); p.person = r.person }
  if (r.overdue) where.push("w.status<>'DONE' AND w.due_date<@today")
  if (r.include_companies?.length) { where.push('w.company IN (SELECT value FROM OPENJSON(@inc))'); p.inc = JSON.stringify(r.include_companies) }
  if (r.exclude_companies?.length) { where.push("ISNULL(w.company,N'') NOT IN (SELECT value FROM OPENJSON(@exc))"); p.exc = JSON.stringify(r.exclude_companies) }
  if (r.keyword) { where.push("(CHARINDEX(@kw,w.title)>0 OR CHARINDEX(@kw,ISNULL(w.notes,N''))>0 OR CHARINDEX(@kw,ISNULL(w.company,N''))>0)"); p.kw = r.keyword }
  if (range) {
    const field = (r.date_field ?? 'overlap') === 'overlap' && r.status === 'done' ? 'completed' : (r.date_field ?? 'overlap')
    const col = { due: 'w.due_date', completed: 'w.completed_date', start: 'w.start_date' }[field]
    if (field === 'overlap') { if (range.end) where.push('w.start_date<=@to'); if (range.start) where.push('w.due_date>=@from') }
    else { if (range.start) where.push(`${col}>=@from`); if (range.end) where.push(`${col}<=@to`) }
    Object.assign(p, range.start && { from: range.start }, range.end && { to: range.end })
  }
  const [row] = await query(db, `SELECT COUNT(*) AS n FROM team_work w WHERE ${where.join(' AND ')}`, p)
  return row.n
}
// 정답에 날짜를 직접 적은 턴(period_range)은 서버 해석기가 읽는 표준 표기(YYYY-MM-DD~YYYY-MM-DD, 열린 쪽은 ‘이후·까지’)로 넣는다. 문항별 예외 없음.
const korean = d => `${d.slice(0, 4)}년 ${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일`
const rangeText = ([s, e]) => s && e ? `${s}~${e}` : s ? `${korean(s)} 이후` : `${korean(e)}까지`
let current = null
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v)
const requestSha = b => createHash('sha256').update(canonical({ model: b.model, messages: b.messages, format: b.format ?? null, options: b.options ?? null })).digest('hex')
const MODE = process.env.WRITE_MODE ?? 'record'
const replayed = MODE === 'replay' ? JSON.parse(readFileSync(process.env.WRITE_OUTPUTS, 'utf8')) : null
let writes = [], plans = [], misses = 0
const PLAN_MODE = process.env.PLAN_MODE ?? 'gold'
const stub = createServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c })
  req.on('end', async () => {
    res.setHeader('Content-Type', 'application/json')
    const b = JSON.parse(body)
    // PLAN_MODE=live: 질문 이해도 실제 Ollama로(정답을 넣지 않는다. 처음부터 끝까지 실제 동작 확인용)
    if (!b.format?.properties?.answer && PLAN_MODE !== 'live') return res.end(JSON.stringify({ message: { content: JSON.stringify({ requests: current }) } }))
    if (!b.format?.properties?.answer) {
      const t = performance.now(); const r = await fetch(`${process.env.OLLAMA_REAL ?? 'http://ollama:11434'}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      const content = (await r.json()).message?.content ?? ''
      plans.push({ ms: Math.round(performance.now() - t), second: b.options?.temperature > 0, content })
      return res.end(JSON.stringify({ message: { content } }))
    }
    const sha = requestSha(b)
    let content = JSON.stringify({ answer: '' }), ms = 0
    if (MODE === 'replay') { const got = replayed[sha]; if (got) ({ content, ms } = got); else misses++ }
    if (MODE === 'live') { const t = performance.now(); const r = await fetch(`${process.env.OLLAMA_REAL ?? 'http://ollama:11434'}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); content = (await r.json()).message?.content ?? ''; ms = Math.round(performance.now() - t) }
    writes.push({ sha, ms, ...(MODE === 'record' ? { body: b } : { content }) })
    res.end(JSON.stringify({ message: { content } }))
  })
})
await new Promise(r => stub.listen(0, '127.0.0.1', r))
process.env.OLLAMA_URL = `http://127.0.0.1:${stub.address().port}`

const db = await database()
const token = issueToken()
const [{ id }] = await query(db, 'SELECT id FROM team_users WHERE email=@email', { email: process.env.EMAIL })
await query(db, 'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(second,3600,SYSUTCDATETIME()))', { hash: tokenHash(token), id })
const cookie = `ttech_session=${token}`
const user = await currentUser(db, new Request('http://x/', { headers: { cookie } }))
const model = process.env.MODEL ?? 'ttech-planner-v2-e1'
const rows = []
try {
  for (const conv of gold.slice(0, Number(process.env.LIMIT ?? Infinity))) {
    let turnV2, prevRange = null
    for (const [i, turn] of conv.turns.entries()) {
      const g0 = turn.accept[0][0]
      const range = goldRange(g0, prevRange)
      const truth = turn.accept[0].length === 1 ? await truthCount(db, user, g0, range) : null
      if (!['ask', 'unsupported'].includes(g0.action) && range !== undefined) prevRange = range
      current = turn.accept[0].map(r => {
        const { period_range, ...rest } = r
        return { ...BASE_V2, ...rest, ...(period_range ? { period: 'none', period_text: rangeText(period_range) } : {}) }
      })
      const request = new Request('http://x/api/team/assistant', { method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie, 'x-assistant-eval-engine': `llm:${model}`, 'x-assistant-phrase': '1', 'x-assistant-v2-arch': '1' },
        body: JSON.stringify({ question: turn.q, ...(turnV2 ? { turnV2 } : {}) }) })
      writes = []; plans = []
      let data = null, decision = null, error = null, serverAssists = []
      try {
        const res = await assistant(db, request, user)
        decision = res.headers.get('x-assistant-decision')
        serverAssists = (res.headers.get('x-assistant-server-assists') ?? '').split(',').filter(Boolean)
        data = await res.json()
      } catch (e) { error = String(e?.message ?? e) }
      if (data?.turnV2) turnV2 = data.turnV2
      rows.push({ id: conv.id, turn: i + 1, q: turn.q, gold: turn.accept[0], range, truth, decision, serverAssists, error,
        verification: data?.verification?.status ?? null, warnings: data?.warnings ?? [], answer: data?.answer ?? null,
        clarification: data?.clarification?.question ?? data?.clarification ?? null,
        sources: data?.sources?.length ?? 0, total: data?.workSummary?.total ?? null, byStatus: data?.workSummary?.byStatus ?? null,
        answerBy: data?.answerBy ?? null, answerProblems: data?.answerProblems ?? null, llmAnswer: data?.llmAnswer ?? null, writes, ...(PLAN_MODE === 'live' ? { plans, plan: data?.turnV2?.requests ?? data?.plan ?? null } : {}) })
      console.error(`${conv.id}#${i + 1} ${decision ?? error}`)
    }
  }
} finally {
  await query(db, 'DELETE FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(token) })
  await db.close()
  stub.close()
}
if (misses) { console.error(`재생 원문에 없는 답 쓰기 요청 ${misses}개`); process.exitCode = 1 }
console.log(JSON.stringify(rows, null, 1))
