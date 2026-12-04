// 파인튜닝 학습 데이터 2단계(2026-12-04): 작성자 답(answers/*.jsonl) + 정답 조건(specs.json) → 검증 → train/val JSONL(채팅 형식).
// 정답 = spec의 조건 + 질문에 실제로 쓴 말(status_text·period_text·keyword). 작성자는 정답을 정하지 않는다.
// 자동 검증(사람 대신):
//  1) 형식: 옮겨 적은 말이 질문의 부분 문자열인가, spec의 업체·직원이 질문(또는 직전 조건)에 나오는가
//  2) 의미: 서버 실제 코드(workPlanFromRequest: 상태·기간 정의, ‘해야 할 일’, ‘내/제가’ 고정)로 질문+정답을 Query Plan으로 만들어
//     spec이 뜻하는 Query Plan과 같은지 비교. 다르면 질문이 spec을 서버 정의대로 표현하지 못한 것 → 버림(rejects.jsonl에 사유)
//  3) 평가 세트 오염: persona·사용자 회귀·e2e 질문과 같은(공백·문장부호 무시) 질문은 버림
//  4) 중복 질문 제거
// 학습 입력은 서버가 실제로 보내는 것과 같다(planMessages에서 예시만 뺀 시스템 + 사용자 메시지). 출력은 서버 스키마 그대로({requests:[...]})
// 사용: node build-dataset.mjs
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { planMessages, workPlanFromRequest, meetingPlanFromRequest, periodOf } from '../../../backend-next/team/assistant-llm-path.mjs'
import { validateQueryPlan } from '../../../backend-next/team/assistant-query-plan.mjs'

const dir = new URL('./data/', import.meta.url)
const today = '2026-12-04'
const viewerName = '나사용자'
const specs = JSON.parse(readFileSync(new URL('./specs.json', dir), 'utf8'))
const byId = new Map(specs.map(s => [s.id, s]))
const allCompanies = [...new Set(specs.flatMap(s => s.companies).concat(['KT', '네이버', '대한항공', '셀트리온', '가온테크', '한빛상사', 'SK텔레콤', '포스코DX', '현대오토에버', '삼성전자', 'LG화학', '카카오', '신한은행', '기아', 'CJ제일제당', '포스코', 'LG CNS']))]
const allPeople = [...new Set(specs.flatMap(s => s.people)), viewerName]

