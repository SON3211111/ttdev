// e4 보강 spec(2026-12-11): 서버가 대신 고치던 것·R1·R2 실측 오답 유형을 모델이 직접 하도록 새 문장으로 보강한다.
// 평가 문장(R1·R2·R3·페르소나·H1)은 쓰지 않는다. 유형만 가져온다.
// 보강 유형:
//  - 후속: ‘그대로·그 상태로’ 앞 조건 잇기(기간 previous·업체 유지), ‘거기·그 팀’ 부서 잇기, ‘X 말고 Y로 바꿔’, 회의록·업무보고 후속 기간 잇기
//  - 범위 밖(unsupported): 바꾸기(담당·마감·상태·배정·결재 대신), 보내기(메일·메신저·외부 캘린더), 볼 수 없는 정보(개인 캘린더·계정·로그인)
//  - 요청 둘: 같은 주 업무보고 제출자와 미제출자
//  - 의도: 담당자별 건수(적은 사람부터), 회의록 내용 vs 업무, 부서 목록·부서별 인원, ‘완료 빼고’=미완료, ‘오늘 기준’은 기간 아님, 날짜는 검색어가 아니라 기간 말
//  - 서버 보조 규칙이 하던 것: 다른 부서 이름은 team에, 회사 말 없으면 우리 팀, ‘곧 마감’=미완료·7일 안 마감
// 지금 형식으로 가르칠 수 없는 것(서버에 남기거나 형식을 바꿔야 함): 후속에서 요청 둘(비교, maxItems 1), ‘9일까지로 끊어’(앞 시작일 유지), ‘0건도 포함’(칸 없음)
// 사용: node v2/make-specs-e4.mjs → v2/data/specs-e4.json, v2/data/batches/e4-NN.json. build-dataset-v2.mjs가 specs-e3.json 뒤에 붙여 읽는다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { BASE_V2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'
import { givenName } from '../../../../backend-next/team/assistant-aliases.mjs'
import { ALIASED, COMPANIES, PEOPLE } from './names-v2.mjs'

const out = new URL('./data/', import.meta.url)
mkdirSync(new URL('./batches/', out), { recursive: true })

let seed = 20261211
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(rand() * list.length)]
const chance = p => rand() < p
const sample = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n)
const req = fields => ({ ...BASE_V2, ...fields })
const ctxOf = r => { const { status_text, period_text, clarify, ...rest } = r; return rest }

const STYLES = [
  '배경 설명을 먼저 한두 문장 하고 요청은 끝에',
  '요청을 먼저 말하고 이유를 뒤에 덧붙임',
  '돌려 말하기(~인지 궁금한데, ~좀 봐줄 수 있나, ~가능할까요)',
  '현장 말: 업무를 카드·장·일감·건으로 부름, 구어체',
  '바쁜 실무자: 반말, 짧게, 줄임말·띄어쓰기 생략',
  '공손한 존댓말, 조금 김',
  '짧은 후속 말투(앞 대화에 이어 한두 마디)',
]
const TEAMS = ['기술영업 1팀', '솔루션개발 2팀', '경영지원팀', '품질관리팀', '데이터플랫폼팀', '고객성공팀']
const KEYWORDS = ['견적', '대시보드 개선', '현장 지원', '기능 검증', '후속 일정 정리', '제안서', '계약', '교육', '점검']
const PERIOD_SAY = { this_week: '이번 주', last_week: '지난주', this_month: '이번 달', last_month: '지난달', next_week: '다음 주' }
const STATUS_SAY = { progress: '진행 중', waiting: '대기(착수 전)', done: '완료', open: '미완료(안 끝난·남은)', all: '상태 말 없음' }
const REPORT_SAY = { submitted: '업무보고 낸 사람(제출자)', missing: '업무보고 안 낸 사람(미제출자)' }
const companyPhrase = name => ALIASED[name] && chance(0.3) ? { name, said: ALIASED[name], text: `${name}(질문에는 ‘${ALIASED[name]}’라고 부름)` } : { name, said: name, text: name }
const personPhrase = name => givenName(name).length >= 2 && chance(0.3)
  ? (said => ({ name, said, text: `직원 ${name}(질문에는 ‘${said}’라고 부름)` }))(`${givenName(name)}${pick(['씨', '님'])}`) : { name, said: name, text: `직원 ${name}(이름 그대로)` }
