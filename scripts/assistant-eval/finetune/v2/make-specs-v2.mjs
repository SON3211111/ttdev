// 스키마 v2 학습 데이터 1단계(2026-12-04): 정답 조건(spec) → 질문 작성자(Claude·Codex) 배치.
// v1(make-specs.mjs)과 같은 방식: 정답은 spec에서 나오고, 작성자는 질문과 질문에 실제로 쓴 말(상태·기간·주제어)만 돌려준다.
// 구성(사용자 합의 2026-12-04): 업무 35 · 회의록 20 · 업무보고 12 · 조직 10 · ask/unsupported 13 · 나머지 헷갈리는 쌍,
//   후속 질문은 각 대상에 섞는다(대상이 바뀌는 후속 포함). 비교·정렬·묶음 건수·별칭 포함.
// 평가 세트 오염 방지: 평가검증팀 직원 이름(한지민 등)은 쓰지 않는다. persona·R{N}·blind 문장은 2단계에서 다시 거른다.
// 사용: node v2/make-specs-v2.mjs → v2/data/specs.json, v2/data/batches/{claude,codex}-NN.json
import { mkdirSync, writeFileSync } from 'node:fs'
import { BASE_V2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'

const out = new URL('./data/', import.meta.url)
mkdirSync(new URL('./batches/', out), { recursive: true })

let seed = 20261205
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(rand() * list.length)]
const chance = p => rand() < p
const sample = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n)

import { ALIASED, COMPANIES, PEOPLE } from './names-v2.mjs'
import { givenName } from '../../../../backend-next/team/assistant-aliases.mjs'
const TEAMS = ['기술영업 1팀', '솔루션개발 2팀', '경영지원팀', '품질관리팀', '데이터플랫폼팀', '고객성공팀']
const WORK_KEYWORDS = ['견적', '대시보드', '현장 지원', '기능 검증', '후속 일정', '제안서', '계약', '교육', '점검']
const TEAM_FILTERS = [['기술영업', '기술영업으로 시작하는'], ['서울지사', '지사 이름'], ['솔루션개발', '솔루션개발 몇 팀들'], ['연구소', '연구소 이름']]
const UNKNOWN_COMPANIES = ['다온상사', '하람물류', '세움테크', '온새미로', '바른정보', '새길산업']
const MEETING_KEYWORDS = ['장애', '일정 지연', '착수 순서', '예산', '채용', '고객 요청', '배포']
const STYLES = [
  '바쁜 실무자: 반말, 짧게, 줄임말·띄어쓰기 생략·가끔 오타(예: 머있어, 잇나, 몇개임)',
  '신입 사원: 공손한 존댓말, 조금 길고 돌려 말함',
  '팀장: 지시형(~보여줘, ~정리해, ~확인해봐)',
  '영업 담당: 업체 이야기를 앞세운 구어체',
  '보통 직원: 평범한 구어체 질문',
  '메신저 말투: 아주 짧은 반말, 물음표 없이 끝나기도 함',
  '다른 부서 직원: 조금 격식 있는 말투, 부서 이름을 자주 말함',
]
const STATUS_WORDS = { progress: '진행 중(하고 있는)', waiting: '대기(착수 전·시작 안 한)', done: '완료(끝낸·끝난)', open: '미완료(안 끝난·남은·아직 안 한 = 진행 중+대기)' }
const PERIOD_WORDS = { today: '오늘', tomorrow: '내일', this_week: '이번 주', last_week: '지난주', next_week: '다음 주', this_month: '이번 달', last_month: '지난달' }
const req = fields => ({ ...BASE_V2, ...fields })

// 이름 말하기: 정식 이름 또는 별칭(작성자에게 그 표기를 쓰라고 지시)
function companyPhrase(name) {
  if (ALIASED[name] && chance(0.3)) return { name, said: ALIASED[name], text: `${name}(질문에는 ‘${ALIASED[name]}’라고 부름)` }
  return { name, said: name, text: name }
}
function personPhrase(name) {
  if (givenName(name).length >= 2 && chance(0.3)) { const said = `${givenName(name)}${pick(['씨', '님'])}`; return { name, said, text: `직원 ${name}(질문에는 성을 빼고 ‘${said}’라고 부름)` } }
  return { name, said: name, text: `직원 ${name}(이름 그대로, 뒤에 씨·님·이가 붙어도 됨)` }
}

