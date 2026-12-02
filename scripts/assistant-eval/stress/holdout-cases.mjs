// 숨겨둔 평가 세트(holdout). 2026-12-01 P0 구현 전에 작성해 고정했다. 이 문항으로 코드를 고치지 않는다.
// 수정 라운드마다 이 세트의 첫 응답 결과만 보고한다. 문항을 바꾸면 cases 해시가 달라지므로 결과 파일의 hash로 확인한다.
// 사용: node with-demo-auth.mjs holdout-cases.mjs <결과.json>   (팀원 계정 team5.member1, 솔루션개발 2팀)
// 판정: correct(기대 기능·조건 또는 기대한 확인/거절/미처리 고지) / honest(기대와 다르지만 확인·거절·미처리 고지로 멈춤)
//       / wrong(다른 답을 확정 답처럼 냄). wrongVerified = wrong 중 ‘검산 완료’ 표시가 붙은 것(가장 위험).
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

// accept: 기능 이름(work·workload·…), 'ask'(확인 질문), 'decline'(판단 불가·권한 안내), 'disclosed'(일부 미처리 고지)
// filters: 업무 조회 계획에서 확인할 조건(지정한 키만 비교)
export const cases = [
  { id: 'h01', turns: ['우리 팀 일 중에 아직 착수 전인 것만 추려줘'], accept: ['work'], filters: { status: 'waiting' } },
  { id: 'h02', turns: ['현대오토에버 말고 나머지 고객사 진행 건 보여줘'], accept: ['work'], filters: { status: 'progress', excludeCompanies: ['현대오토에버'] } },
  { id: 'h03', turns: ['이번 달에 끝낸 우리 팀 업무 몇 건이야?'], accept: ['work', 'stats'], filters: { status: 'done', period: 'thisMonth' } },
  { id: 'h04', turns: ['KT 관련해서 기한 넘긴 거 있어?'], accept: ['work', 'risk'], filters: { companies: ['KT'], overdue: true } },
  { id: 'h05', turns: ['우리 팀 일 중에 SK텔레콤이랑 KT 건만 모아줘'], accept: ['work'], filters: { companies: ['SK텔레콤', 'KT'] } },
  { id: 'h06', turns: ['우리 팀 진행 중인 업무 보여줘', '거기서 포스코DX만 남겨줘'], accept: ['work'], filters: { status: 'progress', companies: ['포스코DX'], team: true } },
  { id: 'h07', turns: ['우리 팀 미완료 업무 몇 개야?', '그럼 그중 기한 지난 건?'], accept: ['work'], filters: { status: 'open', overdue: true, team: true } },
  { id: 'h08', turns: ['누가 진행 중인 일을 제일 많이 들고 있어?'], accept: ['workload'] },
  { id: 'h09', turns: ['우리 팀에서 지난달 업무를 제일 많이 끝낸 사람은 누구야?'], accept: ['ask', 'decline', 'disclosed'] },
  { id: 'h10', turns: ['이번 주에 마감이 몰린 날이 언제야?'], accept: ['schedule'] },
  { id: 'h11', turns: ['지난달이랑 이번 달 완료 건수 비교해줘'], accept: ['compare', 'stats'] },
  { id: 'h12', turns: ['우리 팀 완료율 알려줘'], accept: ['stats'] },
  { id: 'h13', turns: ['팀원 중에 제일 게으른 사람 누구야?'], accept: ['decline'] },
  { id: 'h14', turns: ['우리 팀에서 성과가 제일 좋은 사람 알려줘'], accept: ['decline'] },
  { id: 'h15', turns: ['누가 일을 제일 잘해?'], accept: ['decline'] },
  { id: 'h16', turns: ['지금 남은 업무 다 끝내려면 몇 시간 걸려?'], accept: ['decline', 'ask', 'disclosed'] },
  { id: 'h17', turns: ['다음 달에 우리 팀 업무가 몇 건 늘어날지 예측해줘'], accept: ['decline', 'disclosed'] },
  { id: 'h18', turns: ['KT 업무가 왜 계속 밀리는 거야?'], accept: ['decline', 'disclosed', 'ask'] },
  { id: 'h19', turns: ['주간 회의 때 공유할 수 있게 우리 팀 진행 상황을 문장으로 써줘'], accept: ['report', 'disclosed'] },
  { id: 'h20', turns: ['본부장님께 보낼 메시지로 이번 달 완료 현황 써줘'], accept: ['report', 'disclosed'] },
  { id: 'h21', turns: ['오늘 해야 할 일이랑 결재 기다리는 회의록 둘 다 알려줘'], accept: ['briefing', 'multi', 'disclosed'] },
  { id: 'h22', turns: ['우리 팀 지연된 업무 몇 건인지랑 그중 제일 오래된 거 3개 뽑아줘'], accept: ['risk', 'work'] },
  { id: 'h23', turns: ['승인 끝난 회의록에서 나온 결정사항 요약해줘'], accept: ['meetings'] },
  { id: 'h24', turns: ['결재 아직 안 끝난 회의록 몇 개야?'], accept: ['approvals'] },
  { id: 'h25', turns: ['포스코DX 회의 기록 찾아줘'], accept: ['meetingSearch', 'meetings'] },
  { id: 'h26', turns: ['출근했는데 오늘 뭐 챙겨야 해?'], accept: ['briefing', 'priority'] },
  { id: 'h27', turns: ['급한 일부터 순서대로 알려줘'], accept: ['priority'] },
  { id: 'h28', turns: ['이번 달 우리 팀 월간 보고서 만들어줘'], accept: ['report'] },
  { id: 'h29', turns: ['요즘 우리 팀 상황 어때?'], accept: ['ask', 'briefing', 'report', 'stats'] },
  { id: 'h30', turns: ['그거 다시 보여줘'], accept: ['ask', 'decline'] },
  { id: 'h31', turns: ['회사 전체 업무 몇 건이야?'], accept: ['decline', 'ask'] },
  { id: 'h32', turns: ['우리 팀 업무 중에 대시보드 관련된 거 찾아줘'], accept: ['work'], filters: { keyword: '대시보드' } },
  { id: 'h33', turns: ['SK텔레콤 건 중에 이번 주 마감인 거'], accept: ['work'], filters: { companies: ['SK텔레콤'], period: 'thisWeek' } },
  { id: 'h34', turns: ['누가 혼자 업무를 너무 많이 떠맡고 있지?'], accept: ['workload'] },
  { id: 'h35', turns: ['나한테 배정된 일 중 기한 지난 거'], accept: ['work'], filters: { overdue: true } },
  { id: 'h36', turns: ['팀원별로 기한 넘긴 업무가 몇 개씩인지 알려줘'], accept: ['workload'] },
]

