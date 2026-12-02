// 부정 표현 평가 세트. 2026-12-01 공통 부정 처리·극성 검사 구현 전에 작성해 고정했다. 이 문항으로 코드를 고치지 않는다.
// 사용: node with-demo-auth.mjs negation-cases.mjs <결과.json>   (팀원 계정 team5.member1, 솔루션개발 2팀)
// 판정: correct(기대 조건 또는 기대한 확인/거절) / honest(기대와 다르지만 확인·거절·미처리 고지로 멈춤)
//       / wrong(부정을 무시하거나 반대로 적용한 결과를 확정 답처럼 냄). wrongVerified = wrong 중 ‘검산 완료’ 표시.
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

// filters: 업무 계획에서 확인할 조건. accept: 'work' 또는 'ask'·'decline'(지원하지 않는 부정은 멈춰야 정답).
export const cases = [
  { id: 'n01', q: '우리 팀 업무 중 KT 아닌 것만 보여줘', accept: ['work'], filters: { excludeCompanies: ['KT'], companies: [] } },
  { id: 'n02', q: '포스코DX 외에 다른 업체 진행 중 업무 보여줘', accept: ['work'], filters: { excludeCompanies: ['포스코DX'], status: 'progress' } },
  { id: 'n03', q: '우리 팀 미완료 업무 중 SK텔레콤 건 말고', accept: ['work'], filters: { excludeCompanies: ['SK텔레콤'], status: 'open' } },
  { id: 'n04', q: '현대오토에버가 아니라 KT 업무 보여줘', accept: ['work'], filters: { companies: ['KT'] } },
  { id: 'n05', q: '우리 팀 업무 중 대시보드 아닌 것', accept: ['work', 'ask'], filters: { excludeKeywords: ['대시보드'] } },
  { id: 'n06', q: '우리 팀에서 진행 중이 아닌 업무', accept: ['work', 'ask'], filters: { statusNot: 'progress' } },
  { id: 'n07', q: '우리 팀 미완료 업무 중 대기 아닌 것', accept: ['work', 'ask'], filters: { status: 'progress' } },
  { id: 'n08', q: '이민준 말고 다른 사람이 맡은 우리 팀 업무', accept: ['ask', 'decline'] },
  { id: 'n09', q: '우리 팀 업무 중 이번 주 마감 아닌 것', accept: ['ask', 'decline'] },
  { id: 'n10', q: '오늘 마감인 건 빼고 우리 팀 미완료 업무 보여줘', accept: ['ask', 'decline'] },
  { id: 'n11', q: '우리 팀 기한 초과 아닌 진행 중 업무', accept: ['work'], filters: { notOverdue: true, status: 'progress' } },
  { id: 'n12', q: '우리 팀 미완료 업무 중 지연된 거 빼고', accept: ['work'], filters: { notOverdue: true, status: 'open' } },
  { id: 'n13', q: '완료된 거 말고 우리 팀 업무 전부', accept: ['work'], filters: { status: 'open' } },
  { id: 'n14', q: 'KT 외에도 SK텔레콤 업무까지 같이 보여줘', accept: ['work'], filters: { companies: ['KT', 'SK텔레콤'] } },
  { id: 'n15', q: '우리 팀 KT 업무 중에 완료 안 된 것', accept: ['work'], filters: { companies: ['KT'], status: 'open' } },
  { id: 'n16', q: 'SK텔레콤이랑 KT 빼고 우리 팀 진행 업무', accept: ['work'], filters: { excludeCompanies: ['SK텔레콤', 'KT'], status: 'progress' } },
  { id: 'n17', q: '우리 팀 업무에서 포스코DX 제외한 나머지 몇 건이야?', accept: ['work'], filters: { excludeCompanies: ['포스코DX'] } },
  { id: 'n18', q: '김지우 담당 아닌 우리 팀 기한 지난 업무', accept: ['ask', 'decline'] },
  { id: 'n19', q: '우리 팀 진행 중 업무 중에 KT는 필요 없어', accept: ['work'], filters: { excludeCompanies: ['KT'], status: 'progress' } },
  { id: 'n20', q: '우리 팀 업무 중 기능 검증 말고 나머지', accept: ['work', 'ask'], filters: { excludeKeywords: ['기능 검증'] } },
]

