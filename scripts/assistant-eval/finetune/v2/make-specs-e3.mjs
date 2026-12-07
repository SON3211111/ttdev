// e3 보강 spec(2026-12-07): R3(처음 보는 말투) 오답 유형을 새 문장으로 보강한다. R3 문항 자체는 쓰지 않는다.
// 보강 유형(R3 앞 20문항 e1·e2 분석):
//  - 날짜 표현: 기존 학습 데이터에 ‘11월 20일 이후’ 같은 구체 날짜가 하나도 없었다. 모델은 표현을 period_text로 옮기고(period=none) 서버가 날짜로 푼다.
//  - 완료 + 마감일 기준(‘마감이 ~인데 끝낸’) ↔ 완료일 기준(‘~에 끝낸’)
//  - 목적·배경 설명이 붙어도 요청은 하나, ‘각각’이면 둘
//  - 특정 업무가 완료됐는지·손 안 댄 건지 확인 = 상태로 거르지 않은 목록
//  - 상태별(완료·진행·대기) 몇 건씩 = group_count status
//  - 진행 중 ↔ 미완료, 내 업무보고 내용(팀 업무보고 예시가 두 배 많았다)
//  - 말투: 배경을 길게 먼저, 이유를 뒤에, 돌려 말하기, 현장 말(카드·장·일감·물량)
// 사용: node v2/make-specs-e3.mjs → v2/data/specs-e3.json, v2/data/batches/e3-NN.json. build-dataset-v2.mjs가 specs.json 뒤에 붙여 읽는다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { BASE_V2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'
import { givenName } from '../../../../backend-next/team/assistant-aliases.mjs'
import { ALIASED, COMPANIES, PEOPLE } from './names-v2.mjs'

const out = new URL('./data/', import.meta.url)
mkdirSync(new URL('./batches/', out), { recursive: true })
let seed = 20261207
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(rand() * list.length)]
const chance = p => rand() < p
const sample = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n)
const req = fields => ({ ...BASE_V2, ...fields })

