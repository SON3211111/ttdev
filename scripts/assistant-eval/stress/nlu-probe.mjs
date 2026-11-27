// 학습 NLU 경로 스모크 확인(인증 API). 사용: node with-demo-auth.mjs nlu-probe.mjs [viewer] < questions.txt
// 한 줄에 질문 하나. "> "로 시작하는 줄은 직전 대화의 후속 발화로 보낸다. 비밀번호는 출력하지 않는다.
import { readFileSync } from 'node:fs'
const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const viewer = process.argv[2] ?? 'ceo'
const accounts = { ceo: 'ceo@example.test', lead1: 'team1.lead@example.test', member1: 'team1.member1@example.test' }
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: accounts[viewer], password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
let state = {}
for (const line of readFileSync(0, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) {
  const followup = line.startsWith('> ')
  const question = followup ? line.slice(2) : line
  if (!followup) state = {}
  const began = performance.now()
  const response = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' },
    body: JSON.stringify({ question, context: state.context, clarification: state.clarification, references: state.references ?? [] }) })
  const data = await response.json().catch(() => ({}))
  state = { context: data.context ?? state.context, clarification: data.clarification, references: (data.sources ?? []).slice(0, 5).map(s => s.route) }
  const it = data.interpretation
  console.log(`\n${followup ? '  ↳ ' : '■ '}${question}  [${response.status} ${Math.round(performance.now() - began)}ms ${response.headers.get('x-assistant-mode')}/${response.headers.get('x-assistant-outcome')}]`)
  console.log('   ' + String(data.answer ?? data.message ?? '').split('\n').slice(0, 2).join(' / ').slice(0, 160))
  if (data.workSummary) console.log(`   total=${data.workSummary.total} byStatus=${JSON.stringify(data.workSummary.byStatus)}`)
  if (it) console.log('   해석: ' + it.items.map(i => `${i.label}=${i.text}`).join(' · ') + (it.unexplained.length ? ` | 미반영: ${it.unexplained}` : '') + (it.notes.length ? ` | ${it.notes.join(' ')}` : ''))
}