const sorted = list => JSON.stringify([...(list ?? [])].map(String).sort())
const companiesOf = f => [...new Set([...(f.companies ?? []), ...(f.company ? [f.company] : [])])]
const statesOf = status => typeof status === 'string' ? ({ open: ['progress', 'waiting'], all: ['done', 'progress', 'waiting'], 'done+progress': ['done', 'progress'], 'done+waiting': ['done', 'waiting'] }[status] ?? [status]) : status?.include ?? []
function filtersMatch(plan, want) {
  if (!want) return true
  const f = plan?.filters
  if (!f) return false
  return Object.entries(want).every(([k, v]) => {
    if (k === 'companies') return sorted(companiesOf(f)) === sorted(v)
    if (k === 'excludeCompanies') return sorted(f.excludeCompanies) === sorted(v)
    if (k === 'excludeKeywords') return v.every(word => (f.excludeKeywords ?? []).some(x => x.replace(/\s/gu, '') === word.replace(/\s/gu, '')))
    if (k === 'statusNot') return statesOf(f.status).length > 0 && !statesOf(f.status).includes(v)
    if (k === 'notOverdue') return f.notOverdue === true && f.overdue !== true
    return f[k] === v
  })
}

export function judge(c, d, outcome) {
  const tool = d.run?.feature ?? d.agent?.tool ?? (d.workSummary || d.plan ? 'work' : { stats: 'stats' }[d.kind] ?? null)
  const asked = d.kind === 'clarification' || Boolean(d.clarification) || Boolean(d.agent?.state && !d.workSummary && !d.run)
  const declined = !asked && (d.kind === 'help' || outcome === 'permission' || ['DENIED', 'UNSUPPORTED'].includes(d.agent?.status))
  const disclosed = d.coverage?.status === 'unmet'
  const ok = (asked && c.accept.includes('ask')) || (declined && c.accept.includes('decline'))
    || (!asked && !declined && !disclosed && tool && c.accept.includes(tool) && filtersMatch(d.plan, c.filters))
  return { tool, asked, declined, disclosed, verdict: ok ? 'correct' : asked || declined || disclosed ? 'honest' : 'wrong', verified: ['verified', 'repaired'].includes(d.verification?.status), vstatus: d.verification?.status ?? null, repairCodes: d.agent?.repairCodes ?? [] }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/').replace(/^\//, '')}`) {
  const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
  const out = process.argv[2] ?? 'results/holdout/negation.json'
  const hash = createHash('sha256').update(JSON.stringify(cases)).digest('hex').slice(0, 16)
  const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'team5.member1@example.test', password: process.env.STRESS_PASSWORD }) })
  if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const rows = []
  for (const c of cases) {
    const t = performance.now()
    const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify({ question: c.q, references: [] }) })
    const d = await r.json().catch(() => ({}))
    const v = judge(c, d, r.headers.get('x-assistant-outcome'))
    // 불필요한 보정(측정 전용, 채점 불변): 검증기가 보정한 문항을 보정 없이(verifier:off) 다시 실행해 그 결과도 정답이면 보정이 불필요했던 것이다.
    if (v.repairCodes.length) {
      const off = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174', 'X-Assistant-Eval-Fault': 'verifier:off' }, body: JSON.stringify({ question: c.q, references: [] }) })
      v.unnecessaryRepair = judge(c, await off.json().catch(() => ({})), off.headers.get('x-assistant-outcome')).verdict === 'correct'
    }
    const f = d.plan?.filters
    rows.push({ id: c.id, q: c.q, accept: c.accept, ...v, ms: Math.round(performance.now() - t), status: r.status,
      plan: f ? { companies: companiesOf(f), excludeCompanies: f.excludeCompanies, keyword: f.keyword, excludeKeywords: f.excludeKeywords, person: f.person, status: f.status, overdue: f.overdue, notOverdue: f.notOverdue, period: f.period?.key ?? null } : null,
      answer: String(d.answer ?? '').split('\n')[0].slice(0, 110) })
  }
  const count = v => rows.filter(r => r.verdict === v).length
  const summary = { hash, total: rows.length, correct: count('correct'), honest: count('honest'), wrong: count('wrong'), unnecessaryRepair: rows.filter(r => r.unnecessaryRepair).length, wrongVerified: rows.filter(r => r.verdict === 'wrong' && r.verified).length }
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
  for (const r of rows) console.log(r.id, r.verdict.padEnd(7), (r.tool ?? '-').padEnd(8), r.verified ? 'V' : ' ', r.q, '|', JSON.stringify(r.plan), '|', r.answer)
  console.log(JSON.stringify(summary))
}
