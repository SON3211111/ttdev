// 오프라인 채점기 v2(2026-12-04): 모델 출력(요청 JSON)을 실제 서버 코드(workPlanFromRequest·meetingPlanFromRequest)로 최종 조회 조건으로 바꾼 뒤
// 정답과 비교한다(질문 이해 + 서버 정의 적용 결과). 백엔드·DB 없이 Ollama에 바로 묻는다.
// 세트: persona(48, 정답은 사람이 criteria를 구조화), e2e(40, llm-basic-e2e.mjs의 기대 조건), blind(Codex가 쓴 맹검 질문, 정답 정리 뒤)
// 사용: node score.mjs <모델> [few|zero] [persona,e2e,blind]
//   few = 지금 서버 프롬프트(예시 23개), zero = 시스템+질문만(파인튜닝 모델은 이렇게 학습했다)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { planMessages, planSchemaFor, workPlanFromRequest, meetingPlanFromRequest } from '../../../../backend-next/team/assistant-llm-path.mjs'
import { validateQueryPlan } from '../../../../backend-next/team/assistant-query-plan.mjs'
import { GOLD, BASE } from './sets/persona.mjs'

const [model = 'qwen2.5:3b', mode = 'few', setArg = 'persona,e2e'] = process.argv.slice(2)
const sets = new Set(setArg.split(','))
const today = '2026-12-04', viewerName = '한지민'
const COMPANIES = ['CJ제일제당', 'HD현대중공업', 'KT', 'LGCNS', 'LG디스플레이', 'LG에너지솔루션', 'LG화학', 'SK텔레콤', 'SK하이닉스', '가온테크', '기아', '네이버', '대한항공', '두산에너빌리티', '롯데케미칼',
  '삼성SDI', '삼성SDS', '삼성바이오로직스', '삼성전자', '셀트리온', '신한은행', '카카오', '포스코', '포스코DX', '한국전력공사', '한국항공우주산업', '한빛상사', '한화에어로스페이스', '현대오토에버', '현대자동차']
const PEOPLE = ['정하늘', '윤서진', '김지우', '이민준', '박서연', '최현우', '손정익', '관리자', '강도윤', '한지민', '오세훈', '서유나', '문태오', '배수아']

const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = shift(today, -wd)
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
const [Y, M] = today.split('-').map(Number)
const R = { today: [today, today], tomorrow: [shift(today, 1), shift(today, 1)], this_week: [mon, shift(mon, 6)], last_week: [shift(mon, -7), shift(mon, -1)], next_week: [shift(mon, 7), shift(mon, 13)],
  this_month: [`${today.slice(0, 7)}-01`, monthEnd(Y, M)], last_month: [new Date(Date.UTC(Y, M - 2, 1)).toISOString().slice(0, 10), monthEnd(Y, M - 1)] }
const next = n => [today, shift(today, n)]
const tokenKey = { this_week: 'thisWeek', last_week: 'lastWeek', next_week: 'nextWeek', this_month: 'thisMonth', last_month: 'lastMonth', today: 'today', tomorrow: 'tomorrow' }

// ── 정답을 한 형식으로: { kind, scope, person, status, overdue, companies, exclude, keyword, period:[from,to]|null, field, approval } ──
function fromToken(r, prevPeriod) {
  if (r.action !== 'work') return r.action === 'meeting_count' ? { kind: 'meeting', approval: r.approval && r.approval !== 'any' ? r.approval : undefined, period: r.period && r.period !== 'none' ? R[r.period] : undefined } : { kind: r.action }
  const period = r.period_range ? r.period_range : r.period === 'none' ? null : r.period === 'previous' ? prevPeriod : r.period === 'next_days' ? next(r.days) : R[r.period]
  return { kind: 'work', scope: r.scope === 'self' ? 'self' : r.person ? 'person' : r.scope, person: r.person || undefined, status: r.status, overdue: r.overdue,
    companies: r.include_companies, exclude: r.exclude_companies, keyword: r.keyword || undefined, period, field: period ? (r.status === 'done' && r.date_field === 'overlap' ? 'completed' : r.date_field) : undefined }
}
function fromE2E(e) {
  if (e.kind === 'multi') return [fromE2E({ kind: 'work', ...e.work }), fromE2E({ kind: 'meeting', ...e.meeting })].flat()
  if (e.kind === 'denied') return [{ kind: 'work', scope: 'company' }]
  if (e.kind === 'meeting') return [{ kind: 'meeting', approval: e.approval, period: e.period }]
  if (e.kind !== 'work') return [{ kind: e.kind }]
  return [{ kind: 'work', scope: e.scope ?? 'my_team', status: e.status ?? 'all', overdue: e.overdue, companies: e.companies ?? [], exclude: e.exclude ?? [], keyword: e.keyword, period: e.period ?? null, field: e.period ? e.field ?? 'overlap' : undefined }]
}