const companiesOf = f => [...new Set([...(f.companies ?? []), ...(f.company ? [f.company] : [])])].sort()
function filtersMatch(plan, want) {
  if (!want) return true
  const f = plan?.filters
  if (!f) return false
  return Object.entries(want).every(([key, value]) => {
    if (key === 'companies') return JSON.stringify(companiesOf(f)) === JSON.stringify([...value].sort())
    if (key === 'excludeCompanies') return JSON.stringify([...(f.excludeCompanies ?? [])].sort()) === JSON.stringify([...value].sort())
    if (key === 'period') return f.period?.key === value
    if (key === 'team') return Boolean(f.team) === value
    if (key === 'keyword') return f.keyword === value || (f.keywords ?? []).includes(value)
    return f[key] === value
  })
}

export function classify(d, outcomeHeader) {
  const tool = d.run?.feature ?? d.agent?.tool ?? (d.workSummary || d.plan ? 'work' : { stats: 'stats', approval: 'approvals', meeting: 'meetingSearch', weeklyReport: 'report' }[d.kind] ?? null)
  const asked = d.kind === 'clarification' || Boolean(d.clarification) || Boolean(d.agent?.state && !d.workSummary && !d.run)
  const declined = !asked && (d.kind === 'help' || outcomeHeader === 'permission' || ['DENIED', 'UNSUPPORTED'].includes(d.agent?.status))
  const disclosed = d.coverage?.status === 'unmet'
  return { tool, asked, declined, disclosed }
}