// 평가 세트 문장(오염 검사용)
const norm = s => String(s).replace(/[\s?.!~,'"·…]+/gu, '').toLowerCase()
const evalTexts = new Set()
const stress = new URL('../stress/', import.meta.url)
for (const file of ['persona/persona-questions-20261203.json']) {
  for (const c of JSON.parse(readFileSync(new URL(file, stress), 'utf8'))) for (const t of c.turns) evalTexts.add(norm(t))
}
for (const file of ['llm-user-regression.mjs', 'llm-basic-e2e.mjs', 'llm-extra-cases.mjs']) {
  if (!existsSync(new URL(file, stress))) continue
  for (const m of readFileSync(new URL(file, stress), 'utf8').matchAll(/'([^'\n]{4,120})'/gu)) evalTexts.add(norm(m[1]))
}
// 채점기 세트(2026-12-04 추가): blind·blind-v2(Codex 맹검)·persona 정답 파일·e2e. 파일이 없으면 조립을 멈춘다(빠진 채로 학습 데이터가 만들어지지 않게).
const bench = new URL('./bench/', import.meta.url)
for (const file of ['blind/questions.jsonl', 'blind-v2/questions.jsonl']) {
  if (!existsSync(new URL(file, bench))) throw new Error(`평가 세트 없음: bench/${file}`)
  for (const line of readFileSync(new URL(file, bench), 'utf8').split('\n').filter(Boolean)) for (const t of JSON.parse(line).turns) evalTexts.add(norm(t))
}
for (const file of ['sets/persona.mjs', 'sets/e2e-cases.txt']) {
  if (!existsSync(new URL(file, bench))) throw new Error(`평가 세트 없음: bench/${file}`)
  for (const m of readFileSync(new URL(file, bench), 'utf8').matchAll(/['"]([^'"\n]{4,120})['"]/gu)) evalTexts.add(norm(m[1]))
}

const answers = []
const answerDir = new URL('./answers/', dir)
for (const name of readdirSync(answerDir).filter(f => f.endsWith('.jsonl')).sort()) {
  for (const [index, line] of readFileSync(new URL(name, answerDir), 'utf8').split(/\r?\n/u).entries()) {
    if (!line.trim()) continue
    try { answers.push({ ...JSON.parse(line), source: `${name}:${index + 1}` }) } catch { answers.push({ source: `${name}:${index + 1}`, parseError: true }) }
  }
}

const sub = (text, question) => !text || question.includes(text)
// spec이 뜻하는 조건(서버 코드를 거치지 않고 spec 값으로 직접): 상태·기한 초과·기간(날짜+기준)·범위·직원·업체·검색어
function expectedFilters(r, context) {
  const range = periodOf({ ...r, period_text: '' }, { today, context, question: '' })
  return { status: r.overdue && ['all', 'done'].includes(r.status) ? 'open' : r.status, overdue: Boolean(r.overdue),
    period: range ? { start: range.start ?? null, end: range.end, field: r.date_field } : null,
    team: r.scope === 'my_team' && !r.person ? '우리팀' : r.scope === 'my_team' && r.person ? '우리팀' : null,
    person: r.scope === 'self' ? viewerName : r.person || null,
    companies: r.include_companies.length ? r.include_companies : undefined, excludeCompanies: r.exclude_companies, keyword: r.keyword || null }
}
const actual = f => ({ status: f.status, overdue: Boolean(f.overdue), period: f.period ? { start: f.period.start ?? null, end: f.period.end, field: f.period.field } : null,
  team: f.team, person: f.person, companies: f.companies?.length ? f.companies : undefined, excludeCompanies: f.excludeCompanies ?? [], keyword: f.keyword ?? null })

const tokenKey = { this_week: 'thisWeek', last_week: 'lastWeek', next_week: 'nextWeek', this_month: 'thisMonth', last_month: 'lastMonth', today: 'today', tomorrow: 'tomorrow' }
function serverContext(c) {
  return { team: '우리팀', name: c.person || null, status: c.status, overdue: c.overdue, companies: c.include_companies, excludeCompanies: c.exclude_companies,
    keyword: c.keyword || null, period: c.period !== 'none' ? tokenKey[c.period] : null, dateField: c.date_field }
}
const kept = [], rejects = [], seen = new Set()
for (const a of answers) {
  const reject = reason => rejects.push({ source: a.source, id: a.id, question: a.question, reason })
  if (a.parseError) { reject('JSON 오류'); continue }
  const spec = byId.get(a.id)
  if (!spec) { reject('없는 spec id'); continue }
  const question = String(a.question ?? '').trim()
  // spec 생성 실수: 완료 업무에 미래 기간(내일·다음 주·앞으로 N일)은 말이 안 되는 조건이라 쓰지 않는다
  if (spec.requests.some(r => r.status === 'done' && ['tomorrow', 'next_week', 'next_days'].includes(r.period))) { reject('완료+미래 기간 spec'); continue }
  if (!question) { reject('빈 질문'); continue }
  if (seen.has(norm(question))) { reject('중복 질문'); continue }
  if (evalTexts.has(norm(question))) { reject('평가 세트와 같은 문장'); continue }
  for (const field of ['status_text', 'period_text', 'keyword']) if (!sub(a[field], question)) { reject(`${field}가 질문에 없음`); continue }
  // spec.context는 LLM에 보여 주는 ‘이전 조건’ 모양. 서버 함수에는 화면이 돌려보내는 context 모양으로 넘긴다.
  const shownContext = spec.context ?? null
  const context = shownContext && serverContext(shownContext)
  const requests = spec.requests.map((r, index) => r.action === 'work' ? {
    ...r,
    status_text: spec.kind === 'work2' || index === 0 || spec.kind === 'work+meeting' ? a.status_text ?? '' : '',
    period_text: r.period !== 'none' && r.period !== 'previous' ? a.period_text ?? '' : '',
    keyword: r.keyword ? (question.includes(r.keyword) ? r.keyword : null) : '',
  } : r.action === 'meeting_count' ? { ...r, period_text: a.period_text ?? '' } : r)
  if (requests.some(r => r.keyword === null)) { reject('주제어를 질문에 쓰지 않음'); continue }
  // 이름: spec의 업체·직원이 질문 또는 직전 조건에 나와야 한다
  const contextNames = shownContext ? [...shownContext.include_companies, ...shownContext.exclude_companies, shownContext.person].filter(Boolean) : []
  const missing = [...spec.companies, ...spec.people].filter(name => !question.replace(/\s/gu, '').toLowerCase().includes(name.replace(/\s/gu, '').toLowerCase()) && !contextNames.includes(name))
  if (missing.length) { reject(`이름 누락: ${missing.join(',')}`); continue }
  // 의미 검증: 서버 코드로 만든 계획 = spec 계획
  let problem = null
  try {
    for (const r of requests) {
      if (r.action === 'work') {
        const got = validateQueryPlan(workPlanFromRequest(r, { question, today, viewerName, companies: allCompanies, context, people: allPeople }))
        const want = expectedFilters(r, context), have = actual(got.filters)
        if (JSON.stringify(have) !== JSON.stringify(want)) { problem = `계획 불일치: 질문→${JSON.stringify(have)} / spec→${JSON.stringify(want)}`; break }
      } else if (r.action === 'meeting_count') validateQueryPlan(meetingPlanFromRequest(r, { today, context, question }))
    }
  } catch (error) { problem = `계획 오류: ${error.message}` }
  if (problem) { reject(problem); continue }
  seen.add(norm(question))
  const shown = shownContext ? { ...shownContext } : null
  const messages = planMessages(question, { companies: allCompanies, context: shown, people: allPeople })
  kept.push({ id: a.id, kind: spec.kind, source: a.source.split(':')[0],
    messages: [messages[0], messages.at(-1), { role: 'assistant', content: JSON.stringify({ requests }) }] })
}

// spec 단위로 train/val 나누기(같은 spec의 바꿔 쓴 질문이 양쪽에 들어가지 않게)
const valIds = new Set(specs.filter((_, index) => index % 10 === 3).map(s => s.id))
const train = kept.filter(k => !valIds.has(k.id)), val = kept.filter(k => valIds.has(k.id))
const jsonl = rows => rows.map(r => JSON.stringify({ messages: r.messages })).join('\n') + '\n'
writeFileSync(new URL('./train.jsonl', dir), jsonl(train))
writeFileSync(new URL('./val.jsonl', dir), jsonl(val))
writeFileSync(new URL('./rejects.jsonl', dir), rejects.map(r => JSON.stringify(r)).join('\n') + '\n')
const reasons = rejects.reduce((m, r) => { const k = r.reason.split(':')[0]; m[k] = (m[k] ?? 0) + 1; return m }, {})
console.log(`answers ${answers.length} → kept ${kept.length} (train ${train.length}, val ${val.length}), rejected ${rejects.length}`)
console.log('reject reasons', reasons)
console.log('kept by source', kept.reduce((m, k) => ({ ...m, [k.source]: (m[k.source] ?? 0) + 1 }), {}))
console.log('kept by kind', kept.reduce((m, k) => ({ ...m, [k.kind]: (m[k.kind] ?? 0) + 1 }), {}))