const STYLES = [
  '배경 설명을 먼저 한두 문장 하고 요청은 끝에(무슨 일 때문에 보는지 → 그래서 무엇을 보여 달라는지)',
  '요청을 먼저 말하고 이유를 뒤에 덧붙임(~보여줘요. ~하려고요)',
  '돌려 말하기(~인지 궁금한데, ~좀 봐줄 수 있나, ~확인 가능할까요)',
  '현장 말: 업무를 카드·장·일감·물량·건으로 부름, 구어체',
  '두 문장으로 나눠 말함(첫 문장에 조건 일부, 둘째 문장에 나머지)',
  '바쁜 실무자: 반말, 짧게, 줄임말·띄어쓰기 생략',
  '공손한 존댓말, 조금 김',
]
const PURPOSES = ['인계장에 옮기려고', '주간 회의 준비하려고', '고객사 통화 전에 확인하려고', '보고서에 넣으려고', '팀장님께 말씀드리려고', '일정 다시 짜려고', '정산 맞춰 보려고']
const KEYWORDS = ['견적', '대시보드 개선', '현장 지원', '기능 검증', '후속 일정 정리', '제안서', '계약', '교육', '점검']
const TEAMS = ['기술영업 1팀', '솔루션개발 2팀', '경영지원팀', '품질관리팀', '데이터플랫폼팀', '고객성공팀']
const STATUS_WORDS = { progress: '진행 중(하고 있는·작업 중)', waiting: '대기(착수 전·시작 안 한·손 안 댄)', done: '완료(끝낸·끝난·닫힌)', open: '미완료(안 끝난·남은·아직 안 닫힌 = 진행 중+대기)' }
// 날짜 표현(오늘 2026-12-04 금요일 기준, 서버 해석기가 푸는 표현). 작성자는 같은 뜻이면 표기를 바꿔도 된다(‘11/20 이후’ 등).
const PHRASES = [
  ['11월 20일 이후', '11월 20일 이후(그날부터 쭉)'], ['11월 25일부터', '11월 25일부터(그날부터 쭉)'], ['12월 10일까지', '12월 10일까지(그날까지)'],
  ['12일', '이번 달 12일 하루(‘12일’)'], ['12월 15일', '12월 15일 하루'], ['11월 30일', '11월 30일 하루'], ['11/23', '11월 23일 하루(‘11/23’처럼 써도 됨)'],
  ['12월 26일부터 31일까지', '12월 26일부터 31일까지'], ['11월 16일부터 20일까지', '11월 16일부터 20일까지'], ['월요일 이후', '다음 주 월요일 이후(‘월요일 이후·월요일부터’)'],
  ['수요일', '이번 주 수요일 하루(이미 지난 날, ‘수요일에’)'], ['지난주 금요일', '지난주 금요일 하루'], ['내일 이후', '내일 이후(내일부터 쭉)'],
  ['11월', '11월 한 달(지난달, ‘11월’이라고만 말함)'], ['10월', '10월 한 달(‘10월’이라고만 말함)'],
]
function companyPhrase(name) {
  if (ALIASED[name] && chance(0.3)) return { name, said: ALIASED[name], text: `${name}(질문에는 ‘${ALIASED[name]}’라고 부름)` }
  return { name, said: name, text: name }
}
function personPhrase(name) {
  if (givenName(name).length >= 2 && chance(0.3)) { const said = `${givenName(name)}${pick(['씨', '님'])}`; return { name, said, text: `직원 ${name}(질문에는 ‘${said}’라고 부름)` } }
  return { name, said: name, text: `직원 ${name}(이름 그대로)` }
}
const purposeLine = () => `질문에 목적을 한 문장 붙임: ‘${pick(PURPOSES)}’(목적은 조건이 아니다. 요청은 하나)`
function subject(r, say, names) {
  const s = pick(['self', 'self', 'my_team', 'person', 'company'])
  if (s === 'self') { r.scope = 'self'; say.push('본인(내/제가/제) 업무') }
  else if (s === 'person') { const p = personPhrase(pick(PEOPLE)); r.person = p.name; names.people.push(p); say.push(`${p.text}의 업무`) }
  else if (s === 'company') { r.scope = 'company'; say.push('회사 전체(전사) 업무') }
  else say.push('우리 팀 업무(범위 말은 해도 되고 안 해도 됨)')
}
function companyOrKeyword(r, say, names, p = 0.6) {
  if (chance(p)) { const c = companyPhrase(pick(COMPANIES)); r.include_companies = [c.name]; names.companies.push(c); say.push(`업체: ${c.text} 건만`) }
  if (chance(0.4)) { r.keyword = pick(KEYWORDS); say.push(`주제어: ‘${r.keyword}’(이 말을 그대로 씀)`) }
}

