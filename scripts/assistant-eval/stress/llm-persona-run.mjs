// 페르소나 질문 세트(점수 전용, 수정에 쓰지 않음) 실행기(2026-12-03).
// 질문은 구현을 모르는 별도 에이전트가 페르소나 6명(실무자·신입·팀장·영업·후속 질문·경계 사례)으로 만들었다.
// 이 스크립트는 응답 전문(답·조건·경고·엔진·답 작성 주체)만 저장한다. 채점은 사람이 기준(criteria)과 독립 SQL로 따로 한다.
// 사용: node with-demo-auth.mjs llm-persona-run.mjs <질문 JSON> <결과 JSON>   계정 eval.member1(평가검증팀, 팀원)
import { readFileSync, writeFileSync } from 'node:fs'

const base = 'http://127.0.0.1:18160'
const email = 'eval.member1@example.test'
const [input, output] = process.argv.slice(2)
const cases = JSON.parse(readFileSync(input, 'utf8'))
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
async function ask(question, context) {
  const t = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ question, ...(context && { context }) }), signal: AbortSignal.timeout(600000) })
  return { status: r.status, data: await r.json().catch(() => ({})), ms: Math.round(performance.now() - t), engine: r.headers.get('x-assistant-engine') }
}
const rows = []
const only = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null
for (const c of cases.filter(x => !only || only.has(x.id))) {
  let context = null
  const turns = []
  for (const question of c.turns) {
    const r = await ask(question, context)
    const d = r.data ?? {}
    context = d.context ?? context
    turns.push({ question, http: r.status, ms: r.ms, engine: r.engine, kind: d.kind ?? null, answer: d.answer ?? null, answerBy: d.answerBy ?? null, answerProblems: d.answerProblems ?? null,
      warnings: d.warnings ?? [], conditions: d.conditions?.items?.map(i => `${i.label} ${i.text}`) ?? null, plan: d.plan ?? null, total: d.workSummary?.total ?? d.parts?.[0]?.total ?? null })
  }
  rows.push({ ...c, results: turns })
  const last = turns.at(-1)
  console.log(c.id.padEnd(6), c.expect.padEnd(11), `${last.ms}ms`, last.engine ?? '-', '|', c.turns.at(-1), '→', String(last.answer ?? '').replace(/\n/g, ' ').slice(0, 140), last.warnings.length ? `[경고] ${last.warnings.join(' / ')}` : '')
  writeFileSync(output, JSON.stringify(rows, null, 1))
}
console.log('SUMMARY', rows.length)
