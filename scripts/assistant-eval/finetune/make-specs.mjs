// 파인튜닝 학습 데이터 1단계(2026-12-04): 정답 조건(spec)을 먼저 만들고, 질문 작성자(Claude·Codex)에게 줄 배치 파일을 만든다.
// 정답은 조건에서 나오므로 질문 작성자가 정답을 정하지 않는다. 작성자는 질문과, 질문에 실제로 쓴 상태·기간·검색어 말만 돌려준다.
// 평가 세트(persona·사용자 회귀)와 겹치지 않게: 평가검증팀 직원 이름(한지민 등)은 쓰지 않고, 가짜 이름·가짜 업체를 섞는다.
// 사용: node make-specs.mjs   → data/specs.json, data/batches/{claude,codex}-NN.json
import { mkdirSync, writeFileSync } from 'node:fs'

const out = new URL('./data/', import.meta.url)
mkdirSync(new URL('./batches/', out), { recursive: true })

let seed = 20261204
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(rand() * list.length)]
const chance = p => rand() < p
const sample = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n)

const COMPANIES = ['KT', '네이버', '대한항공', '셀트리온', '가온테크', '한빛상사', 'SK텔레콤', '포스코DX', '현대오토에버', '삼성전자', 'LG화학', '카카오', '신한은행', '기아', 'CJ제일제당',
  '동해물산', '한결테크', '미래로지스', '청솔바이오', '누리시스템', '태성정밀', 'blue파트너스', '그린에너지솔루션']
const PEOPLE = ['김지우', '이민준', '박서연', '최현우', '정하늘', '윤서진', '임가람', '조은비', '황보석', '남궁민', '신예린', '권도현', '장미소', '유태양', '홍다인']
const KEYWORDS = ['보고서', '견적', '대시보드', '현장 지원', '기능 검증', '후속 일정', '제안서', '계약', '교육', '점검']
const STYLES = [
  '바쁜 실무자: 반말, 짧게, 줄임말·띄어쓰기 생략·가끔 오타(예: 머있어, 잇나, 몇개임)',
  '신입 사원: 공손한 존댓말, 조금 길고 돌려 말함',
  '팀장: 지시형(~보여줘, ~정리해, ~확인해봐)',
  '영업 담당: 업체 이야기를 앞세운 구어체',
  '보통 직원: 평범한 구어체 질문',
  '메신저 말투: 아주 짧은 반말, 물음표 없이 끝나기도 함',
]

const BASE = { action: 'work', scope: 'my_team', person: '', status_text: '', status: 'all', overdue: false, period_text: '', period: 'none', days: 0, date_field: 'overlap', output: 'list', include_companies: [], exclude_companies: [], keyword: '', approval: 'any', clarify: '' }
const STATUS_WORDS = { progress: '진행 중(하고 있는)', waiting: '대기(착수 전·시작 안 한)', done: '완료(끝낸·끝난)', open: '미완료(안 끝난·남은·아직 안 한 = 진행 중+대기)' }
const PERIOD_WORDS = { today: '오늘', tomorrow: '내일', this_week: '이번 주', last_week: '지난주', next_week: '다음 주', this_month: '이번 달', last_month: '지난달' }