// 1) 날짜 표현 + 날짜 기준(마감·완료) + 상태
function dateSpec() {
  const r = req({ action: 'work' }), say = [], names = { companies: [], people: [] }
  subject(r, say, names)
  const [phrase, hint] = pick(PHRASES)
  const shape = pick(['done_due', 'done_due', 'done_completed', 'open_due', 'progress_due', 'waiting_due', 'all_due'])
  r.status = shape.split('_')[0]; r.date_field = shape.split('_')[1]
  say.push(r.status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[r.status]}`)
  say.push(`기간: ${hint} — 이 날짜 표현을 질문에 쓰고 period_text에 그대로 적음`)
  say.push({ done_due: '완료한 업무인데 기간은 마감일 기준(‘마감이 ~인데 끝낸’·‘~마감이면서 완료된’). 끝낸 날 기준이 아님',
    done_completed: '기간은 끝낸(완료한) 날 기준(‘~에 끝낸·완료 처리한’). 마감이라는 말은 쓰지 않음',
    open_due: '기간은 마감일 기준(‘~마감인·~까지 해야 하는’)', progress_due: '기간은 마감일 기준', waiting_due: '기간은 마감일 기준', all_due: '기간은 마감일 기준(‘마감이 ~인’)' }[shape])
  companyOrKeyword(r, say, names, 0.5)
  r.output = chance(0.4) ? 'count' : 'list'
  say.push(r.output === 'count' ? '몇 건인지' : pick(['목록(보여줘·뽑아줘)', '제목만', '제목이랑 마감 날짜']))
  if (chance(0.4)) say.push(purposeLine())
  return { kind: 'e3_date', phrase, describe: say, requests: [r], ...names }
}
// 2) 목적이 붙은 단일 요청(정해진 기간)
function purposeSpec() {
  const r = req({ action: 'work' }), say = [], names = { companies: [], people: [] }
  subject(r, say, names)
  r.status = pick(['done', 'open', 'progress', 'waiting'])
  say.push(`상태: ${STATUS_WORDS[r.status]}`)
  r.period = pick(['this_week', 'last_week', 'this_month', 'last_month'])
  r.date_field = r.status === 'done' ? pick(['completed', 'due']) : 'due'
  say.push(`기간: ${{ this_week: '이번 주', last_week: '지난주', this_month: '이번 달', last_month: '지난달' }[r.period]}`)
  say.push(r.date_field === 'completed' ? '기간은 끝낸 날 기준' : r.status === 'done' ? '완료한 업무인데 기간은 마감일 기준(‘~마감이면서 끝낸’)' : '기간은 마감일 기준')
  companyOrKeyword(r, say, names, 0.6)
  r.output = chance(0.3) ? 'count' : 'list'
  say.push(r.output === 'count' ? '몇 건인지' : '제목만 또는 목록')
  say.push(purposeLine(), '앞에 자기 상황(다른 일감과 구분하려고, 넘겨받을 일 정리 등)을 말해도 조건은 위 것뿐')
  return { kind: 'e3_purpose', describe: say, requests: [r], ...names }
}
// 3) ‘각각’ → 요청 둘(팀 둘 또는 사람 둘), 건수
function eachSpec() {
  const names = { companies: [], people: [] }
  const status = pick(['all', 'open', 'waiting', 'progress'])
  const c = chance(0.6) ? companyPhrase(pick(COMPANIES)) : null
  if (c) names.companies.push(c)
  const byTeam = chance(0.5)
  const targets = byTeam ? sample(TEAMS, 2).map(t => ({ name: t, text: t })) : sample(PEOPLE, 2).map(personPhrase)
  if (!byTeam) names.people.push(...targets)
  const requests = targets.map(t => req({ action: 'work', status, output: 'count', ...(byTeam ? { team: t.name } : { person: t.name }), ...(c ? { include_companies: [c.name] } : {}) }))
  return { kind: 'e3_each', requests, ...names,
    describe: [`${targets.map(t => t.text).join('와 ')} 각각(‘각각·따로따로·~는 몇 개, ~는 몇 개’)`, c ? `업체: ${c.text} 건만` : '업체 말 없음', status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[status]}`, '각각 몇 건인지(누가 더 많은지 비교가 아니라 둘 다의 숫자)'] }
}
// 4) 상태별 몇 건씩
function statusGroupSpec() {
  const r = req({ action: 'work', output: 'group_count', group_by: 'status' }), say = [], names = { companies: [], people: [] }
  if (chance(0.3)) { r.scope = 'company'; say.push('회사 전체 업무') } else say.push('우리 팀 업무(범위 말 없이도 됨)')
  const c = companyPhrase(pick(COMPANIES)); r.include_companies = [c.name]; names.companies.push(c); say.push(`업체: ${c.text} 건만`)
  let phrase
  if (chance(0.6)) { r.period = pick(['this_month', 'last_month', 'this_week']); r.date_field = 'due'; say.push(`기간: ${{ this_month: '이번 달', last_month: '지난달', this_week: '이번 주' }[r.period]} 마감`) }
  else if (chance(0.5)) { [phrase] = pick(PHRASES.filter(([p]) => /월$|부터|까지|이후/u.test(p))); r.date_field = 'due'; say.push(`기간: ‘${phrase}’ 마감(이 날짜 표현을 쓰고 period_text에 적음)`) }
  say.push(pick(['완료·진행·대기가 각각 몇 건씩인지(상태별 건수)', '상태별로 몇 장씩인지', '끝난 거, 하는 중인 거, 시작 안 한 거 몇 개씩인지']))
  return { kind: 'e3_status_group', ...(phrase ? { phrase } : {}), describe: say, requests: [r], ...names }
}
// 5) 특정 업무가 완료됐는지·손 안 댄 건지 확인 = 상태로 거르지 않은 목록
function checkStateSpec() {
  const r = req({ action: 'work', output: 'list', status: 'all' }), say = [], names = { companies: [], people: [] }
  if (chance(0.4)) { const p = personPhrase(pick(PEOPLE)); r.person = p.name; names.people.push(p); say.push(`${p.text}가 맡은`) } else if (chance(0.3)) { r.scope = 'self'; say.push('내가 맡은') }
  const c = companyPhrase(pick(COMPANIES)); r.include_companies = [c.name]; names.companies.push(c)
  r.keyword = pick(KEYWORDS); say.push(`${c.text}의 ‘${r.keyword}’ 업무(이 주제어를 그대로 씀)`)
  let phrase
  if (chance(0.5)) { [phrase] = pick(PHRASES.filter(([p]) => !/이후|부터|까지/u.test(p))); r.date_field = 'due'; say.push(`마감이 ‘${phrase}’인(이 날짜 표현을 쓰고 period_text에 적음)`) }
  say.push(pick(['완료로 넘어갔는지·끝났는지 확인해 달라고', '아직 손 안 댄 상태인지 확인해 달라고', '지금 어떤 상태인지 봐 달라고']),
    '상태로 거르는 게 아니라 그 업무를 찾아 상태를 보는 것(status_text는 비움)')
  return { kind: 'e3_check_state', ...(phrase ? { phrase } : {}), describe: say, requests: [r], ...names }
}
// 6) 내 업무보고 내용
function selfReportSpec() {
  const r = req({ action: 'report', scope: 'self', report_target: 'content', output: 'detail' }), say = ['내(본인)가 쓴 업무보고 내용(제가 작성한·내가 올린·제 주간보고)']
  if (chance(0.7)) { r.period = pick(['this_week', 'last_week']); say.push(`기간: ${r.period === 'this_week' ? '이번 주' : '지난주'}`) }
  say.push(pick(['본문 전체', '이슈 항목', '실적 부분', '다음 주 계획 부분', '뭐라고 써 놨는지']))
  if (chance(0.4)) say.push(purposeLine())
  return { kind: 'e3_self_report', describe: say, requests: [r], companies: [], people: [] }
}
// 7) 진행 중 ↔ 미완료
function progressOpenSpec() {
  const r = req({ action: 'work' }), say = [], names = { companies: [], people: [] }
  subject(r, say, names)
  r.status = pick(['progress', 'open'])
  say.push(r.status === 'progress' ? '상태: 진행 중만(하고 있는·작업 중·진행 카드). 대기(착수 전)는 빼는 뜻' : '상태: 미완료 전체(안 끝난·남은·아직 안 닫힌 = 진행 중+대기)')
  if (chance(0.5)) { r.period = pick(['this_week', 'next_week', 'this_month']); r.date_field = 'due'; say.push(`기간: ${{ this_week: '이번 주', next_week: '다음 주', this_month: '이번 달' }[r.period]} 마감`) }
  companyOrKeyword(r, say, names, 0.5)
  r.output = chance(0.5) ? 'count' : 'list'
  say.push(r.output === 'count' ? '몇 건인지(개수만)' : '목록')
  return { kind: 'e3_progress_open', describe: say, requests: [r], ...names }
}