// ── 모델 출력 → 서버 코드 → 같은 형식 ──
function planned(req, { question, shown }) {
  if (req.action === 'work') {
    try {
      const plan = validateQueryPlan(workPlanFromRequest(req, { question, today, viewerName, companies: COMPANIES, context: serverContext(shown), people: PEOPLE }))
      const f = plan.filters
      return { kind: 'work', scope: plan.scope === 'company' ? 'company' : f.person === viewerName ? 'self' : f.person ? 'person' : 'my_team', person: f.person && f.person !== viewerName ? f.person : undefined,
        status: f.status, overdue: Boolean(f.overdue), companies: f.companies ?? [], exclude: f.excludeCompanies ?? [], keyword: f.keyword ?? undefined,
        period: f.period ? [f.period.start ?? null, f.period.end] : null, field: f.period?.field }
    } catch (error) { return { kind: 'ask', note: error.message } }
  }
  if (req.action === 'meeting_count') {
    try {
      const plan = validateQueryPlan(meetingPlanFromRequest(req, { today, context: serverContext(shown), question }))
      return { kind: 'meeting', approval: plan.filters.approvalStatus ? plan.filters.approvalStatus.toUpperCase() : undefined, period: plan.filters.period ? [plan.filters.period.start, plan.filters.period.end] : undefined }
    } catch (error) { return { kind: 'ask', note: error.message } }
  }
  return { kind: req.action }
}
function serverContext(c) {
  if (!c) return null
  return { team: '우리팀', name: c.scope === 'self' ? viewerName : c.person || null, status: c.status, overdue: c.overdue, companies: c.include_companies, excludeCompanies: c.exclude_companies,
    keyword: c.keyword || null, period: c.period !== 'none' ? tokenKey[c.period] : null, dateField: c.date_field }
}

const sameSet = (a = [], b = []) => a.length === b.length && a.every(x => b.includes(x))
function same(got, want) {
  if (got.kind !== want.kind) return false
  if (want.kind === 'meeting') return (!want.approval || want.approval === got.approval) && (!want.period || JSON.stringify(want.period) === JSON.stringify(got.period))
  if (want.kind !== 'work') return true
  const status = want.overdue && ['all', 'done'].includes(want.status ?? 'all') ? 'open' : want.status ?? 'all'
  return got.scope === (want.scope ?? 'my_team') && (want.scope !== 'person' || got.person === want.person) && got.status === status && Boolean(got.overdue) === Boolean(want.overdue)
    && sameSet(got.companies, want.companies) && sameSet(got.exclude, want.exclude) && (got.keyword ?? null) === (want.keyword ?? null)
    && JSON.stringify(got.period ?? null) === JSON.stringify(want.period ?? null) && (!want.period || got.field === want.field)
}
const matchAll = (gots, wants) => gots.length === wants.length && wants.every(want => gots.some(got => same(got, want)))

async function ask(question, shown) {
  const messages = planMessages(question, { companies: COMPANIES, context: shown, people: PEOPLE })
  const sent = mode === 'zero' ? [messages[0], messages.at(-1)] : messages
  const t = Date.now()
  const r = await fetch(`${process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'}/api/chat`, { method: 'POST', body: JSON.stringify({ model, messages: sent, stream: false, format: planSchemaFor({ hasContext: Boolean(shown) }),
    options: { temperature: 0, seed: 1, num_ctx: 8192 }, keep_alive: '30m' }), signal: AbortSignal.timeout(600000) })
  const d = await r.json()
  let requests = []
  try { requests = JSON.parse(d.message?.content ?? '').requests ?? [] } catch {}
  return { requests, ms: Date.now() - t }
}

