// e5 보강 spec(2026-12-11): e4 학습 중 브라우저 사용·측정에서 확인한 약한 곳을 새 문장으로 보강한다. id는 G….
// 평가 문장(R1·R2·R3·페르소나·H1)은 쓰지 않는다. 유형만 가져온다. e4 측정 결과가 나오면 그 실패 유형을 여기에 더한다.
// 보강 유형:
//  - 업무보고 보여 달라는 말 = 내용(2026-12-11 사용자 결정, 용어집 report-show) ↔ 대조: 누가 냈어 = 제출자, 몇 명 냈어 = 제출 건수, 안 낸 사람 = 미제출자
//  - 부서별 인원(‘팀별로 몇 명’·‘각 부서 인원수’) = 부서 목록(org_target teams) ↔ 대조: 우리 팀·특정 팀 인원 = 그 팀 인원수
//    (서버 보조 규칙 per-team을 지우려면 모델이 해야 한다. e4까지 학습 예시 5개뿐)
//  - 업체 이름을 붙여 부른 주제(‘케이티 대시보드 개선’): 업체는 include_companies, keyword에는 주제어만(R3 유형)
// 사용: node v2/make-specs-e5.mjs → v2/data/specs-e5.json, v2/data/batches/e5-NN.json. build-dataset-v2.mjs가 specs-e4.json 뒤에 붙여 읽는다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { BASE_V2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'
import { ALIASED, COMPANIES } from './names-v2.mjs'

const out = new URL('./data/', import.meta.url)
mkdirSync(new URL('./batches/', out), { recursive: true })

let seed = 20261213
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = list => list[Math.floor(rand() * list.length)]
const chance = p => rand() < p
const req = fields => ({ ...BASE_V2, ...fields })

const STYLES = [
  '짧게 한 줄(바쁜 실무자, 반말 가능)',
  '공손한 존댓말',
  '배경 설명을 먼저 한 문장 하고 요청은 끝에',
  '돌려 말하기(~좀 볼 수 있을까요, ~궁금한데)',
  '구어체·줄임말·띄어쓰기 생략',
]
const TEAMS = ['기술영업 1팀', '솔루션개발 2팀', '경영지원팀', '품질관리팀', '데이터플랫폼팀', '고객성공팀']
const KEYWORDS = ['대시보드 개선', '현장 지원', '기능 검증', '후속 일정 정리', '이해관계자 협의', '제안서', '견적', '교육']
const PERIOD_SAY = { none: '기간 말 없음(이번 주로 봄)', this_week: '이번 주', last_week: '지난주' }

const specs = []
const add = (spec, n) => specs.push({ id: `G${String(specs.length + 1).padStart(3, '0')}`, style: spec.style ?? pick(STYLES), n, ...spec,
  companies: (spec.companies ?? []).map(c => c.name), people: [], said: (spec.companies ?? []).map(c => c.said) })
const whose = () => chance(0.6) ? { team: '', say: '우리 팀' } : (t => ({ team: t, say: t }))(pick(TEAMS))

