// 실사용 실패 재현용 프로브: 질문 목록을 인증 API에 보내 실행 기능·판정·핵심 답변만 출력한다(인증값은 출력하지 않음).
// Usage: node with-demo-auth.mjs agent-probe.mjs <account> "<q1>" "<q2>" ...   (account: member5, lead5, ceo, member1)
const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [who, ...questions] = process.argv.slice(2)
const emails = { ceo: 'ceo@example.test', member1: 'team1.member1@example.test', member5: 'team5.member1@example.test', lead5: 'team5.lead@example.test', admin: 'admin@example.test' }
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: emails[who] ?? who, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
let state = { context: null, clarification: null, agent: null }
for (const raw of questions) {
  const [q, choice] = raw.split('||')
  const body = { question: q, references: [], ...(state.context && { context: state.context }), ...(state.clarification && { clarification: state.clarification }), ...(state.agent && { agent: { state: state.agent, ...(choice && { choose: choice }) } }) }
  const t = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify(body) })
  const d = await r.json().catch(() => ({}))
  const ms = Math.round(performance.now() - t)
  state = { context: d.context ?? state.context, clarification: d.clarification ?? null, agent: d.agent?.state ?? null }
  console.log(`\n### ${q}  [${r.status} ${ms}ms decision=${r.headers.get('x-assistant-decision')} outcome=${r.headers.get('x-assistant-outcome')} llm=${r.headers.get('x-assistant-llm')}]`)
  console.log('kind:', d.kind, '| run:', d.run?.feature ?? '-', JSON.stringify(d.run?.params ?? {}), '| plan:', d.plan ? JSON.stringify(d.plan.filters) : '-')
  if (d.verification) console.log('verification:', JSON.stringify(d.verification))
  if (d.agent) console.log('agent:', JSON.stringify({ status: d.agent.status, repairs: d.agent.repairs, ask: d.agent.ask }))
  console.log('total:', d.workSummary?.total ?? '-', '| choices:', JSON.stringify((d.choices ?? []).map(c => c.text)))
  console.log(String(d.answer ?? '').slice(0, 700))
  if (process.env.SHOW_DISPLAY && d.display) console.log('display:', JSON.stringify(d.display).slice(0, 900))
}