// ── 세트 구성: [{ set, id, turns: [{ q, shown, accept: [[정답...]...] }] }] ──
const cases = []
function chain(set, id, steps) {
  {
    let shown = null, prevPeriod = null
    const turns = []
    for (const step of steps) {
      turns.push({ q: step.q, shown, accept: step.accept.map(cand => cand.map(r => fromToken({ ...BASE, ...r }, prevPeriod))) })
      const first = { ...BASE, ...step.accept[0][0] }
      if (first.action === 'work') {
        const resolved = first.period === 'previous' ? shown?.period ?? 'none' : first.period
        prevPeriod = fromToken({ ...first, period: resolved }).period
        shown = { ...BASE, ...first, period: resolved, status_text: '', period_text: '', output: 'list', clarify: '' }
      } else { shown = null; prevPeriod = null }
    }
    cases.push({ set, id, turns })
  }
}
if (sets.has('persona')) for (const [id, ...steps] of GOLD) chain('persona', id, steps)
if (sets.has('e2e')) {
  const SETUP = { '우리 팀 KT 관련 미완료 업무 보여줘': { include_companies: ['KT'], status: 'open' }, '우리 팀 네이버 관련 미완료 업무 보여줘': { include_companies: ['네이버'], status: 'open' },
    '우리 팀 셀트리온 완료 업무 보여줘': { include_companies: ['셀트리온'], status: 'done' }, '우리 팀 미완료 업무 보여줘': { status: 'open' } }
  const list = new Function('R', 'next', 'today', 'shift', 'SETUP_KT', `return ${readFileSync(new URL('./sets/e2e-cases.txt', import.meta.url), 'utf8')}`)(R, next, today, shift, '우리 팀 KT 관련 미완료 업무 보여줘')
  for (const [id, q, e, setup] of list) {
    const shown = setup ? { ...BASE, ...SETUP[setup], status_text: '', period_text: '', output: 'list', clarify: '' } : null
    cases.push({ set: 'e2e', id, turns: [{ q, shown, accept: [fromE2E(e)] }] })
  }
}
if (sets.has('blind')) {
  for (const part of ['gold-1.json', 'gold-2.json']) {
    const file = new URL('./blind/' + part, import.meta.url)
    if (!existsSync(file)) continue
    for (const c of JSON.parse(readFileSync(file, 'utf8'))) chain('blind', c.id, c.turns)
  }
}

if (process.env.DRY) { console.log(Object.entries(cases.reduce((m, c) => ({ ...m, [c.set]: (m[c.set] ?? 0) + 1 }), {})), cases.reduce((s, c) => s + c.turns.length, 0), "turns"); process.exit(0) }
const rows = [], tally = {}
for (const c of cases) {
  let allOk = true
  for (const turn of c.turns) {
    const { requests, ms } = await ask(turn.q, turn.shown)
    const gots = requests.map(req => planned(req, { question: turn.q, shown: turn.shown }))
    const ok = turn.accept.some(wants => matchAll(gots, wants))
    allOk &&= ok
    rows.push({ set: c.set, id: c.id, q: turn.q, ok, ms, got: gots, want: turn.accept[0] })
    console.log(c.set.padEnd(7), c.id.padEnd(14), ok ? 'O' : 'X', `${(ms / 1000).toFixed(1)}s`, turn.q.slice(0, 50), ok ? '' : `→ ${JSON.stringify(gots)}`)
  }
  tally[c.set] ??= { pass: 0, total: 0 }
  tally[c.set].total++; if (allOk) tally[c.set].pass++
}
const avg = rows.reduce((s, r) => s + r.ms, 0) / rows.length / 1000
console.log(`\nMODEL ${model} (${mode})`, Object.entries(tally).map(([k, v]) => `${k} ${v.pass}/${v.total}=${(v.pass / v.total * 100).toFixed(0)}%`).join(' | '), `| avg ${avg.toFixed(1)}s/turn`)
mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
writeFileSync(new URL(`./results/${model.replace(/[:/]/gu, '_')}-${mode}-${[...sets].join('+')}.json`, import.meta.url), JSON.stringify({ model, mode, tally, rows }, null, 1))
