// P0-CONTEXT-REF-01(2026-12-02): 직전 결과 참조(F05)와 조건 해제 후속의 문맥 평가. 브라우저와 같은 방식으로 context·references(상위 5개)를 이어 보낸다.
// 기대값: 평가자가 정한 업무 조건의 독립 SQL(sql.mjs, SELECT 전용). 매 턴 전체 건수와 업무 ID 집합(첫 페이지는 부분집합)을 대조한다.
// 사용: node with-demo-auth.mjs context-cases.mjs <결과.json>
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sql } from './sql.mjs'
import { CO1, CO2, T, accountLabel, email, noTeam, swapCompanies } from './account.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const [outFile = 'results/context-20261202/context-cases.json'] = process.argv.slice(2)
if (noTeam) { console.log(JSON.stringify({ account: accountLabel, skipped: '소속 팀이 없어 ‘우리 팀’ 문맥 평가를 적용할 수 없음' })); process.exit(0) }
const team = `w.personal_owner_id IS NULL AND w.team_id=${T}`
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE ${team} AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const company = name => `REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name}'`
const OPEN = "w.status<>'DONE'", WAIT = "w.status='WAITING'"
// 재현용: 등록돼 있지만 이 팀 업무에는 없는 업체(첫 턴이 업체 확인 질문으로 끝나게 한다). 이름은 독립 SQL로 고른다.
const foreign = noTeam ? null : sql(`SELECT TOP 1 REPLACE(company,N' ',N'') AS c FROM team_work WHERE company IS NOT NULL AND personal_owner_id IS NULL AND team_id<>${T}
  AND REPLACE(company,N' ',N'') NOT IN (SELECT REPLACE(ISNULL(company,N''),N' ',N'') FROM team_work WHERE team_id=${T}) ORDER BY REPLACE(company,N' ',N'')`)[0]?.c
const sets = { ktOpen: ids(`${OPEN} AND ${company(CO1)}`), poscoOpen: ids(`${OPEN} AND ${company(CO2)}`), poscoWait: ids(`${WAIT} AND ${company(CO2)}`),
  wait: ids(WAIT), open: ids(OPEN) }
sets.foreignWait = foreign ? ids(`${WAIT} AND ${company(foreign)}`) : []

// turn.expect: { set?(기대 ID 집합 이름), clarify?, notAnswer?, answer? }
const sessions = [
  { id: 'F01-F05', kind: 'fixed', turns: [
    { q: '우리 팀 KT 미완료 업무 알려줘', expect: { set: 'ktOpen' } },
    { q: '포스코DX는?', expect: { set: 'poscoOpen' } },
    { q: '그중 대기는?', expect: { set: 'poscoWait' } },
    { q: '업체 조건 빼고 우리 팀 대기 업무 보여줘', expect: { set: 'wait', notAnswer: /반영하지 못했습니다/u } },
    { q: '방금 찾은 업무 원문 전부 보여줘', expect: { set: 'wait' } }] },
  { id: 'P01', kind: 'new', turns: [{ q: '우리 팀 대기 업무 보여줘', expect: { set: 'wait' } }, { q: '아까 조회한 거 다 보여줘', expect: { set: 'wait' } }] },
  { id: 'P02', kind: 'new', turns: [{ q: '우리 팀 KT 미완료 업무 알려줘', expect: { set: 'ktOpen' } }, { q: '그 업무들 전부 보여줘', expect: { set: 'ktOpen' } }] },
  { id: 'P03', kind: 'new', turns: [{ q: '우리 팀 미완료 업무 몇 건이야?', expect: { set: 'open' } }, { q: '위에서 찾은 업무 원문 다 열어줘', expect: { set: 'open' } }] },
  { id: 'P04', kind: 'new', title: '빈 집합도 유효한 참조', turns: [{ q: '우리 팀 포스코DX 대기 업무 보여줘', expect: { set: 'poscoWait' } },
    { q: '방금 찾은 업무 원문 전부 보여줘', expect: { set: 'poscoWait', answer: /0건/u } }] },
  { id: 'P06', kind: 'new', title: '0건 뒤 참조는 0건 집합(이전 턴 링크 오인 없음)', turns: [{ q: '우리 팀 포스코DX 미완료 업무 알려줘', expect: { set: 'poscoOpen' } },
    { q: '그중 대기는?', expect: { set: 'poscoWait' } }, { q: '방금 찾은 업무 원문 전부 보여줘', expect: { set: 'poscoWait', notAnswer: /조회되지 않습니다/u } }] },
  // 재현(2026-12-02, 다른 팀 계정 평가 P04): 확인 질문으로 끝난 턴 뒤의 직전 결과 참조는 다시 조회하지 않고 되묻는다.
  { id: 'P07', kind: 'regression', title: '확인 질문 뒤 직전 결과 참조', turns: [{ q: '우리 팀 가나다상사 대기 업무 보여줘', keep: true, expect: { clarify: true, answer: /가나다상사/u } },
    { q: '방금 찾은 업무 원문 전부 보여줘', expect: { clarify: true } }] },
  // 등록 업체지만 이 팀 업무에는 없는 업체: 업체 필드 조건으로 0건(확인 질문이 아님). 2026-12-02 업체 필드 분리 뒤 기대.
  { id: 'P08', kind: 'regression', title: '다른 팀에만 있는 등록 업체는 업체 조건 0건', turns: [{ q: `우리 팀 ${foreign} 대기 업무 보여줘`, keep: true, expect: { set: 'foreignWait' } }] },
  { id: 'P05', kind: 'new', title: '직전 결과 없음 → 넓은 조회 대신 확인', turns: [{ q: '방금 찾은 업무 원문 전부 보여줘', expect: { clarify: true } }] },
  { id: 'R01', kind: 'regression', title: '조건이 섞인 후속은 기존 병합', turns: [{ q: '우리 팀 미완료 업무 알려줘', expect: { set: 'open' } }, { q: '그중 대기만 보여줘', expect: { set: 'wait' } }] },
  { id: 'R02', kind: 'regression', title: '단일 대상 참조(그 업무 마감일)는 기존 경로', turns: [{ q: '우리 팀 KT 미완료 업무 알려줘', expect: { set: 'ktOpen' } },
    { q: '그 업무 마감일 알려줘', expect: { answer: /마감/u } }] },
]
for (const s of sessions) for (const turn of s.turns) if (!turn.keep) turn.q = swapCompanies(turn.q)

