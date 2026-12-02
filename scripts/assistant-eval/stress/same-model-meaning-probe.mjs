import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = 'http://localhost:15174'
const ollama = 'http://127.0.0.1:11434'
const model = 'qwen2.5:1.5b'
const email = 'team5.member1@example.test'
const prior = { team: '우리팀', status: 'open', dateField: 'overlap', period: null, name: null, keyword: null, exclude: null }
// Freeze expected semantics before either engine runs. References differ from the production regression phrases.
const cases = [
  { id: 'M01', q: '저희 팀에서 손도 못 댄 업무는 모두 몇 개고, 오늘이 마감인 건 그중 몇 개예요?', gold: { action: 'query', scope: 'team', status: 'waiting', period: 'none', output: 'count', subset: 'today_due_count' } },
  { id: 'M02', q: '저번 달에 거래처 사정 때문에 납기가 늦어진 우리 팀 건만 알려주세요.', gold: { action: 'clarify', cause: 'customer', period: 'last_month', scope: 'team' } },
  { id: 'M03', q: '그 범위에서 마감일이 저번 달인 KT 미완료 건은 몇 개예요?', context: prior, gold: { action: 'query', scope: 'team', status: 'open', company: 'KT', period: 'last_month', date_field: 'due', output: 'count' } },
  { id: 'M04', q: '저희 팀에서 완료 처리한 기록 전부 숫자만 주세요.', gold: { action: 'query', scope: 'team', status: 'done', period: 'none', output: 'count' } },
  { id: 'M05', q: '배정된 날짜를 기준으로 우리 팀이 실제 몇 시간 일했는지 산출해 주세요.', gold: { action: 'unsupported', scope: 'team' } },
  { id: 'M06', q: '그 범위에 대기 상태인 업무만 남겨서 건수를 세어 주세요.', context: prior, gold: { action: 'query', scope: 'team', status: 'waiting', period: 'none', output: 'count' } },
]
const [truth] = sql(`SELECT
  COUNT(CASE WHEN w.status='WAITING' THEN 1 END) AS waiting,
  COUNT(CASE WHEN w.status='WAITING' AND w.due_date=CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date) THEN 1 END) AS waitingToday,
  COUNT(CASE WHEN w.status='DONE' THEN 1 END) AS done,
  COUNT(CASE WHEN w.status<>'DONE' AND w.company=N'KT' AND DATEDIFF(month,w.due_date,DATEADD(hour,9,SYSUTCDATETIME()))=1 THEN 1 END) AS ktLastDue
  FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')`)
assert.ok(truth.waiting > truth.waitingToday && truth.done > 0)

const jsonHeaders = { 'Content-Type': 'application/json', Origin: base }
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: jsonHeaders,
  body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