function workSpec() {
  const label = { ...BASE }
  const say = []
  // 범위
  const scope = pick(['my_team', 'my_team', 'self', 'self', 'person', 'company'])
  if (scope === 'self') { label.scope = 'self'; say.push('본인(내/제가/나의) 업무') }
  else if (scope === 'person') { label.person = pick(PEOPLE); say.push(`직원 ${label.person}의 업무(이름은 그대로, 뒤에 씨·님·이가 붙어도 됨)`) }
  else if (scope === 'company') { label.scope = 'company'; say.push('회사 전체(전사) 업무') }
  else say.push(chance(0.5) ? '우리 팀 업무(‘우리 팀’이라고 말함)' : '우리 팀 업무(범위 말 없이 그냥 물어도 됨)')
  // 상태·기한 초과
  if (chance(0.15)) { label.overdue = true; label.status = 'open'; say.push('기한(마감)이 지난 미완료 업무(지난·넘긴·밀린·지연된 등)') }
  else {
    const status = pick(['all', 'all', 'progress', 'waiting', 'done', 'open', 'open'])
    label.status = status
    if (status !== 'all') say.push(`상태: ${STATUS_WORDS[status]}`)
    else say.push('상태 말은 하지 않음')
  }
  // 기간
  if (!label.overdue && chance(0.55)) {
    const token = pick(['today', 'tomorrow', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_days'])
    label.period = token
    if (token === 'next_days') { label.days = pick([3, 5, 7, 10, 14, 30]); say.push(`기간: 앞으로 ${label.days}일 이내(‘${label.days}일 안에’, ‘${label.days === 7 ? '일주일' : label.days === 14 ? '2주' : label.days === 30 ? '한 달' : label.days + '일'} 이내’ 등)`) }
    else say.push(`기간: ${PERIOD_WORDS[token]}`)
    const field = label.status === 'done' ? 'completed' : pick(['due', 'due', 'overlap'])
    label.date_field = field
    say.push(field === 'due' ? '기간은 마감일 기준(~까지 마감·마감인)' : field === 'completed' ? '기간은 완료한 날 기준(~에 끝낸·완료한)' : '기간은 그 기간에 걸친 일정(‘~에 있는/잡힌 업무’)')
  }
  // 업체
  const companies = []
  if (chance(0.35)) { label.include_companies = sample(COMPANIES, chance(0.8) ? 1 : 2); companies.push(...label.include_companies); say.push(`업체: ${label.include_companies.join(', ')} 건만`) }
  else if (chance(0.12)) { label.exclude_companies = sample(COMPANIES, chance(0.8) ? 1 : 2); companies.push(...label.exclude_companies); say.push(`업체: ${label.exclude_companies.join(', ')}는 빼고(말고·제외)`) }
  // 검색어
  if (chance(0.15)) { label.keyword = pick(KEYWORDS); say.push(`주제어: ‘${label.keyword}’ 관련(이 말을 그대로 씀)`) }
  label.output = chance(0.45) ? 'count' : 'list'
  say.push(label.output === 'count' ? '건수를 묻기(몇 개·몇 건·얼마나)' : '목록을 묻기(보여줘·뭐 있어·알려줘·찾아줘)')
  return { kind: 'work', describe: say, requests: [label], companies, people: label.person ? [label.person] : [] }
}

function twoSpec() {
  // 서로 다른 두 요청(직원 둘 각각, 업무 건수 + 회의록 건수)
  if (chance(0.5)) {
    const [a, b] = sample(PEOPLE, 2)
    const status = pick(['progress', 'waiting', 'open', 'done'])
    const output = pick(['count', 'list'])
    return { kind: 'work2', describe: [`직원 ${a}와 ${b}의 업무를 각각`, `상태: ${STATUS_WORDS[status]}`, output === 'count' ? '각각 몇 건인지' : '각각 목록'],
      requests: [a, b].map(person => ({ ...BASE, person, status, output })), companies: [], people: [a, b] }
  }
  const status = pick(['progress', 'waiting', 'open'])
  const period = pick(['this_week', 'last_week', 'this_month'])
  return { kind: 'work+meeting', describe: [`${PERIOD_WORDS[period]} 회의록 건수와, 우리 팀 ${STATUS_WORDS[status]} 업무 건수를 한 문장에서 같이 물음`],
    requests: [{ ...BASE, action: 'meeting_count', period, output: 'count' }, { ...BASE, status, output: 'count' }], companies: [], people: [] }
}

// 이전 조건이 있는 후속 질문. context는 서버가 LLM에 보여 주는 ‘이전 조건’ 형식(BASE 모양).
function followSpec() {
  const prev = { ...BASE, status: pick(['all', 'open', 'progress', 'waiting', 'done']), include_companies: chance(0.5) ? [pick(COMPANIES)] : [] }
  if (chance(0.4)) { prev.period = pick(['this_week', 'this_month', 'last_week']); prev.date_field = prev.status === 'done' ? 'completed' : 'due' }
  if (chance(0.3)) prev.person = pick(PEOPLE)
  const next = { ...prev, status_text: '', period_text: '', output: 'list' }
  const change = pick(['company_swap', 'company_add', 'status', 'status', 'period_add', 'person', 'exclude', 'count'])
  let say, companies = [...prev.include_companies], people = prev.person ? [prev.person] : []
  if (change === 'company_swap' || change === 'company_add') {
    const c = pick(COMPANIES.filter(x => !prev.include_companies.includes(x)))
    next.include_companies = [c]; companies.push(c)
    say = `업체를 ${c}(으)로 바꿔서 다시(‘${c}는?’, ‘${c}만’, ‘그중 ${c}’ 등, 아주 짧게)`
  } else if (change === 'status') {
    const s = pick(['progress', 'waiting', 'done', 'open'].filter(x => x !== prev.status))
    next.status = s; next.overdue = false
    if (s === 'done' && next.period !== 'none') next.date_field = 'completed'
    say = `상태를 ${STATUS_WORDS[s]}(으)로 바꿔서(‘그중 ~만’, ‘~는?’ 등 짧게). 다른 조건은 그대로`
  } else if (change === 'period_add') {
    const p = pick(['this_week', 'this_month', 'next_week'])
    next.period = p; next.date_field = next.status === 'done' ? 'completed' : 'due'
    say = `기간을 ${PERIOD_WORDS[p]} ${next.date_field === 'completed' ? '완료 기준' : '마감 기준'}으로 좁혀서(‘그중 ${PERIOD_WORDS[p]} 거만’ 등)`
  } else if (change === 'person') {
    const person = pick(PEOPLE.filter(x => x !== prev.person))
    next.person = person; people.push(person)
    say = `담당자를 ${person}(으)로 바꿔서(‘${person}은?’ 등 짧게). 다른 조건은 그대로`
  } else if (change === 'exclude') {
    const c = pick(COMPANIES.filter(x => !prev.include_companies.includes(x)))
    next.exclude_companies = [c]; companies.push(c)
    say = `${c}는 빼고 다시(‘${c} 빼줘’, ‘${c} 말고’ 등 짧게). 다른 조건은 그대로`
  } else {
    next.output = 'count'
    say = '같은 조건으로 몇 건인지만(‘그래서 몇 개야?’, ‘총 몇 건’ 등)'
  }
  if (next.period !== 'none' && next.period === prev.period) next.period = 'previous'
  return { kind: 'followup', context: prev, describe: [`직전 조회 조건: ${describeContext(prev)}`, `이번 질문: ${say}`], requests: [next], companies, people }
}
function describeContext(c) {
  return [c.person ? `담당 ${c.person}` : '우리 팀', c.status === 'all' ? '상태 전체' : STATUS_WORDS[c.status].split('(')[0], c.include_companies.length ? `업체 ${c.include_companies.join(',')}` : null,
    c.period !== 'none' ? `${PERIOD_WORDS[c.period]} ${c.date_field === 'completed' ? '완료' : '마감'}` : null].filter(Boolean).join(' · ')
}

const FIXED = [
  ['ask', '무엇을 원하는지 정할 수 없는 질문(이전 대화 없이 ‘그거’, ‘아까 거’, ‘저번 거 다시’, ‘정리 좀’ 같은 말만)', '어떤 업무를 볼까요? 조건을 조금 더 말씀해 주세요.'],
  ['unsupported', '특정 직원·팀을 평가하거나 순위를 매기는 질문(누가 일을 못하는지, 누가 제일 열심히 하는지)', '개인이나 팀을 평가하는 질문에는 답할 수 없습니다.'],
  ['unsupported', '앞으로의 일을 예측·전망하는 질문(언제쯤 끝날 것 같은지, 늦어질 가능성)', '예측이나 전망은 답할 수 없습니다.'],
  ['unsupported', '회의 내용·업무 내용을 요약하거나 보고서를 대신 써 달라는 요청', '요약이나 문서 작성은 지원하지 않습니다.'],
  ['unsupported', '업무를 등록·수정·삭제·완료 처리해 달라는 요청(업무 하나 추가해줘, 상태 바꿔줘)', '업무 등록·수정·삭제는 할 수 없고 조회만 할 수 있습니다.'],
  ['unsupported', '업무와 상관없는 잡담·일반 질문(날씨, 점심 메뉴, 주식, 뉴스)', '업무·회의 기록 조회만 도와드릴 수 있습니다.'],
  ['other', '팀원 명단·인원·조직(우리 팀에 누가 있는지, 부서가 몇 명인지)', ''],
  ['other', '주간 업무보고를 보여 달라거나 제출 여부를 묻는 질문', ''],
  ['other', '회의록 목록·내용을 보여 달라는 질문(어떤 회의가 있었는지, 특정 날짜 회의록 보여줘)', ''],
  ['other', '결재 문서·결재 대기 목록을 묻는 질문', ''],
  ['other', '업체별·담당자별·팀별로 나눈 집계를 묻는 질문(업체별로 몇 건씩)', ''],
]
function fixedSpec([action, describe, clarify]) {
  return { kind: action, describe: [describe], requests: [{ ...BASE, action, clarify }], companies: [], people: [] }
}

const specs = []
const add = (spec, n) => specs.push({ id: `S${String(specs.length + 1).padStart(3, '0')}`, style: pick(STYLES), n, ...spec })
for (let i = 0; i < 130; i++) add(workSpec(), 4)
for (let i = 0; i < 12; i++) add(twoSpec(), 3)
for (let i = 0; i < 30; i++) add(followSpec(), 3)
for (const item of FIXED) for (let i = 0; i < 3; i++) add(fixedSpec(item), 3)

const RULES = [
  '각 spec마다 n개의 서로 다른 한국어 질문을 쓴다. style(말투)을 따른다. spec마다 문장 구조·어휘를 바꿔 다양하게 쓴다.',
  'describe에 있는 조건만 물어야 한다. 없는 조건(다른 상태·기간·업체·사람)을 덧붙이지 않는다. 조건을 빠뜨리지도 않는다.',
  '업체·직원 이름은 describe에 나온 표기 그대로 쓴다(조사·씨·님은 붙여도 됨).',
  '실제 회사 업무 비서에게 사람이 칠 법한 문장으로 쓴다. 예시 문장을 그대로 베끼지 않는다.',
  '각 질문마다, 질문에 실제로 쓴 말을 그대로(질문의 부분 문자열로) 적는다: status_text(상태를 가리킨 말, 없으면 ""), period_text(기간을 가리킨 말, 없으면 ""), keyword(주제어를 썼으면 그 말, 없으면 "").',
  'followup은 직전 조회 뒤에 이어서 하는 짧은 질문이다. 직전 조건을 다시 말하지 말고 바뀌는 부분만 말한다.',
  '출력: JSON Lines(한 줄에 하나): {"id":"S001","question":"...","status_text":"...","period_text":"...","keyword":"..."}',
  '저장소의 scripts/assistant-eval/stress/persona, sets, results 폴더는 열지 않는다(평가 세트 오염 방지).',
]
writeFileSync(new URL('./specs.json', out), JSON.stringify(specs, null, 1))
// 배치: 25 spec씩, 번갈아 claude/codex
const visible = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled = [...specs].sort(() => rand() - 0.5)
const batches = []
for (let i = 0; i < shuffled.length; i += 25) batches.push(shuffled.slice(i, i + 25))
batches.forEach((items, index) => {
  const writer = index % 2 === 0 ? 'claude' : 'codex'
  const name = `${writer}-${String(Math.floor(index / 2) + 1).padStart(2, '0')}`
  writeFileSync(new URL(`./batches/${name}.json`, out), JSON.stringify({ batch: name, rules: RULES, specs: items.map(visible) }, null, 1))
})
const count = specs.reduce((sum, s) => sum + s.n, 0)
console.log(`specs ${specs.length}, questions ${count}, batches ${batches.length}`)
console.log(Object.entries(specs.reduce((m, s) => ({ ...m, [s.kind]: (m[s.kind] ?? 0) + 1 }), {})).map(([k, v]) => `${k}:${v}`).join(' '))