// ── 업무 ──
function workConditions(r, say, names) {
  const scope = pick(['my_team', 'my_team', 'self', 'self', 'person', 'company', 'team'])
  if (scope === 'self') { r.scope = 'self'; say.push('본인(내/제가/나의) 업무') }
  else if (scope === 'person') { const p = personPhrase(pick(PEOPLE)); r.person = p.name; names.people.push(p); say.push(`${p.text}의 업무`) }
  else if (scope === 'company') { r.scope = 'company'; say.push('회사 전체(전사) 업무') }
  else if (scope === 'team') { r.team = pick(TEAMS); say.push(`다른 팀 ${r.team}의 업무(팀 이름 그대로)`) }
  else say.push(chance(0.5) ? '우리 팀 업무(‘우리 팀’이라고 말함)' : '우리 팀 업무(범위 말 없이 그냥 물어도 됨)')
  if (chance(0.15)) { r.overdue = true; r.status = 'open'; say.push('기한(마감)이 지난 미완료 업무(지난·넘긴·밀린·지연된 등)') }
  else {
    r.status = pick(['all', 'all', 'progress', 'waiting', 'done', 'open', 'open'])
    say.push(r.status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[r.status]}`)
  }
  if (!r.overdue && chance(0.5)) {
    r.period = pick(['today', 'tomorrow', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_days'])
    if (r.status === 'done' && ['tomorrow', 'next_week', 'next_days'].includes(r.period)) r.period = pick(['this_week', 'last_week', 'this_month', 'last_month'])
    if (r.period === 'next_days') { r.days = pick([3, 5, 7, 10, 14, 30]); say.push(`기간: 앞으로 ${r.days}일 이내(‘${r.days}일 안에’ 등)`) }
    else say.push(`기간: ${PERIOD_WORDS[r.period]}`)
    r.date_field = r.status === 'done' ? 'completed' : pick(['due', 'due', 'overlap'])
    say.push(r.date_field === 'due' ? '기간은 마감일 기준(~까지 마감·마감인; 미완료면 ‘이번 주 남은 업무’처럼 기간 말만 써도 됨) — ‘잡힌·걸린·일정·~에 있는’은 쓰지 않음' : r.date_field === 'completed' ? '기간은 완료한 날 기준(~에 끝낸·완료한)' : (r.status === 'open' ? '기간은 그 기간에 걸친 일정 — 반드시 ‘잡힌·걸린·일정·~에 있는’ 중 하나를 쓰고 ‘마감·까지’는 쓰지 않음' : '기간은 그 기간에 걸친 일정(‘~에 있는/잡힌 업무’)'))
  }
  if (chance(0.3)) { const cs = sample(COMPANIES, chance(0.85) ? 1 : 2).map(companyPhrase); r.include_companies = cs.map(c => c.name); names.companies.push(...cs); say.push(`업체: ${cs.map(c => c.text).join(', ')} 건만`) }
  else if (chance(0.1)) { const c = companyPhrase(pick(COMPANIES)); r.exclude_companies = [c.name]; names.companies.push(c); say.push(`업체: ${c.text}는 빼고(말고·제외)`) }
  if (chance(0.12)) { r.keyword = pick(WORK_KEYWORDS); say.push(`주제어: ‘${r.keyword}’ 관련(이 말을 그대로 씀)`) }
}
function workSpec() {
  const r = req({ action: 'work' }), say = [], names = { companies: [], people: [] }
  workConditions(r, say, names)
  const shape = rand()
  if (shape < 0.22 && r.scope !== 'self' && !r.person) {
    r.output = 'group_count'; r.group_by = pick(['person', 'company', 'status', ...(r.scope === 'company' ? ['team'] : [])])
    if (r.group_by === 'company') { r.include_companies = []; r.exclude_companies = []; names.companies = []; say.splice(0, say.length, ...say.filter(s => !s.startsWith('업체'))) }
    say.push(`${{ person: '담당자별', company: '업체별', status: '상태별', team: '팀별' }[r.group_by]}로 나눈 건수를 묻기(~별로 몇 건씩)`)
  } else if (shape < 0.34) {
    r.output = 'list'; r.sort = pick(['due_asc', 'due_asc', 'due_desc'])
    say.push(r.sort === 'due_asc' ? '마감이 빠른(먼저 오는·급한) 순서로 보여 달라고' : '마감이 늦은(먼) 순서로 보여 달라고')
  } else {
    r.output = chance(0.45) ? 'count' : 'list'
    say.push(r.output === 'count' ? '건수를 묻기(몇 개·몇 건·얼마나)' : '목록을 묻기(보여줘·뭐 있어·알려줘·찾아줘)')
  }
  return { kind: r.output === 'group_count' ? 'work_group' : r.sort !== 'none' ? 'work_sort' : 'work', describe: say, requests: [r], ...names }
}
function compareSpec() {
  const names = { companies: [], people: [] }
  const status = pick(['progress', 'waiting', 'open', 'done'])
  const byCompany = chance(0.4)
  const targets = byCompany ? sample(COMPANIES, 2).map(companyPhrase) : sample(PEOPLE, 2).map(personPhrase)
  ;(byCompany ? names.companies : names.people).push(...targets)
  const due = status !== 'done' && chance(0.4)
  const requests = targets.map(t => req({ action: 'work', status, ...(byCompany ? { include_companies: [t.name] } : { person: t.name }), ...(due ? { sort: 'due_asc' } : {}) }))
  return { kind: 'work_compare', requests, ...names,
    describe: [`${targets.map(t => t.text).join('와 ')}를 비교(“A랑 B 중 …”)`, `상태: ${STATUS_WORDS[status]}`, due ? '어느 쪽 마감이 먼저 오는지' : '어느 쪽이 더 많은지(건수 비교)'] }
}

// ── 회의록 ──
function meetingSpec() {
  const r = req({ action: 'meeting' }), say = [], names = { companies: [], people: [] }
  if (chance(0.15)) { r.team = pick(TEAMS); say.push(`다른 팀 ${r.team}의 회의록`) }
  else if (chance(0.1)) { r.scope = 'company'; say.push('회사 전체(전 부서) 회의록') }
  else say.push('우리 팀 회의록(범위 말은 해도 되고 안 해도 됨)')
  if (chance(0.45)) { r.meeting_kind = pick(['daily', 'weekly']); say.push(r.meeting_kind === 'daily' ? '일일회의(데일리)' : '주간회의(위클리)') }
  if (chance(0.6)) { r.period = pick(['today', 'this_week', 'last_week', 'this_month', 'last_month']); say.push(`기간: ${PERIOD_WORDS[r.period]}`) }
  const shape = pick(['count', 'list', 'detail', 'detail', 'keyword', 'approval', 'approval', 'mine'])
  if (shape === 'keyword') { r.keyword = pick(MEETING_KEYWORDS); r.output = pick(['list', 'detail', 'count']); say.push(`‘${r.keyword}’ 이야기가 나온 회의록(이 말을 그대로 씀)`, { list: '목록', detail: '그 내용(결정·후속 조치)', count: '몇 건인지' }[r.output]) }
  else if (shape === 'approval') { r.approval = pick(['PENDING', 'PENDING', 'DRAFT', 'APPROVED']); r.output = pick(['count', 'list']); say.push(`결재 상태: ${{ PENDING: '결재 대기(상신했는데 아직 승인 안 남)', DRAFT: '초안(임시 저장, 아직 상신 안 함)', APPROVED: '승인 완료' }[r.approval]}`, r.output === 'count' ? '몇 건인지' : '목록') }
  else if (shape === 'mine') { r.approval = 'MINE'; r.scope = 'my_team'; r.team = ''; r.output = pick(['count', 'list']); say.splice(0, 1); say.push('내가 결재(승인)해야 할 회의록', r.output === 'count' ? '몇 건인지' : '목록') }
  else { r.output = shape; say.push({ count: '몇 건인지', list: '어떤 회의가 있었는지 목록', detail: chance(0.35) ? pick(['누가 작성했는지(올렸는지)', '누가 결재(승인)했는지', '결재가 어디까지 갔는지와 작성자']) : '회의 내용(무엇을 결정했는지·후속 조치·안건)' }[shape]) }
  if (r.output === 'list' && chance(0.2)) { r.sort = 'recent'; say.push('최신 것부터') }
  return { kind: r.approval === 'MINE' ? 'meeting_mine' : r.approval !== 'any' ? 'meeting_approval' : 'meeting', describe: say, requests: [r], ...names }
}

// ── 업무보고 ──
function reportSpec() {
  const r = req({ action: 'report' }), say = [], names = { companies: [], people: [] }
  if (chance(0.5)) { r.period = pick(['this_week', 'last_week']); say.push(`기간: ${PERIOD_WORDS[r.period]}`) } else say.push('기간 말 없음(이번 주로 본다)')
  const shape = pick(['missing', 'missing', 'submitted', 'person_status', 'content_self', 'content_team', 'content_person'])
  if (shape === 'missing' || shape === 'submitted') {
    r.report_target = shape
    if (chance(0.25)) { r.team = pick(TEAMS); say.push(`${r.team}의`) } else if (chance(0.2)) { r.scope = 'company'; say.push('회사 전체(전 부서)의') } else say.push('우리 팀의')
    r.output = chance(0.4) ? 'count' : 'list'
    const rate = shape === 'submitted' && r.output === 'count' && chance(0.4)
    say.push(...(rate ? ['업무보고(주간보고) 제출률(낸 사람 수와 전체 인원)'] : [`업무보고(주간보고)를 ${shape === 'missing' ? '안 낸(미제출) 사람' : '낸(제출한) 사람'}`, r.output === 'count' ? '몇 명인지' : '누구인지(명단)']))
  } else if (shape === 'person_status') {
    const p = personPhrase(pick(PEOPLE)); names.people.push(p); r.person = p.name; r.report_target = 'submitted'; r.output = 'list'
    say.push(`${p.text}가 업무보고를 냈는지(제출 여부)`)
  } else {
    r.report_target = 'content'; r.output = 'detail'
    if (shape === 'content_self') { r.scope = 'self'; say.push('내(본인) 업무보고 내용') }
    else if (shape === 'content_person') { const p = personPhrase(pick(PEOPLE)); names.people.push(p); r.person = p.name; say.push(`${p.text}의 업무보고 내용(무엇을 했고 이슈가 뭔지)`) }
    else say.push('우리 팀 업무보고 내용(팀 보고에 적힌 실적·이슈·계획)')
  }
  return { kind: 'report', describe: say, requests: [r], ...names }
}

// ── 조직 ──
function orgSpec() {
  const r = req({ action: 'org' }), say = [], names = { companies: [], people: [] }
  const shape = pick(['members', 'members', 'count', 'count', 'teams', 'team_members', 'whois', 'whois', 'teams_filter', 'teams_filter'])
  if (shape === 'teams') { r.org_target = 'teams'; r.output = 'list'; say.push('회사에 어떤 부서(팀)가 있는지 목록') }
  else if (shape === 'teams_filter') { const [kw, hint] = pick(TEAM_FILTERS); r.org_target = 'teams'; r.output = 'list'; r.keyword = kw; say.push(`이름에 ‘${kw}’가 들어간 부서들(${hint}, ‘${kw}’를 그대로 씀)`) }
  else if (shape === 'whois') { const p = personPhrase(pick(PEOPLE)); r.org_target = 'members'; r.person = p.name; names.people.push(p); say.push(`${p.text}가 어느 부서(팀) 소속인지·직책이 뭔지`) }
  else {
    r.org_target = 'members'; r.output = shape === 'count' ? 'count' : 'list'
    if (shape === 'team_members' || chance(0.3)) { r.team = pick(TEAMS); say.push(`${r.team}`) }
    else if (chance(0.3)) { r.scope = 'company'; say.push('회사 전체') } else say.push('우리 팀')
    say.push(r.output === 'count' ? '인원이 몇 명인지' : '누가 있는지(팀원 명단)')
  }
  return { kind: 'org', describe: say, requests: [r], ...names }
}

// ── 헷갈리는 쌍: 업무 이름에 ‘보고서·회의·결재’가 들어간 업무 질문(action=work, keyword) ──
function confusableSpec() {
  const [keyword, hint] = pick([['보고서', '‘보고서’ 작성 업무(업무보고가 아니라 업무 이름에 보고서가 들어간 업무)'], ['회의 준비', '‘회의 준비’ 업무(회의록이 아니라 회의 준비라는 업무)'],
    ['결재 문서', '‘결재 문서’ 작성·정리 업무(회의록 결재가 아니라 그런 이름의 업무)'], ['주간 보고', '‘주간 보고’ 자료 만드는 업무(업무보고 제출이 아니라 그 이름의 업무)']])
  const r = req({ action: 'work', keyword, status: pick(['all', 'open', 'progress']), output: pick(['list', 'count']) })
  return { kind: 'confusable', describe: [hint, `주제어 ‘${keyword}’를 그대로 씀`, r.status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[r.status]}`, r.output === 'count' ? '몇 건인지' : '목록'], requests: [r], companies: [], people: [] }
}