const specs = []
const add = (spec, n) => specs.push({ id: `E${String(specs.length + 1).padStart(3, '0')}`, style: pick(STYLES), n, ...spec,
  companies: spec.companies.map(c => c.name), people: spec.people.map(p => p.name), said: [...spec.companies, ...spec.people].map(x => x.said) })
for (let i = 0; i < 34; i++) add(dateSpec(), 4)          // ~136
for (let i = 0; i < 14; i++) add(purposeSpec(), 4)       // ~56
for (let i = 0; i < 10; i++) add(eachSpec(), 3)          // ~30
for (let i = 0; i < 9; i++) add(statusGroupSpec(), 4)    // ~36
for (let i = 0; i < 10; i++) add(checkStateSpec(), 4)    // ~40
for (let i = 0; i < 10; i++) add(selfReportSpec(), 4)    // ~40
for (let i = 0; i < 10; i++) add(progressOpenSpec(), 4)  // ~40

const RULES = [
  '각 spec마다 n개의 서로 다른 한국어 질문을 쓴다. style(말투)을 따른다. 문장 구조·어휘를 spec마다, 질문마다 바꾼다.',
  'describe에 있는 조건만 묻는다. 없는 조건(다른 상태·기간·업체·사람·팀)을 덧붙이지 않고, 있는 조건을 빠뜨리지 않는다. 목적·배경 문장은 조건이 아니다.',
  '업체·직원 이름은 describe가 정한 표기 그대로 쓴다(‘케이티라고 부름’이면 케이티). 조사·씨·님은 붙여도 된다. describe에 없는 업체·직원·팀 이름은 쓰지 않는다.',
  '사내 업무 비서에게 직원이 실제로 칠 법한 문장으로 쓴다. 예시 문장을 그대로 베끼지 않는다. 300자를 넘기지 않는다.',
  '질문마다 질문에 실제로 쓴 말을 그대로(질문의 부분 문자열로) 적는다: status_text(업무 상태를 가리킨 말), period_text(기간·날짜를 가리킨 말 — ‘11월 20일 이후’처럼 날짜 표현 전체), keyword(주제어를 썼으면 그 말). 없으면 "".',
  '날짜 표현 spec은 describe의 날짜를 같은 뜻으로 써야 한다(‘11월 20일 이후’ ↔ ‘11/20 이후’는 됨, 다른 날짜·다른 범위는 안 됨). ‘마감’과 ‘끝낸(완료한) 날’ 중 어느 기준인지 describe를 따른다.',
  '출력: JSON Lines(한 줄에 하나): {"id":"E001","question":"...","status_text":"...","period_text":"...","keyword":"..."}',
  '저장소의 scripts/assistant-eval/stress/, scripts/assistant-eval/finetune/bench/ 폴더와 docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md는 열지 않는다(평가 세트 오염 방지).',
]
writeFileSync(new URL('./specs-e3.json', out), JSON.stringify(specs, null, 1))
const visible = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled = [...specs].sort(() => rand() - 0.5)
const size = Math.ceil(shuffled.length / 3)
for (let i = 0; i < 3; i++) writeFileSync(new URL(`./batches/e3-0${i + 1}.json`, out), JSON.stringify({ batch: `e3-0${i + 1}`, rules: RULES, specs: shuffled.slice(i * size, (i + 1) * size).map(visible) }, null, 1))
const count = specs.reduce((sum, s) => sum + s.n, 0)
console.log(`e3 specs ${specs.length}, questions ${count}`)
console.log('by kind', Object.entries(specs.reduce((m, s) => ({ ...m, [s.kind]: (m[s.kind] ?? 0) + s.n }), {})).map(([k, v]) => `${k}:${v}`).join(' '))