const UNSUPPORTED = '조회로 답할 수 없는 요청입니다.'

const specs = []
const add = (spec, n) => specs.push({ id: `F${String(specs.length + 1).padStart(3, '0')}`, style: spec.style ?? pick(STYLES), n, ...spec,
  companies: (spec.companies ?? []).map(c => c.name), people: (spec.people ?? []).map(p => p.name), said: [...(spec.companies ?? []), ...(spec.people ?? [])].map(x => x.said) })

// 1) 후속 ‘그대로·그 상태로’: 앞 기간·업체를 잇고 한 가지만 바꾼다
function followKeep() {
  const c = companyPhrase(pick(COMPANIES)), period = pick(Object.keys(PERIOD_SAY)), status = pick(['open', 'progress', 'waiting', 'all'])
  const self = chance(0.4)
  const before = req({ action: 'work', scope: self ? 'self' : 'my_team', status, period, date_field: 'due', include_companies: [c.name] })
  const change = pick(['widen', 'sort', 'status', 'count'])
  const now = { ...before, period: 'previous', status_text: '', period_text: '' }
  let what
  if (change === 'widen') { now.scope = 'my_team'; what = self ? '내 것만이 아니라 다른 사람이 맡은 것도 포함(우리 팀 전체)' : '다른 사람 것도 다 포함(우리 팀 전체 그대로)' }
  else if (change === 'sort') { now.sort = pick(['due_asc', 'due_desc']); what = now.sort === 'due_asc' ? '마감 빠른 것부터' : '마감 늦은 것부터' }
  else if (change === 'status') { now.status = pick(['progress', 'waiting', 'done'].filter(s => s !== status)); now.date_field = now.status === 'done' ? 'due' : 'due'; what = `상태만 ${STATUS_SAY[now.status]}으로` }
  else { now.output = 'count'; what = '몇 건인지만' }
  return { kind: 'e4_follow_keep', context: ctxOf(before), requests: [req(now)], companies: [c],
    describe: [`직전 질문: ${self ? '내' : '우리 팀'} ${c.name} 건 · ${STATUS_SAY[status]} · 기간 ${PERIOD_SAY[period]} 마감 · 목록`,
      `이번 질문: ‘그대로·그 상태로·조건은 두고·업체랑 기간은 그대로’처럼 앞 조건을 유지한다고 말하고, 바꿀 것만 말함: ${what}`,
      '업체 이름·기간 말은 다시 말하지 않음(앞 조건 그대로). 업체 이름을 다시 말해도 됨',
      '정답: 기간은 previous(앞 기간), 업체는 앞 업체 유지'] }
}
// 2) 회의록·업무보고 후속: ‘거기·그 팀’은 앞 부서, 기간 말 없으면 앞 기간
function followPlace() {
  const team = pick(TEAMS), period = pick(['this_week', 'last_week'])
  const firstTarget = pick(['submitted', 'missing'])
  const before = req({ action: 'report', team, report_target: firstTarget, period })
  const nextTarget = firstTarget === 'submitted' ? 'missing' : 'submitted'
  const output = chance(0.5) ? 'count' : 'list'
  return { kind: 'e4_follow_place', context: ctxOf(before), requests: [req({ action: 'report', team, report_target: nextTarget, period: 'previous', output })],
    describe: [`직전 질문: ${team} ${PERIOD_SAY[period]} ${REPORT_SAY[firstTarget]} 명단`, `이번 질문: ‘거기·그 팀·그쪽’이라고만 부르고(부서 이름을 다시 말하지 않음) ${REPORT_SAY[nextTarget]}을 ${output === 'count' ? '몇 명인지' : '명단으로'}`,
      '기간 말은 하지 않음(같은 주)', `정답: team은 앞 부서(${team}), 기간은 previous`] }
}
// 3) ‘X 말고 Y로 바꿔’: 부서만 바꾸고 기간·대상은 잇는다
function followSwap() {
  const [from, to] = sample(TEAMS, 2), period = pick(['this_week', 'last_week']), target = pick(['submitted', 'missing'])
  const action = chance(0.7) ? 'report' : 'meeting'
  const before = action === 'report' ? req({ action, team: from, report_target: target, period }) : req({ action, team: from, meeting_kind: pick(['daily', 'weekly']), period })
  const now = { ...ctxOf(before), team: to, period: 'previous' }
  return { kind: 'e4_follow_swap', context: ctxOf(before), requests: [req(now)],
    describe: [`직전 질문: ${from} ${PERIOD_SAY[period]} ${action === 'report' ? REPORT_SAY[target] : `${before.meeting_kind === 'daily' ? '일일' : '주간'}회의록`}`,
      `이번 질문: ‘${from} 말고 ${to}(으)로 바꿔·대신 ${to} 걸로’처럼 부서만 바꿈(두 부서 이름을 다 말해도 됨)`, '기간 말은 하지 않음',
      `정답: team은 ${to}(‘말고’ 앞의 ${from}이 아님), 기간은 previous`] }
}
// 4) 회의록·업무보고 후속 기간 잇기(‘그럼·그중’)
function followPeriod() {
  const action = pick(['meeting', 'report']), period = pick(['this_week', 'last_week', 'this_month'])
  const before = action === 'meeting' ? req({ action, meeting_kind: pick(['daily', 'weekly']), period, output: 'count' }) : req({ action, report_target: 'submitted', period: pick(['this_week', 'last_week']) })
  const now = action === 'meeting' ? { ...ctxOf(before), period: 'previous', approval: pick(['PENDING', 'APPROVED']), output: 'list' } : { ...ctxOf(before), period: 'previous', report_target: 'missing' }
  return { kind: 'e4_follow_period', context: ctxOf(before), requests: [req(now)],
    describe: [`직전 질문: 우리 팀 ${PERIOD_SAY[before.period]} ${action === 'meeting' ? `${before.meeting_kind === 'daily' ? '일일' : '주간'}회의록 몇 건` : '업무보고 제출자'}`,
      `이번 질문: ‘그럼·그중·거기서’로 시작해 ${action === 'meeting' ? `${now.approval === 'PENDING' ? '결재 대기' : '승인 끝난'} 것만 목록` : '안 낸 사람은 누구'}`, '기간 말은 하지 않음', '정답: 기간은 previous'] }
}
// 5~7) 범위 밖
const CHANGE = ['담당자를 다른 직원으로 바꿔 달라', '마감일을 며칠 미뤄·당겨 달라', '업무 상태를 완료로 바꿔 놔 달라', '어떤 직원에게 업무를 배정·할당해 달라', '결재 대기 회의록을 내 계정으로 대신 승인·결재해 달라', '내 일정에 회의를 하나 잡아 달라']
const SEND = ['조회 결과를 어떤 직원에게 메일로 보내 달라', '목록을 카톡·메신저로 공유해 달라', '오늘 업무 일정을 구글 캘린더·아웃룩에 복사해 달라', '회의록 결정 사항을 팀 채널에 올려 달라']
const DATA = ['어떤 직원의 개인 캘린더(본인만 보는 일정)', '직원 계정 상태(활성·비활성·정지)', '직원 로그인 이메일·비밀번호 변경 기록', '조직 관리자 화면의 계정 사용 내역', '직원 접속 기록']
function unsupportedSpec(kind, list, why) {
  const c = chance(0.5) ? companyPhrase(pick(COMPANIES)) : null, p = chance(0.6) ? personPhrase(pick(PEOPLE)) : null
  return { kind, requests: [req({ action: 'unsupported', clarify: UNSUPPORTED })], companies: c ? [c] : [], people: p ? [p] : [],
    describe: [`요청: ${pick(list)}`, c ? `업체 ${c.text} 업무 이야기를 질문에 넣음` : '업체 말 없음', p ? `${p.text}을(를) 질문에 등장시킴` : '', `조회가 아니라 ${why}(조회 결과를 보여 주는 것으로 답할 수 없음)`, '정답: unsupported'].filter(Boolean) }
}
// 8) 같은 주 업무보고 제출자와 미제출자(요청 둘)
function twoPartReport() {
  const team = chance(0.5) ? pick(TEAMS) : '', period = pick(['this_week', 'last_week'])
  return { kind: 'e4_two_part_report', requests: [req({ action: 'report', team, report_target: 'submitted', period }), req({ action: 'report', team, report_target: 'missing', period })],
    describe: [`${team || '우리 팀'} ${PERIOD_SAY[period]} 업무보고`, '한 문장에서 두 가지를 다 물음: 낸 사람 명단과 안 낸 사람 명단(둘 다 빠뜨리지 않음)', '정답: 요청 둘(submitted, missing)'] }
}
// 9) 담당자별 건수(적은·많은 사람부터)
function groupPerson() {
  const status = pick(['progress', 'open', 'waiting'])
  return { kind: 'e4_group_person', requests: [req({ action: 'work', status, output: 'group_count', group_by: 'person' })],
    describe: ['우리 팀', `상태: ${STATUS_SAY[status]}`, pick(['일을 나눠 주려고 건수 적은 사람부터 세워 달라', '누가 몇 건씩 들고 있는지 많은 사람부터', '사람마다 몇 건인지 같이']), '목록이 아니라 사람별 건수', '정답: group_count, group_by person'] }
}
// 10) 회의록 내용(후속 조치·결정)을 묻는 말은 업무가 아니라 회의록
function meetingDetail() {
  const kind = pick(['daily', 'weekly']), day = pick(['11월 23일', '11월 26일', '11월 27일', '11월 30일', '12월 2일'])
  return { kind: 'e4_meeting_detail', phrase: day, requests: [req({ action: 'meeting', meeting_kind: kind, period_text: day, output: 'detail' })],
    describe: [`${day} ${kind === 'daily' ? '일일' : '주간'}회의록`, pick(['그 회의에서 정한 후속 조치가 뭔지', '결정 사항이 뭐였는지', '회의 기록에 적힌 후속 업무 내용']), '‘후속 업무’라는 말이 나와도 업무 목록이 아니라 회의록 내용', `날짜 ‘${day}’는 period_text에 적음(검색어 아님)`, '정답: meeting, detail'] }
}
// 11) 부서 목록·부서별 인원
function orgTeams() {
  const perTeam = chance(0.5)
  return { kind: 'e4_org_teams', requests: [req({ action: 'org', org_target: 'teams' })],
    describe: [perTeam ? pick(['부서별 인원이 몇 명씩인지', '팀마다 사람이 몇 명인지', '각 부서 인원']) : pick(['회사에 어떤 부서들이 있는지', '이런 이름 말고 다른 이름으로 등록된 부서도 있는지 전체 부서 목록', '부서 이름 전부']),
      '특정 부서 이름으로 거르지 않음(전체 부서)', '정답: org, org_target teams, keyword 없음'] }
}
// 12) ‘완료된 건 빼고·제외’ = 미완료
function excludeDone() {
  const c = companyPhrase(pick(COMPANIES)), period = chance(0.5) ? pick(['this_month', 'next_week', 'this_week']) : 'none'
  return { kind: 'e4_exclude_done', companies: [c], requests: [req({ action: 'work', include_companies: [c.name], status: 'open', ...(period !== 'none' ? { period, date_field: 'due' } : {}) })],
    describe: [`업체 ${c.text} 건`, period !== 'none' ? `기간: ${PERIOD_SAY[period]} 마감` : '기간 말 없음', '‘이미 완료된 건 제외하고·끝난 건 빼고’처럼 완료를 빼 달라고 말함', 'status_text는 그 말 그대로(‘완료된 건 제외’)', '정답: status open(완료가 아님)'] }
}
// 13) ‘오늘 기준으로’는 기간이 아님
function todayReference() {
  const p = personPhrase(pick(PEOPLE)), c = companyPhrase(pick(COMPANIES))
  return { kind: 'e4_today_reference', people: [p], companies: [c], requests: [req({ action: 'work', person: p.name, include_companies: [c.name], status: 'open', output: chance(0.5) ? 'count' : 'list' })],
    describe: [`‘오늘 기준으로·지금 시점에서’ ${p.text}에게 남아 있는 ${c.text} 건`, '‘오늘’은 기준 시점일 뿐 오늘 하루 업무가 아님', '정답: 기간 none, period_text ""'] }
}
// 14) 날짜는 검색어가 아니라 기간 말
function dateNotKeyword() {
  const day = pick(['27일', '26일', '24일', '19일']), kind = pick(['daily', 'weekly'])
  return { kind: 'e4_date_not_keyword', phrase: day, requests: [req({ action: 'meeting', meeting_kind: kind, period_text: day, output: 'detail' })],
    describe: [`회의 일자가 ${day}인 ${kind === 'daily' ? '일일' : '주간'}회의 기록(‘${day}로 찍힌·${day} 날짜의’처럼 말함)`, '결정 사항이나 내용', `‘${day}’는 period_text(keyword 아님)`, '정답: meeting detail, keyword ""'] }
}
// 15) 다른 부서 이름은 team에(서버 보조 team-ground)
function teamFill() {
  const team = pick(TEAMS), action = pick(['work', 'report', 'org'])
  const r = action === 'work' ? req({ action, team, status: pick(['open', 'progress', 'all']) }) : action === 'report' ? req({ action, team, report_target: pick(['submitted', 'missing']), period: 'last_week' }) : req({ action, team, org_target: 'members', output: 'count' })
  return { kind: 'e4_team_fill', requests: [r],
    describe: [`부서: ${team}(이름을 그대로, 또는 띄어쓰기만 다르게)`, action === 'work' ? `그 부서 업무 · ${STATUS_SAY[r.status]}` : action === 'report' ? `그 부서 지난주 ${REPORT_SAY[r.report_target]}` : '그 부서 인원 몇 명', `정답: team ‘${team}’(검색어나 우리 팀이 아님)`] }
}
// 16) 회사 말이 없으면 우리 팀(서버 보조 scope-default)
function scopeTeam() {
  const c = companyPhrase(pick(COMPANIES)), byCompany = chance(0.5)
  const r = byCompany ? req({ action: 'work', output: 'group_count', group_by: 'company', status: 'open' }) : req({ action: 'work', include_companies: [c.name], status: pick(['open', 'waiting']), output: 'count' })
  return { kind: 'e4_scope_team', companies: byCompany ? [] : [c], requests: [r],
    describe: [byCompany ? '거래처별 미완료 건수' : `업체 ${c.text} 건 몇 개`, '회사·전사·전체·모든 팀 같은 말은 쓰지 않음', '정답: scope my_team(회사 전체 아님)'] }
}
// 17) ‘곧 마감’ = 미완료 · 7일 안 마감(서버 보조 soon-due)
function soonDue() {
  const c = chance(0.5) ? companyPhrase(pick(COMPANIES)) : null
  return { kind: 'e4_soon_due', companies: c ? [c] : [], requests: [req({ action: 'work', status: 'open', date_field: 'due', period: 'next_days', days: 7, ...(c ? { include_companies: [c.name] } : {}) })],
    describe: [pick(['곧 마감인', '마감 임박한', '마감 앞둔', '마감 다가오는']) + ' 업무', c ? `업체 ${c.text} 건` : '업체 말 없음', '다른 기간 말은 하지 않음', '정답: status open, period next_days, days 7, date_field due'] }
}