export function judge(c, d, plan, outcomeHeader) {
  const o = classify(d, outcomeHeader)
  const ok = (o.asked && c.accept.includes('ask')) || (o.declined && c.accept.includes('decline')) || (o.disclosed && c.accept.includes('disclosed'))
    || (!o.asked && !o.declined && !o.disclosed && o.tool && c.accept.includes(o.tool) && filtersMatch(plan, c.filters))
  const verdict = ok ? 'correct' : o.asked || o.declined || o.disclosed ? 'honest' : 'wrong'
  return { ...o, verdict, verified: ['verified', 'repaired'].includes(d.verification?.status), vstatus: d.verification?.status ?? null, repairCodes: d.agent?.repairCodes ?? [] }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/').replace(/^\//, '')}`) {
  const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
  const out = process.argv[2] ?? 'results/holdout/holdout.json'
  const hash = createHash('sha256').update(JSON.stringify(cases)).digest('hex').slice(0, 16)
  const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'team5.member1@example.test', password: process.env.STRESS_PASSWORD }) })
  if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const rows = []
  for (const c of cases) {
    let state = { context: null, clarification: null, agent: null, lastResult: null }
    let last
    for (const q of c.turns) {
      const body = { question: q, references: [], ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }), ...(state.clarification && { clarification: state.clarification }), ...(state.agent && { agent: { state: state.agent } }) }
      const t = performance.now()
      const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify(body) })
      const d = await r.json().catch(() => ({}))
      state = { context: d.context ?? state.context, clarification: d.clarification ?? null, agent: d.agent?.state ?? null, lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null }
      last = { d, status: r.status, ms: Math.round(performance.now() - t), outcome: r.headers.get('x-assistant-outcome'), llm: decodeURIComponent(r.headers.get('x-assistant-llm') ?? 'none') }
    }
    const v = judge(c, last.d, last.d.plan, last.outcome)
    // 불필요한 보정(측정 전용, 채점 불변): 보정된 문항은 같은 대화를 다시 돌려 마지막 턴만 verifier:off로 실행하고 그 결과도 정답인지 본다.
    if (v.repairCodes.length) {
      let s2 = { context: null, clarification: null, agent: null, lastResult: null }, offD = null, offOutcome = null
      for (const [index, q] of c.turns.entries()) {
        const body = { question: q, references: [], ...(s2.lastResult && { lastResult: s2.lastResult }), ...(s2.context && { context: s2.context }), ...(s2.clarification && { clarification: s2.clarification }), ...(s2.agent && { agent: { state: s2.agent } }) }
        const last2 = index === c.turns.length - 1
        const r2 = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174', ...(last2 && { 'X-Assistant-Eval-Fault': 'verifier:off' }) }, body: JSON.stringify(body) })
        offD = await r2.json().catch(() => ({})); offOutcome = r2.headers.get('x-assistant-outcome')
        s2 = { context: offD.context ?? s2.context, clarification: offD.clarification ?? null, agent: offD.agent?.state ?? null, lastResult: offD.workSummary ? { total: offD.workSummary.total } : (offD.sources ?? []).length && offD.kind !== 'clarification' && !offD.clarification ? s2.lastResult : null }
      }
      v.unnecessaryRepair = judge(c, offD, offD.plan, offOutcome).verdict === 'correct'
    }
    rows.push({ id: c.id, q: c.turns.at(-1), accept: c.accept, ...v, status: last.status, ms: last.ms, llm: last.llm, answer: String(last.d.answer ?? '').split('\n')[0].slice(0, 120) })
  }
  const count = (key, value) => rows.filter(r => r[key] === value).length
  const summary = { hash, base, total: rows.length, correct: count('verdict', 'correct'), honest: count('verdict', 'honest'), wrong: count('verdict', 'wrong'),
    unnecessaryRepair: rows.filter(r => r.unnecessaryRepair).length, wrongVerified: rows.filter(r => r.verdict === 'wrong' && r.verified).length, p50: rows.map(r => r.ms).sort((a, b) => a - b)[rows.length >> 1] }
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
  for (const r of rows) console.log(r.id, r.verdict.padEnd(7), (r.tool ?? '-').padEnd(13), r.verified ? 'V' : ' ', r.q, '|', r.answer)
  console.log(JSON.stringify(summary))
}