// ── e3 2차(2026-12-07 persona 오답 유형, 새 문장으로. persona 문장은 쓰지 않는다) ──
// 기존 E001~E097과 배치(e3-01~03)를 바꾸지 않도록 그 뒤에 이어 만든다(난수 순서 유지).
//  - 후속 질문: 업체·사람만 바꾸면 기간은 previous, 상태도 유지(기존 데이터에 previous 예시 11개뿐)
//  - ‘다시 전체로·업체 빼고’ = 업체 조건만 해제(범위·기간·상태 유지)
//  - ‘마감인 업무’(상태 말 없음) = 전체 상태, ‘시작도 못한·손도 안 댄’ = 대기, ‘언제 끝났는지’ = 완료 목록
//  - ‘업체별로 ~건수’(범위 말 없음) = 우리 팀 집계, ‘누가 어떤 일’ = 담당자별 집계
//  - ‘제가 결재 올린’ = 내가 쓴 회의록(결재 상태 전체), 내가 결재할 차례(MINE)가 아님
//  - 회의록에서 업체 이름 = 검색어(회의록에는 업체 칸이 없다)
//  - 두 가지를 한 번에 물으면 요청 둘(인원 수 + 부서 목록)
//  - 바꿀 대상을 안 말한 변경 요청 = ask, ‘누가 제일 바쁜지’ = unsupported
const ctxOf = r => { const { status_text, period_text, clarify, ...rest } = r; return rest }
const PERIOD_SAY = { this_week: '이번 주', last_week: '지난주', this_month: '이번 달', last_month: '지난달', next_week: '다음 주' }
const STATUS_SHORT = { progress: '진행 중', waiting: '대기', done: '완료', open: '미완료', all: '전체 상태' }
const specs2 = []
function followKeepSpec() {
  const period = pick(Object.keys(PERIOD_SAY)), status = pick(['open', 'progress', 'waiting', 'done', 'all'])
  const base = { action: 'work', status, period, date_field: status === 'done' && chance(0.5) ? 'completed' : 'due', output: chance(0.4) ? 'count' : 'list' }
  const names = { companies: [], people: [] }
  const startWith = pick(['company', 'person', 'team'])
  const first = startWith === 'company' ? { include_companies: [pick(COMPANIES)] } : startWith === 'person' ? { person: pick(PEOPLE) } : {}
  const ctx = ctxOf(req({ ...base, ...first }))
  const who = startWith === 'company' ? `업체 ${first.include_companies[0]} 건` : startWith === 'person' ? `직원 ${first.person}의 업무` : '우리 팀 업무'
  const before = `직전 질문: ${who} · 상태: ${STATUS_SHORT[status]} · 기간: ${PERIOD_SAY[period]} ${base.date_field === 'completed' ? '끝낸 것' : '마감'} · ${base.output === 'count' ? '몇 건인지' : '목록'}`
  const change = startWith === 'person' ? pick(['person', 'company', 'all']) : pick(['company', 'company', 'person', 'all'])
  let r, now
  if (change === 'company') { const c = companyPhrase(pick(COMPANIES.filter(n => n !== first.include_companies?.[0]))); names.companies.push(c)
    r = req({ ...base, ...(first.person ? { person: first.person } : {}), include_companies: [c.name], period: 'previous' })
    now = `이번 질문: 업체만 ${c.text}(으)로 바꿔서 같은 조건(‘${c.said}는?’, ‘${c.said} 건은?’처럼 아주 짧게. 기간·상태를 다시 말하지 않음)` }
  else if (change === 'person') { const p = personPhrase(pick(PEOPLE.filter(n => n !== first.person))); names.people.push(p)
    r = req({ ...base, ...(first.include_companies ? { include_companies: first.include_companies } : {}), person: p.name, period: 'previous' })
    now = `이번 질문: 담당자만 ${p.text}(으)로 바꿔서 같은 조건(‘${p.said}은?’ 짧게. 기간·상태를 다시 말하지 않음)` }
  else { r = req({ ...base, period: 'previous' })
    now = `이번 질문: ${startWith === 'person' ? '담당자' : '업체'} 조건만 빼고 같은 기간·상태로 다시(‘다시 전체로’, ‘${startWith === 'person' ? '사람 상관없이' : '업체 빼고'} 다시’ 짧게). 범위는 우리 팀 그대로(회사 전체 아님)` }
  return { kind: 'e3_follow_keep', context: ctx, describe: [before, now], requests: [r], ...names }
}
function dueAllSpec() {
  const r = req({ action: 'work', date_field: 'due', period: pick(['this_week', 'next_week', 'this_month', 'today']) }), say = [], names = { companies: [], people: [] }
  subject(r, say, names)
  const contrast = chance(0.35)
  if (contrast) { r.status = 'open'; say.push('상태: 마감인데 아직 안 끝난 것만(‘안 끝난’·‘남은’을 말함)') }
  else say.push('상태 말은 하지 않음: ‘마감인 업무·마감 업무·마감 걸린 거’라고만 함(마감은 상태가 아니라 기간 기준. 완료된 것도 포함)')
  say.push(`기간: ${{ today: '오늘', ...PERIOD_SAY }[r.period]} 마감`)
  companyOrKeyword(r, say, names, 0.4)
  r.output = chance(0.4) ? 'count' : 'list'; say.push(r.output === 'count' ? '몇 건인지' : '목록')
  return { kind: 'e3_due_all', describe: say, requests: [r], ...names }
}
function waitingWordsSpec() {
  const r = req({ action: 'work', status: 'waiting' }), say = [], names = { companies: [], people: [] }
  subject(r, say, names)
  say.push(`상태: 대기 — ${pick(['‘시작도 못한’', '‘손도 못 댄’', '‘아직 착수 전인’', '‘첫 삽도 안 뜬’', '‘엄두도 못 낸’', '‘시작 전인’'])} 같은 말(진행 중은 빼는 뜻. 미완료 전체가 아님)`)
  companyOrKeyword(r, say, names, 0.6)
  if (chance(0.4)) { r.period = pick(['this_week', 'this_month', 'next_week']); r.date_field = 'due'; say.push(`기간: ${PERIOD_SAY[r.period]} 마감`) }
  r.output = chance(0.4) ? 'count' : 'list'; say.push(r.output === 'count' ? '몇 건인지' : pick(['목록', '남았으면 알려 달라고']))
  return { kind: 'e3_waiting_words', describe: say, requests: [r], ...names }
}
function doneWhenSpec() {
  const r = req({ action: 'work', status: 'done', output: 'list' }), say = [], names = { companies: [], people: [] }
  if (chance(0.5)) { const c = companyPhrase(pick(COMPANIES)); r.include_companies = [c.name]; names.companies.push(c); say.push(`업체: ${c.text} 건`) } else subject(r, say, names)
  if (chance(0.4)) { r.keyword = pick(KEYWORDS); say.push(`주제어 ‘${r.keyword}’`) }
  say.push('끝난(완료) 업무들이 각각 언제 끝났는지(완료 날짜를 같이 보여 달라. 업무 하나의 상세가 아니라 완료 업무 목록)')
  return { kind: 'e3_done_when', describe: say, requests: [r], ...names }
}
function groupScopeSpec() {
  const byCompany = chance(0.6)
  const r = req({ action: 'work', output: 'group_count', group_by: byCompany ? 'company' : 'person', status: pick(['progress', 'open', 'all', 'waiting']) })
  const say = []
  if (byCompany) say.push('범위 말 없음(우리 팀 업무. 회사 전체 아님)', '업체별로 나눈 건수(‘업체별로·고객사별로·거래처마다’)')
  else say.push('우리 팀 업무(‘팀 사람들·선배들·다들’처럼 말함)', pick(['누가 어떤 업무를 주로 맡고 있는지(담당자별 건수)', '사람마다 몇 건씩 들고 있는지', '각자 맡은 일이 얼마나 되는지']))
  say.push(r.status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[r.status]}`)
  return { kind: 'e3_group_scope', describe: say, requests: [r], companies: [], people: [] }
}
function approvalSelfSpec() {
  const mine = chance(0.4)
  const r = req({ action: 'meeting', ...(mine ? { approval: 'MINE' } : { scope: 'self' }) }), say = []
  if (mine) say.push('내가 결재(승인)해야 할 차례인 회의록(‘제가 사인할’·‘내 결재 기다리는’)')
  else { say.push('내가 작성해서 결재 올린(상신한) 회의록(‘제가 올린’·‘제가 쓴’). 내가 결재할 차례인 것이 아님'); if (chance(0.5)) { r.approval = pick(['PENDING', 'APPROVED']); say.push(`결재 상태: ${r.approval === 'PENDING' ? '아직 승인 안 난 것' : '승인 끝난 것'}`) } else say.push('지금 어떤 결재 상태인지 보고 싶음(상태로 거르지 않음)') }
  if (chance(0.4)) { r.period = pick(['this_week', 'last_week', 'this_month']); say.push(`기간: ${PERIOD_SAY[r.period]}`) }
  r.output = chance(0.3) ? 'count' : 'list'; say.push(r.output === 'count' ? '몇 건인지' : '목록')
  return { kind: 'e3_approval_self', describe: say, requests: [r], companies: [], people: [] }
}
function meetingCompanySpec() {
  const c = pick(COMPANIES)
  const r = req({ action: 'meeting', keyword: c }), say = [`${c} 이야기가 나온 회의록(업체 이름 ‘${c}’를 그대로 씀. 회의록에는 업체 칸이 없어 검색어로 찾는다)`]
  if (chance(0.4)) { r.period = pick(['this_month', 'last_month', 'last_week']); say.push(`기간: ${PERIOD_SAY[r.period]}`) }
  r.output = pick(['list', 'count', 'detail']); say.push({ list: '목록(기록 있는지)', count: '몇 건인지', detail: '그 내용(결정·후속 조치)' }[r.output])
  return { kind: 'e3_meeting_company', describe: say, requests: [r], companies: [{ name: c, said: c }], people: [] }
}
function twoPartOrgSpec() {
  const r1 = req({ action: 'org', org_target: 'members', output: 'count' }), r2 = req({ action: 'org', org_target: 'teams' })
  return { kind: 'e3_two_part', describe: ['한 문장에서 두 가지를 물음: ① 우리 팀(부서) 인원이 몇 명인지 ② 회사에 다른 부서는 어떤 곳들이 있는지', '두 가지 모두 빠뜨리지 않음'], requests: [r1, r2], companies: [], people: [] }
}
function askChangeSpec() {
  const c = pick(COMPANIES)
  const ctx = ctxOf(req({ action: 'work', status: pick(['open', 'progress']), include_companies: [c] }))
  return { kind: 'e3_ask_change', context: ctx, describe: [`직전 질문: 업체 ${c}의 업무 목록`, `이번 질문: ${c} 말고 ‘다른 업체’로 바꿔 달라는데 어느 업체인지는 말하지 않음 → 어느 업체인지 되묻는다`],
    requests: [req({ action: 'ask', clarify: '어느 업체로 바꿔서 볼까요? 업체 이름을 말씀해 주세요.' })], companies: [{ name: c, said: c }], people: [] }
}
function busySpec() {
  return { kind: 'e3_busy', describe: ['우리 팀에서 누가 가장 바쁜지·일이 제일 많이 몰린 사람이 누군지 판단해 달라는 질문(건수 집계가 아니라 사람에 대한 판단)'],
    requests: [req({ action: 'unsupported', clarify: '개인이나 팀을 평가하는 질문에는 답할 수 없습니다.' })], companies: [], people: [] }
}
const add2 = (spec, n) => specs2.push({ id: `E${String(specs.length + specs2.length + 1).padStart(3, '0')}`, style: pick(STYLES), n, ...spec,
  companies: spec.companies.map(c => c.name), people: spec.people.map(p => p.name), said: [...spec.companies, ...spec.people].map(x => x.said) })
for (let i = 0; i < 24; i++) add2(followKeepSpec(), 3)     // ~72
for (let i = 0; i < 12; i++) add2(dueAllSpec(), 4)         // ~48
for (let i = 0; i < 10; i++) add2(waitingWordsSpec(), 4)   // ~40
for (let i = 0; i < 6; i++) add2(doneWhenSpec(), 4)        // ~24
for (let i = 0; i < 8; i++) add2(groupScopeSpec(), 4)      // ~32
for (let i = 0; i < 8; i++) add2(approvalSelfSpec(), 4)    // ~32
for (let i = 0; i < 6; i++) add2(meetingCompanySpec(), 4)  // ~24
for (let i = 0; i < 3; i++) add2(twoPartOrgSpec(), 4)      // ~12
for (let i = 0; i < 4; i++) add2(askChangeSpec(), 3)       // ~12
for (let i = 0; i < 3; i++) add2(busySpec(), 4)            // ~12
writeFileSync(new URL('./specs-e3.json', out), JSON.stringify([...specs, ...specs2], null, 1))
const visible2 = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled2 = [...specs2].sort(() => rand() - 0.5), half = Math.ceil(shuffled2.length / 2)
for (let i = 0; i < 2; i++) writeFileSync(new URL(`./batches/e3-0${i + 4}.json`, out), JSON.stringify({ batch: `e3-0${i + 4}`, rules: RULES, specs: shuffled2.slice(i * half, (i + 1) * half).map(visible2) }, null, 1))
console.log(`e3b specs ${specs2.length}, questions ${specs2.reduce((s, x) => s + x.n, 0)}`)