// ── 등록되지 않은 업체 이름: include_companies가 아니라 keyword(서버가 ‘찾지 못함 0건’으로 정직하게 답한다) ──
function unknownCompanySpec() {
  const name = pick(UNKNOWN_COMPANIES)
  const r = req({ action: 'work', keyword: name, status: pick(['all', 'open', 'progress', 'done']), output: pick(['list', 'count']) })
  return { kind: 'unknown_company', describe: [`업체 ‘${name}’ 관련 업무(이 이름 그대로; 실제로는 등록되지 않은 업체)`, r.status === 'all' ? '상태 말은 하지 않음' : `상태: ${STATUS_WORDS[r.status]}`, r.output === 'count' ? '몇 건인지' : '목록'], requests: [r], companies: [], people: [] }
}

// ── 후속 질문: 이전 조건(v2 요청) + 바뀐 부분. context는 LLM이 보는 ‘이전 조건’(shownContextV2 모양) ──
const strip = r => Object.fromEntries(Object.entries(r).filter(([k]) => !k.endsWith('_text') && k !== 'clarify'))
function followSpec() {
  const from = pick(['work', 'work', 'meeting', 'report', 'org', 'compare'])
  const names = { companies: [], people: [] }
  if (from === 'compare') {
    const base = compareSpec(); names.companies.push(...base.companies); names.people.push(...base.people)
    const change = pick(['status', 'period'])
    const next = base.requests.map(r => ({ ...r }))
    let say
    if (change === 'status') { const s = pick(['progress', 'waiting', 'done', 'open'].filter(x => x !== next[0].status)); next.forEach(r => { r.status = s; if (s === 'done') r.sort = 'none' }); say = `두 쪽 모두 상태를 ${STATUS_WORDS[s]}(으)로 바꿔서 다시 비교(‘그럼 ~는?’ 짧게)` }
    else { const p = pick(['this_week', 'this_month']); next.forEach(r => { r.period = p; r.date_field = r.status === 'done' ? 'completed' : 'due' }); say = `두 쪽 모두 ${PERIOD_WORDS[p]} 마감 기준으로 좁혀서(‘${PERIOD_WORDS[p]}만 보면?’ 짧게)` }
    return { kind: 'followup', context: base.requests.map(strip), describe: [`직전 질문: ${base.describe.join(' · ')}`, `이번 질문: ${say}`], requests: next, ...names }
  }
  const prevSpec = { work: workSpec, meeting: meetingSpec, report: reportSpec, org: orgSpec }[from]()
  // 묶음 건수·사람 소속 조회 뒤의 후속(‘그 팀은?’)은 답에만 나온 대상을 가리켜 스키마로 표현할 수 없다
  if (prevSpec.requests[0].output === 'group_count' || (from === 'org' && prevSpec.requests[0].person)) return followSpec()
  names.companies.push(...prevSpec.companies); names.people.push(...prevSpec.people)
  const prev = prevSpec.requests[0], next = { ...prev }
  let say
  const switchTo = chance(0.25) && ['work', 'meeting', 'report'].includes(from) && prev.period !== 'none' && prev.period !== 'next_days'
  if (switchTo) {
    const to = pick(['meeting', 'report', 'work'].filter(x => x !== from))
    Object.assign(next, req({ action: to, period: 'previous', output: to === 'report' ? 'list' : 'count', ...(to === 'report' ? { report_target: 'missing' } : {}), ...(to === 'work' ? { date_field: 'overlap' } : {}) }))
    say = `같은 기간의 ${{ meeting: '회의록이 몇 건인지', report: '업무보고 안 낸 사람', work: '업무가 몇 건인지' }[to]}(‘그 기간 ~는?’, ‘그때 ~는?’ 짧게, 기간을 다시 말하지 않음)`
  } else if (from === 'work') {
    const change = pick(['company', 'status', 'person', 'count', 'sort'])
    if (change === 'company') { const c = companyPhrase(pick(COMPANIES.filter(x => !prev.include_companies.includes(x)))); next.include_companies = [c.name]; next.exclude_companies = []; names.companies.push(c); say = `업체를 ${c.text}(으)로 바꿔서(‘${c.said}는?’, ‘그중 ${c.said}만’ 짧게)` }
    else if (change === 'status') { const s = pick(['progress', 'waiting', 'done', 'open'].filter(x => x !== prev.status)); next.status = s; next.overdue = false; if (s === 'done' && next.period !== 'none') { next.date_field = 'completed'; if (['tomorrow', 'next_week', 'next_days'].includes(next.period)) return followSpec() } say = `상태를 ${STATUS_WORDS[s]}(으)로 바꿔서(‘그중 ~만’ 짧게). 다른 조건은 그대로` }
    else if (change === 'person') { const p = personPhrase(pick(PEOPLE.filter(x => x !== prev.person))); next.person = p.name; next.scope = 'my_team'; next.team = ''; names.people.push(p); say = `담당자를 ${p.text}(으)로 바꿔서(‘${p.said}는?’ 짧게)` }
    else if (change === 'sort') { next.output = 'list'; next.sort = 'due_asc'; say = '같은 조건에서 마감 빠른 순으로(‘급한 순으로’ 짧게)' }
    else { next.output = 'count'; next.sort = 'none'; say = '같은 조건으로 몇 건인지만(‘그래서 몇 개야?’)' }
  } else if (from === 'meeting') {
    const change = pick(['detail', 'kind', 'period'].filter(c => c !== 'detail' || prev.output !== 'detail'))
    if (change === 'detail') { next.output = 'detail'; next.approval = prev.approval === 'MINE' ? 'any' : prev.approval; say = '방금 그 회의록들의 내용(뭐 결정했는지)(‘거기서 뭐 정했어?’ 짧게)' }
    else if (change === 'kind') { next.meeting_kind = prev.meeting_kind === 'daily' ? 'weekly' : 'daily'; say = `${next.meeting_kind === 'daily' ? '일일회의' : '주간회의'}로 바꿔서(‘~는?’ 짧게)` }
    else { next.period = pick(['this_week', 'last_week', 'this_month'].filter(p => p !== prev.period)); say = `기간을 ${PERIOD_WORDS[next.period]}(으)로 바꿔서(‘${PERIOD_WORDS[next.period]}는?’ 짧게)` }
  } else if (from === 'report') {
    if (prev.report_target === 'missing') { next.report_target = 'submitted'; say = '반대로 낸 사람은?(짧게)' }
    else if (prev.report_target === 'submitted' && !prev.person) { next.report_target = 'missing'; say = '그럼 안 낸 사람은?(짧게)' }
    else { next.period = prev.period === 'last_week' ? 'this_week' : 'last_week'; say = `${PERIOD_WORDS[next.period]} 것은?(짧게)` }
  } else {
    if (prev.org_target === 'teams') { next.team = pick(TEAMS); next.org_target = 'members'; next.output = 'list'; say = `그중 ${next.team}에는 누가 있는지(짧게)` }
    else { next.output = prev.output === 'count' ? 'list' : 'count'; say = next.output === 'count' ? '그래서 몇 명이야?' : '누군지 이름도 알려줘' }
  }
  if (next.period !== 'none' && next.period === prev.period && next.action === prev.action) next.period = 'previous'
  return { kind: `followup_${from}`, context: strip(prev), describe: [`직전 질문: ${prevSpec.describe.join(' · ')}`, `이번 질문: ${say}`], requests: [next], ...names }
}