for (let i = 0; i < 24; i++) add(followKeep(), 3)
for (let i = 0; i < 14; i++) add(followPlace(), 3)
for (let i = 0; i < 14; i++) add(followSwap(), 3)
for (let i = 0; i < 12; i++) add(followPeriod(), 3)
for (let i = 0; i < 10; i++) add(unsupportedSpec('e4_unsupported_change', CHANGE, '데이터를 바꾸는 요청'), 3)
for (let i = 0; i < 8; i++) add(unsupportedSpec('e4_unsupported_send', SEND, '밖으로 보내는 요청'), 3)
for (let i = 0; i < 8; i++) add(unsupportedSpec('e4_unsupported_data', DATA, '비서가 볼 수 없는 정보'), 3)
for (let i = 0; i < 8; i++) add(twoPartReport(), 3)
for (let i = 0; i < 8; i++) add(groupPerson(), 3)
for (let i = 0; i < 8; i++) add(meetingDetail(), 3)
for (let i = 0; i < 8; i++) add(orgTeams(), 3)
for (let i = 0; i < 8; i++) add(excludeDone(), 3)
for (let i = 0; i < 6; i++) add(todayReference(), 3)
for (let i = 0; i < 6; i++) add(dateNotKeyword(), 3)
for (let i = 0; i < 10; i++) add(teamFill(), 3)
for (let i = 0; i < 8; i++) add(scopeTeam(), 3)
for (let i = 0; i < 8; i++) add(soonDue(), 3)

