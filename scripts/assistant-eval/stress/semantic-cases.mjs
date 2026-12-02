// 표현 목록에 없는 자연어의 의미 기반 재판단 측정. 실행된 도구가 기대 도구인지, 아니면 확인 질문으로 멈췄는지(오답 노출 없음)를 분류한다.
// 사용: STRESS_URL=... node with-demo-auth.mjs semantic-cases.mjs <결과.json>
import { writeFileSync } from 'node:fs'
const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const out = process.argv[2] ?? 'results/agent-20261201/semantic.json'
// 기대 도구는 질문 목적 기준(work = 일반 업무 조회). 문장은 기존 요건 표현 목록과 겹치지 않게 골랐다.
const cases = [
  ['다음 주에 언제가 제일 바빠?', 'schedule'], ['이번 주 어느 요일에 할 일이 몰려 있어?', 'schedule'], ['팀에서 혼자 일 떠안은 사람 있어?', 'workload'],
  ['누가 제일 일이 많아?', 'workload'], ['아침인데 오늘 챙길 거 정리해줘', 'briefing'], ['늦어질 것 같은 일 있어?', 'risk'],
  ['결재 끝난 회의 내용 정리해줘', 'meetings'], ['아직 결재 안 된 회의록 뭐 있어', 'approvals'], ['오늘 뭐부터 하면 돼?', 'priority'],
  ['이번 달 업무 정리해서 보고용으로 만들어줘', 'report'], ['우리 팀 미완료 업무 알려줘', 'work'], ['KT 업무 몇 건이야?', 'work'],
]
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'team5.member1@example.test', password: process.env.STRESS_PASSWORD }) })
const cookie = login.headers.get('set-cookie').split(';')[0]
const rows = []
for (const rep of [0, 1]) for (const [q, want] of cases) {
  const t = performance.now()
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify({ question: q, references: [] }) })
  const d = await r.json()
  const ms = Math.round(performance.now() - t)
  const tool = d.run?.feature ?? (d.workSummary ? 'work' : d.kind === 'approval' ? 'approvals' : d.kind === 'meeting' ? 'meetingSearch' : null)
  const asked = d.kind === 'clarification' || Boolean(d.clarification) || Boolean(d.agent?.state && !d.workSummary && !d.run)
  const verdict = tool === want ? 'correct' : asked ? 'asked' : 'wrong'
  if (rep === 1) rows.push({ q, want, tool, verdict, ms, llm: decodeURIComponent(r.headers.get('x-assistant-llm') ?? 'none'), agent: d.agent?.status })
}
const count = v => rows.filter(r => r.verdict === v).length
const summary = { base, correct: count('correct'), asked: count('asked'), wrong: count('wrong'), total: rows.length, p50: rows.map(r => r.ms).sort((a, b) => a - b)[rows.length >> 1], maxMs: Math.max(...rows.map(r => r.ms)) }
writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
for (const r of rows) console.log(r.verdict.padEnd(7), String(r.ms).padStart(5), r.q, '→', r.tool, '|', r.llm)
console.log(JSON.stringify(summary))