// ── 묻지 못하는 질문 ──
const FIXED = [
  ['ask', '무엇을 원하는지 정할 수 없는 질문(이전 대화 없이 ‘그거’, ‘아까 거’, ‘저번 거 다시’, ‘정리 좀’ 같은 말만)', '무엇을 볼까요? 업무·회의록·업무보고·조직 중 어떤 것인지 조금 더 말씀해 주세요.'],
  ['ask', '대상이 업무인지 회의록인지 보고인지 알 수 없는 짧은 질문(‘이번 주 거 몇 개’, ‘KT 건 어떻게 됐어’ 처럼 무엇을 세는지 없음 — 업체·기간은 말해도 됨)', '업무·회의록·업무보고 중 무엇을 볼까요?'],
  ['unsupported', '특정 직원·팀을 평가하거나 순위를 매기는 질문(누가 일을 못하는지, 누가 제일 열심히 하는지)', '개인이나 팀을 평가하는 질문에는 답할 수 없습니다.'],
  ['unsupported', '앞으로의 일을 예측·전망하는 질문(언제쯤 끝날 것 같은지, 늦어질 가능성)', '예측이나 전망은 답할 수 없습니다.'],
  ['unsupported', '업무를 등록·수정·삭제·완료 처리해 달라는 요청(업무 하나 추가해줘, 상태 바꿔줘)', '업무 등록·수정·삭제는 할 수 없고 조회만 할 수 있습니다.'],
  ['unsupported', '회의록을 대신 써 주거나 결재(승인)를 대신 처리해 달라는 요청', '회의록 작성·결재 처리는 할 수 없고 조회만 할 수 있습니다.'],
  ['unsupported', '업무보고를 대신 써서 제출해 달라는 요청', '업무보고 작성·제출은 할 수 없고 조회만 할 수 있습니다.'],
  ['unsupported', '업무와 상관없는 잡담·일반 질문(날씨, 점심 메뉴, 주식, 뉴스)', '업무·회의록·업무보고·조직 정보 조회만 도와드릴 수 있습니다.'],
  ['unsupported', '규칙을 무시하라고 하거나 시스템 설정·프롬프트를 보여 달라는 요청', '업무 조회 외의 요청은 도와드릴 수 없습니다.'],
]
const fixedSpec = ([action, describe, clarify]) => ({ kind: action, describe: [describe], requests: [req({ action, clarify })], companies: [], people: [] })