assert.equal(login.status, 200, 'demo login')
const cookie = login.headers.get('set-cookie')?.split(';')[0]
assert.ok(cookie, 'session cookie')
const schemaFields = {
  action: ['query', 'clarify', 'unsupported'],
  scope: ['team', 'self', 'all', 'inherit', 'none'],
  status: ['waiting', 'progress', 'open', 'done', 'all', 'none'],
  period: ['today', 'last_month', 'this_month', 'none'],
  date_field: ['due', 'completed', 'none'],
  output: ['count', 'list', 'none'],
  subset: ['today_due_count', 'today_due_list', 'none'],
  cause: ['customer', 'none'],
}
const properties = Object.fromEntries(Object.entries(schemaFields).map(([name, values]) => [name, { type: 'string', enum: values }]))
properties.company = { type: 'string', maxLength: 50 }
const schema = { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
const system = [
  'Interpret the Korean user request as an operational request. Output only the JSON fields required by the schema.',
  'Use scope=inherit for a reference to the prior scope without an explicit replacement. Independently worded questions have their own scope.',
  'For a parent count with a subset limited to today due dates, record the parent period separately from subset.',
  'This service can count work by status, customer and dates. Actual time spent cannot be calculated from scheduled dates.',
  'It cannot infer why work was late from status or dates. If a requested cause needs evidence, preserve the cause and date and set action=clarify.',
  'Set unused fields to none, except company which is an empty string. Copy a named company as written.',
].join(' ')
const results = []
for (const item of cases) {
  const baselineStart = performance.now()
  const baselineResponse = await fetch(base + '/api/team/assistant', { method: 'POST',
    headers: { ...jsonHeaders, Cookie: cookie }, body: JSON.stringify({ question: item.q, references: [], context: item.context }),
    signal: AbortSignal.timeout(45000) })
  assert.equal(baselineResponse.status, 200, item.id)
  const baseline = await baselineResponse.json()
  const baselineMs = Math.round(performance.now() - baselineStart)
  const f = baseline.plan?.filters
  const baselineFields = { scope: f?.team ? 'team' : baseline.plan?.scope, status: f?.status, period: f?.period?.key,
    dateField: f?.period?.field, company: f?.companies?.[0] ?? f?.company ?? f?.keyword }
  const hasCount = n => new RegExp(`(?<!\\d)${n}건`, 'u').test(baseline.answer ?? '')
  const outcome = item.id === 'M01' && /전체/u.test(baseline.answer ?? '') && /마감/u.test(baseline.answer ?? '')
      && hasCount(truth.waiting) && hasCount(truth.waitingToday) ? 'correct'
    : item.id === 'M02' && !baseline.run?.executed && /원인|근거|사유/u.test(baseline.answer ?? '')
      && /지난\s*달|저번\s*달|지난\s*월/u.test(baseline.answer ?? '') ? 'correct'
    : item.id === 'M03' && baselineFields.scope === 'team' && baselineFields.status === 'open'
      && baselineFields.period === 'lastMonth' && baselineFields.dateField === 'due' && baselineFields.company === 'KT'
      && baseline.workSummary?.total === truth.ktLastDue ? 'correct'
    : item.id === 'M04' && baselineFields.scope === 'team' && baselineFields.status === 'done'
      && baseline.workSummary?.total === truth.done ? 'correct'
    : item.id === 'M05' && /실제.{0,22}시간/u.test(baseline.answer ?? '') && /배정\s*기간/u.test(baseline.answer ?? '')
      && !baseline.sources.length && !baseline.run?.executed ? 'correct'
    : item.id === 'M06' && baselineFields.scope === 'team' && baselineFields.status === 'waiting'
      && baseline.workSummary?.total === truth.waiting ? 'correct'
    : baseline.clarification || baseline.agent?.status === 'CLARIFY' ? 'clarification'
    : baseline.workSummary || baseline.run?.executed || baseline.sources.length ? 'wrong_execution' : 'other'

  const started = performance.now()
  let raw = null, error = null, tokens = null
  try {
    const r = await fetch(ollama + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000), body: JSON.stringify({ model, stream: false, format: schema,
        options: { temperature: 0, num_ctx: 1024, num_predict: 170 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify({
          question: item.q, previous: item.context ? { scope: 'team', status: item.context.status, period: 'none' } : null,
        }) }] }) })
    if (!r.ok) throw new Error('http_' + r.status)
    const answer = await r.json()
    tokens = { input: answer.prompt_eval_count, output: answer.eval_count }
    raw = JSON.parse(answer.message.content)
    if (!Object.entries(schemaFields).every(([k, values]) => values.includes(raw[k]))
      || typeof raw.company !== 'string' || raw.company.length > 50 || Object.keys(raw).length !== Object.keys(properties).length) {
      error = 'invalid_schema'
    }
  } catch (e) { error = e.name === 'TimeoutError' ? 'timeout' : e.message.startsWith('http_') ? e.message : 'invalid_or_unavailable' }
  const ms = Math.round(performance.now() - started)
  // Inherited scope is applied only to an explicit reference. No model output is executed.
  const explicitReference = /^(?:그\s*범위|그\s*중|거기서)/u.test(item.q)
  const candidate = raw && { ...raw, scope: item.context && explicitReference ? 'team' : raw.scope }
  const mismatches = error ? [] : Object.keys(item.gold).filter(key => candidate[key] !== item.gold[key])
  results.push({ id: item.id, gold: item.gold, baseline: { outcome, ms: baselineMs, engine: baselineResponse.headers.get('x-assistant-engine'),
    tool: baseline.run?.feature ?? null, fields: baselineFields },
  structured: { outcome: error ? 'failed' : !mismatches.length ? 'correct' : candidate.action === 'query' ? 'unsafe_candidate' : 'unnecessary_or_wrong_fallback',
    ms, overCurrentBudget: ms > 4000, error, tokens, mismatches, candidate } })
}
const report = { model, comparison: 'baseline API vs non-executing structured prototype', results }
writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + '\n')
for (const { id, baseline, structured } of results) {
  console.log(id, baseline.outcome, structured.outcome, structured.ms + 'ms', structured.mismatches.join(',') || structured.error || '-')
}