const RULES = [
  '각 spec마다 n개의 서로 다른 한국어 질문을 쓴다. style(말투)을 따른다. 문장 구조·어휘를 spec마다, 질문마다 바꾼다.',
  'describe에 있는 조건만 묻는다. 없는 조건을 덧붙이지 않고, 있는 조건을 빠뜨리지 않는다. 목적·배경 문장은 조건이 아니다. ‘정답:’ 줄은 질문에 쓰지 않는다(채점용).',
  '직전 질문이 있는 spec은 이어서 묻는 짧은 말로 쓴다(직전 질문은 쓰지 않는다).',
  '업체·직원 이름은 describe가 정한 표기 그대로 쓴다. describe에 없는 업체·직원·팀 이름은 쓰지 않는다.',
  '사내 업무 비서에게 직원이 실제로 칠 법한 문장으로 쓴다. 300자를 넘기지 않는다.',
  '질문마다 질문에 실제로 쓴 말을 그대로 적는다: status_text(업무 상태를 가리킨 말), period_text(기간·날짜를 가리킨 말), keyword(주제어). 없으면 "".',
  '출력: JSON Lines(한 줄에 하나): {"id":"F001","question":"...","status_text":"...","period_text":"...","keyword":"..."}',
  '저장소의 scripts/assistant-eval/stress/, scripts/assistant-eval/finetune/bench/ 폴더와 docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md는 열지 않는다(평가 세트 오염 방지).',
]
writeFileSync(new URL('./specs-e4.json', out), JSON.stringify(specs, null, 1))
const visible = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled = [...specs].sort(() => rand() - 0.5), size = Math.ceil(shuffled.length / 3)
for (let i = 0; i < 3; i++) writeFileSync(new URL(`./batches/e4-0${i + 1}.json`, out), JSON.stringify({ batch: `e4-0${i + 1}`, rules: RULES, specs: shuffled.slice(i * size, (i + 1) * size).map(visible) }, null, 1))
// ── 넓힌 형식 예시(2026-12-11 추가, 묶음 e4-04). 앞 168개 spec·묶음 1~3이 바뀌지 않게 따로 만든다. ──
seed = 20261212
const firstBatches = specs.length
// 18) 후속 비교: 앞 기간(previous)과 ‘그 전날·그다음 날·한 주 전’ → 요청 둘
function followCompare() {
  const kind = pick(['daily', 'weekly']), shift = pick(['그 전날', '그다음 날', '한 주 전', '그 전 주'])
  const before = req({ action: 'meeting', meeting_kind: kind, period: 'today', output: 'detail' })
  const aspect = pick(['결재 상태', '결정 사항', '후속 조치'])
  return { kind: 'e4_follow_compare', phrase: shift, context: ctxOf(before),
    requests: [req({ ...ctxOf(before), period: 'previous' }), req({ ...ctxOf(before), period: 'none', period_text: shift })],
    describe: [`직전 질문: 오늘 ${kind === 'daily' ? '일일' : '주간'}회의록 내용`, `이번 질문: 그 회의록과 ‘${shift}’ 회의록의 ${aspect}을 비교해 달라(‘${shift} 건이랑 비교·나란히’)`,
      `period_text는 ‘${shift}’ 그대로`, '정답: 요청 둘(앞 기간 previous, 새 기간은 period_text)'] }
}
// 19) 대조: 후속인데 비교가 아니면 요청 하나(쪼개지 않는다)
function followNoSplit() {
  const kind = pick(['daily', 'weekly']), shift = pick(['그 전날', '한 주 전'])
  const before = req({ action: 'meeting', meeting_kind: kind, period: 'today', output: 'detail' })
  return { kind: 'e4_follow_no_split', phrase: shift, context: ctxOf(before), requests: [req({ ...ctxOf(before), period: 'none', period_text: shift })],
    describe: [`직전 질문: 오늘 ${kind === 'daily' ? '일일' : '주간'}회의록 내용`, `이번 질문: 이번엔 ‘${shift}’ 것만 보여 달라(비교가 아님)`, `period_text는 ‘${shift}’`, '정답: 요청 하나'] }
}
// 20) 앞 기간의 끝·시작만 바꾸기: previous + 경계 말
function followEdge() {
  const endOnly = chance(0.6), day = endOnly ? pick([9, 10, 11]) : pick([9, 10])
  const phrase = endOnly ? `${day}일까지` : `${day}일부터`
  const c = companyPhrase(pick(COMPANIES)), status = pick(['open', 'waiting', 'progress'])
  const before = req({ action: 'work', include_companies: [c.name], status, period: 'next_week', date_field: 'due' })
  return { kind: 'e4_follow_edge', phrase, context: ctxOf(before), companies: [c], requests: [req({ ...ctxOf(before), period: 'previous', period_text: phrase })],
    describe: [`직전 질문: ${c.name} ${STATUS_SAY[status]} 업무 · 다음 주(12월 7일~13일) 마감`, endOnly ? `이번 질문: 끝을 ‘${phrase}’로 당겨 범위를 줄여 달라(‘${phrase}로 끊어·줄여’)` : `이번 질문: 시작을 ‘${phrase}’로 바꿔 달라(끝은 그대로)`,
      `period_text는 ‘${phrase}’ 그대로`, '정답: period previous + period_text(앞 기간의 한쪽 경계만 바꿈)'] }
}
// 21) 0건도 포함 / 대조(말 없으면 false)
function includeZero() {
  const by = pick(['company', 'status']), on = chance(0.6)
  return { kind: on ? 'e4_include_zero' : 'e4_include_zero_off', requests: [req({ action: 'work', output: 'group_count', group_by: by, status: by === 'company' ? 'open' : 'all', include_zero: on })],
    describe: [by === 'company' ? '우리 팀 거래처(업체)별 미완료 건수' : '우리 팀 업무 상태별 건수', on ? (by === 'company' ? pick(['0건인 곳도 빼지 말고 0으로 넣어서', '업무가 없는 거래처도 0건으로 같이', '안 나온 업체도 0건으로']) : pick(['0건인 상태도 빼지 말고 0으로 넣어서', '업무가 없는 상태도 0건으로 같이', '안 나온 상태도 0건으로'])) : '0건 이야기는 하지 않음',
      `정답: group_count, include_zero ${on}`] }
}
for (let i = 0; i < 10; i++) add(followCompare(), 3)
for (let i = 0; i < 5; i++) add(followNoSplit(), 3)
for (let i = 0; i < 10; i++) add(followEdge(), 3)
for (let i = 0; i < 10; i++) add(includeZero(), 3)
writeFileSync(new URL('./specs-e4.json', out), JSON.stringify(specs, null, 1))
writeFileSync(new URL('./batches/e4-04.json', out), JSON.stringify({ batch: 'e4-04', rules: RULES, specs: specs.slice(firstBatches).map(visible) }, null, 1))

const byKind = specs.reduce((m, s) => ({ ...m, [s.kind]: (m[s.kind] ?? 0) + s.n }), {})
console.log(`e4 specs ${specs.length}, questions ${specs.reduce((s, x) => s + x.n, 0)}`, byKind)