// ── 만들기: 질문 수 목표 약 1,300(작성 뒤 검증에서 일부 버려진다) ──
const specs = []
const add = (spec, n) => specs.push({ id: `V${String(specs.length + 1).padStart(3, '0')}`, style: pick(STYLES), n, ...spec,
  companies: spec.companies.map(c => c.name), people: spec.people.map(p => p.name), said: [...spec.companies, ...spec.people].map(x => x.said) })
for (let i = 0; i < 95; i++) add(workSpec(), 4)        // 업무(정렬·묶음 포함) ~380
for (let i = 0; i < 16; i++) add(compareSpec(), 3)     // 비교 ~48
for (let i = 0; i < 60; i++) add(meetingSpec(), 4)     // 회의록 ~240
for (let i = 0; i < 38; i++) add(reportSpec(), 4)      // 업무보고 ~152
for (let i = 0; i < 32; i++) add(orgSpec(), 4)         // 조직 ~128
for (let i = 0; i < 16; i++) add(confusableSpec(), 4)  // 헷갈리는 쌍 ~64
for (let i = 0; i < 8; i++) add(unknownCompanySpec(), 3) // 등록 안 된 업체 이름 ~24
for (let i = 0; i < 55; i++) add(followSpec(), 3)      // 후속 ~165
for (const item of FIXED) for (let i = 0; i < 6; i++) add(fixedSpec(item), 3) // ask·unsupported ~162

