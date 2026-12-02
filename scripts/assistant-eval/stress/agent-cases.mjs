// 에이전트 신뢰성 회귀(2026-12-01): 실사용 실패 사례·필수 회귀 항목을 인증 API로 실행하고 독립 SQL(sql.mjs, SELECT 전용)과 대조한다.
// 사용: STRESS_URL=http://127.0.0.1:18160 node with-demo-auth.mjs agent-cases.mjs <결과.json> [반복 수]
// 판정: 실행 기능(의도)·건수(독립 SQL)·확인 질문·문맥 유지·권한·답변 문장. 질문별 정답은 실행 시 SQL로 계산하며 결과를 보고 바꾸지 않는다.
// 인증값은 프로세스 안에서만 쓰고, 결과 파일에는 질문·판정·답변 앞부분만 저장한다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/agent-20261201/agent-cases.json', repeatArg = '1'] = process.argv.slice(2)
const repeat = Math.max(1, Number(repeatArg) || 1)
const email = 'team5.member1@example.test'
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, W0 = shift(today, -wd), W1 = shift(W0, 6)
const me = sql(`SELECT id, team_id AS team FROM team_users WHERE email=N'${email}'`)[0]
const T = me.team
const n = cond => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE ${cond}`)[0]?.n ?? 0
const team = `w.personal_owner_id IS NULL AND w.team_id=${T}`
const OPEN = "w.status<>'DONE'", OD = `w.status<>'DONE' AND w.due_date<'${today}'`
const noCompanies = list => `REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (${list.map(c => `N'${c}'`).join(',')})`
const active = sql(`SELECT COUNT(*) AS n FROM team_users WHERE is_active=1 AND team_id=${T}`)[0].n

// session: 연속 대화. turn: { q, choose?, expect: { feature?, total?, clarify?, choices?, outcome?, answer?, notAnswer? } }
const sessions = [
  { id: 'A1', title: '출근 브리핑 기능 선택', turns: [{ q: '출근 브리핑 해줘', expect: { feature: 'briefing' } }] },
  { id: 'A2', title: '날짜별 일정 집중도 → 스마트 일정', turns: [{ q: '이번 주 날짜별로 일정이 몰리는 날 알려줘', expect: { feature: 'schedule', answer: /시작 \d+건 · 마감 \d+건|몰린 날/u } }] },
  { id: 'A3', title: '승인된 회의록 요약 → 회의 요약(결재 대기 아님)', turns: [{ q: '승인된 회의록 요약해줘', expect: { feature: 'meetings', notAnswer: /결재 대기 상태인 회의록/u } }] },
  { id: 'A4', title: '본인 업무 우선순위(권한 오류 아님)', turns: [{ q: '내 업무 우선순위 알려줘', expect: { notOutcome: 'permission', answer: /급한|우선|순서/u } }] },
  { id: 'B1', title: '복수 업체 제외 건수', turns: [{ q: '우리 팀에서 진행 중인 업무 중 KT와 포스코DX를 제외하면 몇 건이 남아?',
    expect: { total: n(`${team} AND w.status='IN_PROGRESS' AND ${noCompanies(['KT', '포스코DX'])}`), answer: /KT와 포스코DX를 제외하면/u, clarify: false } }] },
  { id: 'B2', title: '업체 제외 다른 어순', turns: [{ q: 'KT랑 포스코DX 업무 빼고 우리 팀 미완료 업무 알려줘', expect: { total: n(`${team} AND ${OPEN} AND ${noCompanies(['KT', '포스코DX'])}`), clarify: false } }] },
  { id: 'B3', title: '회사 공개 업무 제외(권한 확대 아님)', turns: [{ q: '우리 팀에 배정된 내 업무 중 회사 공개 업무는 제외하고 밀린 업무를 알려줘',
    expect: { total: n(`${team} AND w.assignee_id=${me.id} AND ${OD}`), notOutcome: 'permission' } }] },
  { id: 'C1', title: '몰림 기준 확인 → 둘 다(문맥 유지)', turns: [
    { q: '우리 팀에서 요즘 일이 너무 몰리는 것 같은데 정리해 줘', expect: { clarify: true, choices: 3 } },
    { q: '응', expect: { clarify: true } },
    { q: '둘 다', expect: { feature: 'workload', answer: /업무량 분석[\s\S]*스마트 일정/u } }] },
  { id: 'C2', title: '확인 질문 뒤 독립 질문은 이전 조건 초기화', turns: [
    { q: '우리 팀에서 요즘 일이 너무 몰리는 것 같은데 정리해 줘', expect: { clarify: true } },
    { q: '우리 팀 지난주 완료 업무 몇 건이야?', expect: { total: n(`${team} AND w.status='DONE' AND w.completed_date BETWEEN '${shift(W0, -7)}' AND '${shift(W1, -7)}'`) } }] },
  { id: 'C3', title: '대화형 조건 변경(업체 제외·담당자별)', turns: [
    { q: '우리 팀 미완료 업무 알려줘', expect: { total: n(`${team} AND ${OPEN}`) } },
    { q: 'KT 업무는 빼줘', expect: { total: n(`${team} AND ${OPEN} AND ${noCompanies(['KT'])}`) } },
    { q: '담당자별로 다시 보여줘', expect: { answer: new RegExp(`총 ${n(`${team} AND ${OPEN} AND ${noCompanies(['KT'])}`)}건`, 'u') } }] },
  { id: 'D1', title: '업무량: 업무 없는 활성 팀원 포함', turns: [{ q: '우리 팀 업무량 분석해줘', expect: { feature: 'workload', verified: true, answer: /중앙값/u } }] },
  { id: 'D2', title: '지연 위험: 주요 지연 업무 목록', turns: [{ q: '지연 위험 업무 알려줘', expect: { feature: 'risk', answer: /일 지남, (?:진행 중|대기)/u } }] },
  { id: 'D3', title: '완료율 자연어·수치', turns: [{ q: '우리 팀 완료율 알려줘', expect: { notAnswer: /율는/u, answer: new RegExp(`${n(team)}건 중 ${n(`${team} AND w.status='DONE'`)}건이 완료`, 'u') } }] },
  { id: 'D4', title: '기간 비교', turns: [{ q: '우리 팀 지난달이랑 이번 달 완료 업무 비교해줘', expect: { answer: /\d+건/u } }] },
  { id: 'D5', title: '월간 보고서', turns: [{ q: '이번 달 월간 보고서 만들어줘', expect: { feature: 'report' } }] },
  { id: 'E1', title: '실제 권한 밖 범위는 차단(허용 범위 선택지 제공)', turns: [{ q: '회사 업무 중 우선순위 높은 거 알려줘', expect: { outcome: 'permission', choices: 2 } }] },
  { id: 'E2', title: '실제 0건은 0건으로(독립 SQL 일치)', turns: [{ q: '우리 팀 이번 달 완료 업무 몇 건이야?', expect: { total: n(`${team} AND w.status='DONE' AND w.completed_date>='${today.slice(0, 8)}01'`) } }] },
  { id: 'E3', title: '일반 업무 조회 정확성', turns: [{ q: '우리 팀 이번 주 마감 업무 알려줘', expect: { total: n(`${team} AND w.due_date BETWEEN '${W0}' AND '${W1}'`) } }] },
]

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
const results = []
const latencies = []
const warm = []
for (let rep = 0; rep < repeat; rep++) {
  for (const session of sessions) {
    let state = { context: null, clarification: null, agent: null, references: [], lastResult: null }
    const turns = []
    for (const turn of session.turns) {
      const body = { question: turn.q, references: state.references, ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }), ...(state.clarification && { clarification: state.clarification }),
        ...(state.agent && { agent: { state: state.agent, ...(turn.choose && { choose: turn.choose }) } }) }
      const began = performance.now()
      const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify(body) })
      const ms = Math.round(performance.now() - began)
      latencies.push(ms); if (rep > 0) warm.push({ ms, llm: decodeURIComponent(r.headers.get('x-assistant-llm') ?? 'none') })
      const d = await r.json().catch(() => ({}))
      // 화면과 같은 규칙: 직전 답이 실제 업무 조회 결과일 때만 그 건수를 남긴다(직전 결과·부분집합 후속에 쓰인다).
      state = { context: d.context ?? state.context, clarification: d.clarification ?? null, agent: d.agent?.state ?? null, lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null, references: d.workSummary?.referenceRoutes ?? (d.sources ?? []).slice(0, 5).map(s => s.route) }
      const e = turn.expect, fails = []
      const outcome = r.headers.get('x-assistant-outcome')
      const clarify = Boolean(d.clarification) || d.kind === 'clarification' || (d.choices?.length > 0 && !d.workSummary && d.kind !== 'assignment' ? true : Boolean(d.agent?.state))
      if (r.status !== 200) fails.push('HTTP ' + r.status)
      if (e.feature && d.run?.feature !== e.feature) fails.push(`feature ${d.run?.feature ?? '-'} ≠ ${e.feature}`)
      if (e.total != null && d.workSummary?.total !== e.total) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${e.total}`)
      if (e.clarify != null && clarify !== e.clarify) fails.push(`clarify ${clarify} ≠ ${e.clarify}`)
      if (e.choices != null && (d.choices?.length ?? 0) !== e.choices) fails.push(`choices ${d.choices?.length ?? 0} ≠ ${e.choices}`)
      if (e.outcome && outcome !== e.outcome) fails.push(`outcome ${outcome} ≠ ${e.outcome}`)
      if (e.notOutcome && outcome === e.notOutcome) fails.push(`outcome ${outcome}`)
      if (e.answer && !e.answer.test(d.answer ?? '')) fails.push(`answer !~ ${e.answer}`)
      if (e.notAnswer && e.notAnswer.test(d.answer ?? '')) fails.push(`answer ~ ${e.notAnswer}`)
      if (e.verified && !['verified', 'repaired', 'counted'].includes(d.verification?.status)) fails.push(`verification ${d.verification?.status ?? '-'}`)
      turns.push({ q: turn.q, pass: !fails.length, fails, ms, llm: decodeURIComponent(r.headers.get('x-assistant-llm') ?? 'none'), feature: d.run?.feature ?? null, total: d.workSummary?.total ?? null, agent: d.agent?.status ?? null,
        repairs: d.agent?.repairs ?? [], verification: d.verification?.status ?? null, answer: String(d.answer ?? '').slice(0, 240) })
    }
    if (rep === 0) results.push({ id: session.id, title: session.title, pass: turns.every(t => t.pass), turns })
  }
}
const sorted = [...latencies].sort((a, b) => a - b)
const pick = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
const summary = { base, today, sessions: results.length, passed: results.filter(s => s.pass).length, turns: results.flatMap(s => s.turns).length,
  turnsPassed: results.flatMap(s => s.turns).filter(t => t.pass).length, latencyMs: { n: sorted.length, mean: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length), p50: pick(0.5), p95: pick(0.95), max: sorted.at(-1) },
  repaired: results.flatMap(s => s.turns).filter(t => t.agent === 'REPAIR').length }
const stat = list => { const s = list.map(x => x.ms).sort((a, b) => a - b); return s.length ? { n: s.length, p50: s[s.length >> 1], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1) } : null }
summary.warm = { noLlm: stat(warm.filter(x => x.llm === 'none')), withLlm: stat(warm.filter(x => x.llm !== 'none')), llmCalls: warm.reduce((a, x) => a + (x.llm === 'none' ? 0 : x.llm.split(',').length), 0), turns: warm.length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const s of results) console.log(`${s.pass ? 'PASS' : 'FAIL'} ${s.id} ${s.title}${s.pass ? '' : '\n' + s.turns.filter(t => !t.pass).map(t => `   · ${t.q} → ${t.fails.join('; ')} | ${t.answer.slice(0, 100).replace(/\n/g, ' / ')}`).join('\n')}`)
console.log(JSON.stringify(summary))