const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) { console.error('login failed', login.status); process.exit(2) }
const cookie = login.headers.get('set-cookie').split(';')[0]
const idOf = route => Number(String(route ?? '').match(/work\/(\d+)/u)?.[1])
const results = []
for (const s of sessions) {
  let state = { context: null, references: [], clarification: null, lastResult: null }
  const turns = []
  for (const t of s.turns) {
    const body = { question: t.q, references: state.references, ...(state.lastResult && { lastResult: state.lastResult }), ...(state.context && { context: state.context }), ...(state.clarification && { clarification: state.clarification }) }
    const began = performance.now()
    const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://localhost:15174' }, body: JSON.stringify(body) })
    const ms = Math.round(performance.now() - began)
    const d = await r.json().catch(() => ({}))
    const routes = d.workSummary?.referenceRoutes ?? (d.sources ?? []).slice(0, 5).map(x => x.route)
    // 화면(WorkAssistant.tsx)과 같은 규칙: 업무 조회 결과는 0건이어도 참조를 갱신한다.
    // 직전 결과 건수(lastResult)는 직전 답이 실제 업무 조회 결과일 때만 남긴다(화면과 같은 규칙).
    state = { context: d.context ?? state.context, references: routes.length || d.workSummary ? routes : state.references, clarification: d.clarification ?? null,
      lastResult: d.workSummary ? { total: d.workSummary.total } : (d.sources ?? []).length && d.kind !== 'clarification' && !d.clarification ? state.lastResult : null }
    const e = t.expect, fails = []
    const shown = (d.sources ?? []).map(x => idOf(x.route)).filter(Number.isFinite)
    if (r.status !== 200) fails.push('HTTP ' + r.status)
    if (e.set) {
      const want = sets[e.set]
      if (d.workSummary?.total !== want.length) fails.push(`total ${d.workSummary?.total ?? '-'} ≠ SQL ${want.length}`)
      const outside = shown.filter(id => !want.includes(id))
      if (outside.length) fails.push(`표시 ID ${outside.join(',')} ∉ 기대 집합`)
      if (want.length <= 10 && shown.length !== want.length && d.presentation !== 'count') fails.push(`표시 ${shown.length}건 ≠ 기대 ${want.length}건`)
    }
    const clarify = Boolean(d.clarification) || d.kind === 'clarification'
    if (e.clarify != null && clarify !== e.clarify) fails.push(`clarify ${clarify} ≠ ${e.clarify}`)
    if (e.clarify && d.workSummary?.total != null) fails.push(`확인 대신 ${d.workSummary.total}건 조회`)
    if (e.clarify && d.workSummary && ['verified', 'repaired'].includes(d.verification?.status)) fails.push('틀린 결과에 검산 완료 표시')
    if (e.answer && !e.answer.test(d.answer ?? '')) fails.push(`answer !~ ${e.answer}`)
    if (e.notAnswer && e.notAnswer.test(d.answer ?? '')) fails.push(`answer ~ ${e.notAnswer}`)
    if (['verified', 'repaired'].includes(d.verification?.status) && fails.some(f => /^total|표시 ID/u.test(f))) fails.push('틀린 결과에 검산 완료 표시')
    turns.push({ q: t.q, pass: !fails.length, fails, ms, engine: r.headers.get('x-assistant-engine'), total: d.workSummary?.total ?? null, shownIds: shown,
      verification: d.verification?.status ?? null, answer: String(d.answer ?? '').slice(0, 200) })
  }
  results.push({ id: s.id, kind: s.kind, title: s.title ?? null, pass: turns.every(x => x.pass), turns })
}
const by = kind => { const list = results.filter(x => x.kind === kind); return `${list.filter(x => x.pass).length}/${list.length}` }
const all = results.flatMap(x => x.turns)
const summary = { base, account: accountLabel, expectedSets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length])),
  sessions: `${results.filter(x => x.pass).length}/${results.length}`, fixed: by('fixed'), new: by('new'), regression: by('regression'),
  turns: `${all.filter(x => x.pass).length}/${all.length}`, falseVerified: all.filter(x => x.fails.includes('틀린 결과에 검산 완료 표시')).length }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify({ summary, results }, null, 1))
for (const s of results) console.log(`${s.pass ? 'PASS' : 'FAIL'} ${s.id} [${s.kind}]${s.pass ? '' : '\n' + s.turns.filter(x => !x.pass).map(x => `   · ${x.q} → ${x.fails.join('; ')} | ${x.answer.slice(0, 90).replace(/\n/gu, ' / ')}`).join('\n')}`)
console.log(JSON.stringify(summary))