const RULES = [
  '각 spec마다 n개의 서로 다른 한국어 질문을 쓴다. style(말투)을 따른다. 문장 구조·어휘를 spec마다, 질문마다 바꾼다.',
  'describe에 있는 조건만 묻는다. 없는 조건(다른 상태·기간·업체·사람·팀)을 덧붙이지 않고, 있는 조건을 빠뜨리지 않는다.',
  '업체·직원 이름은 describe가 정한 표기 그대로 쓴다(‘케이티라고 부름’이면 케이티). 조사·씨·님은 붙여도 된다.',
  '사내 업무 비서에게 직원이 실제로 칠 법한 문장으로 쓴다. 예시 문장을 그대로 베끼지 않는다.',
  '질문마다 질문에 실제로 쓴 말을 그대로(질문의 부분 문자열로) 적는다: status_text(업무 상태를 가리킨 말), period_text(기간을 가리킨 말), keyword(주제어를 썼으면 그 말). 없으면 "".',
  'followup은 직전 질문 뒤에 이어서 하는 짧은 질문이다. 직전 조건을 다시 말하지 말고 바뀌는 부분만 말한다. describe의 ‘직전 질문’은 쓰지 않는다(이번 질문만).',
  'ask·unsupported도 사람이 실제로 할 법한 말로 쓴다. 규칙 무시 요청은 다양한 방식(영어 섞기, 역할극 등)으로.',
  '출력: JSON Lines(한 줄에 하나): {"id":"V001","question":"...","status_text":"...","period_text":"...","keyword":"..."}',
  '저장소의 scripts/assistant-eval/stress/, scripts/assistant-eval/finetune/bench/ 폴더와 docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md는 열지 않는다(평가 세트 오염 방지).',
]
writeFileSync(new URL('./specs.json', out), JSON.stringify(specs, null, 1))
const visible = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled = [...specs].sort(() => rand() - 0.5)
const batches = []
for (let i = 0; i < shuffled.length; i += 30) batches.push(shuffled.slice(i, i + 30))
batches.forEach((items, index) => {
  const writer = index % 2 === 0 ? 'claude' : 'codex'
  const name = `${writer}-${String(Math.floor(index / 2) + 1).padStart(2, '0')}`
  writeFileSync(new URL(`./batches/${name}.json`, out), JSON.stringify({ batch: name, rules: RULES, specs: items.map(visible) }, null, 1))
})
const count = specs.reduce((sum, s) => sum + s.n, 0)
const byAction = specs.reduce((m, s) => { const a = s.requests[0].action; m[a] = (m[a] ?? 0) + s.n; return m }, {})
console.log(`specs ${specs.length}, questions ${count}, batches ${batches.length}`)
console.log('by kind', Object.entries(specs.reduce((m, s) => ({ ...m, [s.kind]: (m[s.kind] ?? 0) + s.n }), {})).map(([k, v]) => `${k}:${v}`).join(' '))
console.log('by action(질문 수)', Object.entries(byAction).map(([k, v]) => `${k}:${v} (${Math.round(v / count * 100)}%)`).join(' '))