// 1) 업무보고를 보여 달라는 말 = 내용
function reportShow() {
  const w = whose(), period = pick(['none', 'none', 'this_week', 'last_week'])
  return { kind: 'e5_report_show', requests: [req({ action: 'report', team: w.team, report_target: 'content', output: 'detail', period })],
    describe: [`${w.say}의 (주간) 업무보고를 보여 달라고만 함(‘보여줘·좀·볼래·띄워줘’ 등)`, `기간: ${PERIOD_SAY[period]}`,
      '누가 냈는지·몇 명인지·안 낸 사람은 묻지 않음. ‘내용’이라는 말도 굳이 쓰지 않음', '정답: report, report_target content(보고 내용)'] }
}
// 2) 대조: 제출 여부를 묻는 말
function reportWho() {
  const w = whose(), period = pick(['none', 'this_week', 'last_week'])
  const ask = pick(['submitted', 'count', 'missing'])
  const target = ask === 'missing' ? 'missing' : 'submitted', output = ask === 'count' ? 'count' : 'list'
  const say = { submitted: '누가 냈는지(제출한 사람)', count: '몇 명이 냈는지', missing: '안 낸 사람이 누구인지' }[ask]
  return { kind: 'e5_report_who', requests: [req({ action: 'report', team: w.team, report_target: target, output, period })],
    describe: [`${w.say}의 (주간) 업무보고를 ${say} 물음. 질문 모양은 짧게(‘업무보고 누가 냈어’처럼)`, `기간: ${PERIOD_SAY[period]}`,
      `정답: report, report_target ${target}${output === 'count' ? ', output count' : ''}`] }
}
// 3) 부서별 인원 = 부서 목록
function orgPerTeam() {
  return { kind: 'e5_org_per_team', requests: [req({ action: 'org', org_target: 'teams' })],
    describe: [pick(['팀별로 몇 명인지', '각 부서 인원수', '부서마다 몇 명씩인지', '부서별 인원 현황', '팀마다 사람 수']) + ' 물음', '특정 부서 이름 없음(전체 부서)',
      '정답: org, org_target teams(부서마다 인원이 나오는 부서 목록)'] }
}
// 4) 대조: 한 팀 인원
function orgOneTeam() {
  const w = whose()
  return { kind: 'e5_org_one_team', requests: [req({ action: 'org', org_target: 'members', team: w.team, output: 'count' })],
    describe: [`${w.say} 인원이 몇 명인지 물음(‘팀원 몇 명’·‘사람 몇이야’ 등)`, '부서별·팀별·각 부서 같은 말은 쓰지 않음', `정답: org, org_target members, output count${w.team ? `, team ${w.team}` : ''}`] }
}
// 5) 업체 이름을 붙여 부른 주제: 업체와 검색어를 나눈다
function companyKeyword() {
  const name = pick(COMPANIES.filter(c => ALIASED[c]).concat(COMPANIES)), said = ALIASED[name] && chance(0.5) ? ALIASED[name] : name, kw = pick(KEYWORDS)
  const status = pick(['all', 'open', 'done'])
  return { kind: 'e5_company_keyword', companies: [{ name, said }], requests: [req({ action: 'work', include_companies: [name], keyword: kw, status, output: chance(0.5) ? 'count' : 'list' })],
    describe: [`업체 ${name}${said !== name ? `(질문에는 ‘${said}’라고 부름)` : ''}의 ‘${kw}’ 업무를 ‘${said} ${kw}’처럼 업체 이름을 주제 앞에 붙여 부름`,
      status === 'all' ? '상태 말 없음' : status === 'open' ? '아직 안 끝난 것(진행 중과 대기를 모두 포함. ‘진행 중’이라고 쓰지 않음)' : '완료된 것', 'keyword는 주제어만 그대로(업체 이름 빼고)', '정답: include_companies에 업체, keyword는 주제어만'] }
}

for (let i = 0; i < 14; i++) add(reportShow(), 3)
for (let i = 0; i < 10; i++) add(reportWho(), 3)
for (let i = 0; i < 12; i++) add(orgPerTeam(), 3)
for (let i = 0; i < 8; i++) add(orgOneTeam(), 3)
for (let i = 0; i < 10; i++) add(companyKeyword(), 3)

const RULES = [
  '각 spec마다 n개의 서로 다른 한국어 질문을 쓴다. style(말투)을 따른다. 문장 구조·어휘를 spec마다, 질문마다 바꾼다.',
  'describe에 있는 조건만 묻는다. 없는 조건을 덧붙이지 않고, 있는 조건을 빠뜨리지 않는다. 목적·배경 문장은 조건이 아니다. ‘정답:’ 줄은 질문에 쓰지 않는다(채점용).',
  '업체 이름은 describe가 정한 표기 그대로 쓴다. describe에 없는 업체·직원·팀 이름은 쓰지 않는다.',
  '사내 업무 비서에게 직원이 실제로 칠 법한 문장으로 쓴다. 300자를 넘기지 않는다.',
  '질문마다 질문에 실제로 쓴 말을 그대로 적는다: status_text(업무 상태를 가리킨 말), period_text(기간·날짜를 가리킨 말), keyword(주제어). 없으면 "".',
  '출력: JSON Lines(한 줄에 하나): {"id":"G001","question":"...","status_text":"...","period_text":"...","keyword":"..."}',
  '저장소의 scripts/assistant-eval/stress/, scripts/assistant-eval/finetune/bench/ 폴더와 docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md는 열지 않는다(평가 세트 오염 방지).',
]
writeFileSync(new URL('./specs-e5.json', out), JSON.stringify(specs, null, 1))
const visible = s => ({ id: s.id, kind: s.kind, style: s.style, n: s.n, describe: s.describe })
const shuffled = [...specs].sort(() => rand() - 0.5), size = Math.ceil(shuffled.length / 2)
for (let i = 0; i < 2; i++) writeFileSync(new URL(`./batches/e5-0${i + 1}.json`, out), JSON.stringify({ batch: `e5-0${i + 1}`, rules: RULES, specs: shuffled.slice(i * size, (i + 1) * size).map(visible) }, null, 1))
const byKind = specs.reduce((m, s) => ({ ...m, [s.kind]: (m[s.kind] ?? 0) + s.n }), {})
console.log(`e5 specs ${specs.length}, questions ${specs.reduce((s, x) => s + x.n, 0)}`, byKind)
