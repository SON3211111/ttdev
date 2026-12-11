// LLM 전용 기본 조회 경로(2026-12-03, v2 설계). NLU 분류기·규칙 해석기를 쓰지 않고 LLM이 질문을 조회 조건으로 바꾼다.
// 개발 환경에서 평가 헤더 또는 명시적인 데모 설정(ASSISTANT_BASIC_LLM_MODEL)으로만 선택한다. 운영 빌드에는 영향이 없다.
// 역할 분담: LLM은 질문을 읽고 조건을 '고른다'(모든 항목 필수). 서버는 결정적인 일만 한다 —
// 질문에 나온 등록 업체 찾기(문자열 일치), 기간 → 날짜 계산, Query Plan 검증, SQL 실행·권한, 독립 검산, 답 문장(템플릿).
// 숫자·권한·SQL·날짜는 LLM이 정하지 않는다. 설계 근거: 2026-12-03 측정(같은 1.5B로 v1 5/24 → v2 15/24, 3B 20/24).
// v3(같은 날): 작은 모델이 약한 '계산'을 빼고 '옮겨 적기'를 시킨다 —
//   period_text: 질문의 기간 표현을 그대로 옮겨 적고("2주 안에") 서버가 기존 기간 해석기로 날짜로 바꾼다(토큰은 해석 못 할 때만 쓴다).
//   status_text: 상태 근거 말을 옮겨 적는다. 근거 말이 있는데 상태가 '전체'면 모순이므로 실행하지 않고 되묻는다.
//   이전 조건이 있는 후속 질문은 요청을 하나로 제한한다(후속을 둘로 나누던 오류).
import { calendarRange, companyKey, relativeWindow, shiftDay, statesOfStatus, statusOfStates } from './assistant-work-definitions.mjs'
import { withoutExclusions } from './assistant-exclusions.mjs'
import { compareRequirements, requiredDates, requiredPeriod, requiredStates, requiredWindow, requirementSpec } from './assistant-requirements.mjs'

const MODELS = new Set(['qwen2.5:1.5b', 'qwen2.5:3b', 'qwen2.5:7b', 'ttech-planner-7b', 'ttech-planner-v2-e1', 'ttech-planner-v2-e2', 'ttech-planner-v2-e3'])
export function llmEngineOf(request, { basicModel } = {}) {
  if (!['development', 'test'].includes(process.env.NODE_ENV)) return null
  const raw = request?.headers?.get?.('x-assistant-eval-engine') ?? ''
  if (!raw) return MODELS.has(basicModel) ? basicModel : null
  const model = raw.startsWith('llm:') ? raw.slice(4) : null
  return MODELS.has(model) ? model : null
}

export const PERIODS = ['none', 'today', 'tomorrow', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_days', 'previous']
// 항목 순서가 생성 순서다: 근거 말(status_text·period_text)을 먼저 옮겨 적고 그다음 값을 고르게 한다.
const requestFields = ['action', 'scope', 'person', 'status_text', 'status', 'overdue', 'period_text', 'period', 'days', 'date_field', 'output', 'include_companies', 'exclude_companies', 'keyword', 'approval', 'clarify']
const requestSchema = {
  type: 'object', additionalProperties: false, required: requestFields,
  properties: {
    action: { type: 'string', enum: ['work', 'meeting_count', 'other', 'ask', 'unsupported'] },
    scope: { type: 'string', enum: ['my_team', 'self', 'company'] },
    person: { type: 'string' },
    status_text: { type: 'string' },
    status: { type: 'string', enum: ['all', 'open', 'done', 'progress', 'waiting'] },
    overdue: { type: 'boolean' },
    period_text: { type: 'string' },
    period: { type: 'string', enum: PERIODS },
    days: { type: 'integer' },
    date_field: { type: 'string', enum: ['due', 'overlap', 'completed'] },
    output: { type: 'string', enum: ['count', 'list'] },
    include_companies: { type: 'array', items: { type: 'string' } },
    exclude_companies: { type: 'array', items: { type: 'string' } },
    keyword: { type: 'string' },
    approval: { type: 'string', enum: ['any', 'PENDING', 'DRAFT', 'APPROVED'] },
    clarify: { type: 'string' },
  },
}
// 고를 수 없는 값은 문법 제약으로 처음부터 막는다: 이전 조건이 없으면 'previous'(이전 기간 유지)를 빼고,
// 이전 조건이 있는 후속 질문은 요청을 하나로 제한한다.
export function planSchemaFor({ hasContext }) {
  const items = hasContext ? requestSchema : { ...requestSchema, properties: { ...requestSchema.properties, period: { type: 'string', enum: PERIODS.filter(p => p !== 'previous') } } }
  return { type: 'object', additionalProperties: false, required: ['requests'], properties: { requests: { type: 'array', minItems: 1, maxItems: hasContext ? 1 : 2, items } } }
}

const SYSTEM = [
  '너는 사내 업무 조회 요청을 JSON으로 바꾸는 변환기다. 답하지 말고 JSON만 낸다. 모든 항목을 반드시 채운다.',
  'action: work(업무 조회) | meeting_count(회의록·결재 건수) | other(업무 조회가 아닌 사내 정보: 조직·인원·팀원 명단, 주간보고·보고서, 결재 문서 목록, 팀원별·업체별 통계) | ask(무엇을 원하는지 정할 수 없을 때. clarify에 확인 질문) | unsupported(업무 조회·회의록 건수로 답할 수 없는 요청: 평가·예측·원인·보고서 작성·회의 내용 요약 등. clarify에 이유)',
  'scope: my_team(우리 팀) | self(내·나의) | company(회사 전체·전사). 말이 없으면 my_team.',
  'person: 특정 직원의 업무를 물으면 "질문에 나온 직원"에 있는 이름만 그대로 쓴다. 없으면 "". 직원 이름은 업체 칸에 넣지 않는다.',
  'status_text: 질문에서 업무 상태를 가리키는 말을 그대로 옮겨 적는다(예: "진행", "끝낸", "착수 전", "완료된 거 말고"). 없으면 "".',
  'status: done(완료·끝낸) | progress(진행 중·진행 건) | waiting(대기·착수 전·시작 안 한) | open(미완료·안 끝난·남은 = 진행+대기) | all(상태 말이 없을 때만). "완료 말고/빼고"는 open.',
  'overdue: 기한 지난·넘긴·밀린·지연된이면 true(이때 status는 open).',
  '“해야 하는/해야 할 일”, “끝내야/처리해야 하는 업무”는 status=open이고, 기간이 있으면 date_field=due다(예: 오늘까지 해야 하는 일 = open + 오늘까지 마감). “마감인/마감되는 업무”처럼 해야 말이 없으면 status=all.',
  'period_text: 질문에서 기간을 가리키는 말을 그대로 옮겨 적는다(예: "이번 주", "지난달", "3일 안에", "2주 안에", "오늘까지"). 없으면 "".',
  'period: period_text를 토큰으로. "N일 이내/N일 안에"는 next_days + days=N. 기간이 없으면 none, days는 0. 이전 조건의 기간을 그대로 쓰면 previous.',
  'date_field: 마감·끝나야 하는·해야 하는 기간이면 due, 완료·끝낸 기간이면 completed, 그 외 overlap.',
  'output: 몇 건·몇 개·있어?면 count, 보여줘·목록·찾아줘·뭐 있어면 list.',
  'include_companies / exclude_companies: "질문에 나온 업체"에 있는 이름만 쓴다. ~만·~건만·~관련은 include, 빼고·말고·제외·필요 없어면 exclude.',
  'keyword: 업체·상태·기간이 아닌 주제어(질문에 쓰인 한국어 그대로). 없으면 "".',
  'approval: 회의록 결재 대기=PENDING, 초안=DRAFT, 승인=APPROVED, 말 없음=any. 업무 조회면 any.',
  '서로 다른 요청 두 개(예: 업무 건수와 회의록 건수)면 requests에 두 개. "이전 조건"이 있으면 바뀐 부분만 바꾸고 나머지는 이어받는다.',
].join('\n')

const BASE = { action: 'work', scope: 'my_team', person: '', status_text: '', status: 'all', overdue: false, period_text: '', period: 'none', days: 0, date_field: 'overlap', output: 'list', include_companies: [], exclude_companies: [], keyword: '', approval: 'any', clarify: '' }
const example = (question, requests, context = null) => ({ question, context, answer: { requests: requests.map(item => ({ ...BASE, ...item })) } })
// 예시 문장은 평가 문장과 겹치지 않게 쓴다(외워서 맞히는 것을 막는다).
export const EXAMPLES = [
  example('우리 팀 진행 중인 일 몇 개야?', [{ status_text: '진행 중인', status: 'progress', output: 'count' }]),
  example('내가 맡은 일 중 아직 시작 안 한 거 보여줘', [{ scope: 'self', status_text: '시작 안 한', status: 'waiting' }]),
  example('다음 주까지 끝내야 하는 우리 팀 업무', [{ status_text: '끝내야 하는', status: 'open', period_text: '다음 주까지', period: 'next_week', date_field: 'due' }]),
  example('이번 달에 완료한 업무 몇 건?', [{ status_text: '완료한', status: 'done', period_text: '이번 달', period: 'this_month', date_field: 'completed', output: 'count' }]),
  example('오늘 마감되는 우리 팀 업무 보여줘', [{ period_text: '오늘', period: 'today', date_field: 'due' }]),
  example('앞으로 3일 안에 마감되는 거 있어?', [{ period_text: '앞으로 3일 안에', period: 'next_days', days: 3, date_field: 'due', output: 'count' }]),
  example('열흘 안에 끝내야 하는 업무', [{ status_text: '끝내야 하는', status: 'open', period_text: '열흘 안에', period: 'next_days', days: 10, date_field: 'due' }]),
  example('한 달 이내 마감 예정인 내 업무 몇 개', [{ scope: 'self', period_text: '한 달 이내', period: 'next_days', days: 30, date_field: 'due', output: 'count' }]),
  example('기한 지난 내 업무 목록', [{ scope: 'self', status: 'open', overdue: true }]),
  example('이번 주까지 해야 할 우리 팀 일 뭐 있어', [{ status_text: '해야 할', status: 'open', period_text: '이번 주까지', period: 'this_week', date_field: 'due' }]),
  example('삼성전자 건 중에 남은 거 보여줘', [{ status_text: '남은', status: 'open', include_companies: ['삼성전자'] }]),
  example('LG화학이랑 기아는 빼고 완료된 업무', [{ status_text: '완료된', status: 'done', exclude_companies: ['LG화학', '기아'] }]),
  example('카카오 말고 다른 고객사 대기 건 몇 개야', [{ status_text: '대기', status: 'waiting', exclude_companies: ['카카오'], output: 'count' }]),
  example('전사 대기 업무 몇 건이야', [{ scope: 'company', status_text: '대기', status: 'waiting', output: 'count' }]),
  example('우리 팀 업무 중 보고서 관련된 거', [{ keyword: '보고서' }]),
  example('우리 팀 김민수 씨가 진행 중인 업무 몇 개야', [{ person: '김민수', status_text: '진행 중인', status: 'progress', output: 'count' }]),
  example('초안 상태 회의록 몇 개?', [{ action: 'meeting_count', approval: 'DRAFT', output: 'count' }]),
  example('이번 주 회의록 건수랑 우리 팀 대기 업무 건수', [{ action: 'meeting_count', period_text: '이번 주', period: 'this_week', output: 'count' }, { status_text: '대기', status: 'waiting', output: 'count' }]),
  example('카카오는?', [{ status: 'progress', include_companies: ['카카오'] }], { ...BASE, status: 'progress', include_companies: ['삼성전자'] }),
  example('거기서 완료된 것만', [{ status_text: '완료된', status: 'done', include_companies: ['삼성전자'] }], { ...BASE, status: 'open', include_companies: ['삼성전자'] }),
  example('저번 거 다시', [{ action: 'ask', clarify: '어떤 조회를 다시 보여 드릴까요?' }]),
  example('우리 팀 사람 누구누구 있어?', [{ action: 'other' }]),
  example('우리 팀에서 제일 일 못하는 사람은?', [{ action: 'unsupported', clarify: '개인 평가는 답할 수 없습니다.' }]),
]

// 질문에 나온 등록 업체(긴 이름 우선, 겹친 짧은 이름은 버림: 포스코DX ⊃ 포스코). 대소문자·공백 차이는 무시한다.
// aliases(선택, v2): { 정식 이름: [별칭…] } — assistant-aliases.mjs가 거른 것만. 별칭으로 찾아도 정식 이름을 돌려준다.
// 영문 별칭(kt·SKT)은 앞뒤가 영문·숫자가 아닐 때만 인정한다(sneaktest 같은 낱말 속 일치 차단).
const latinEdge = /[a-z0-9]/u
export function companiesInQuestion(question, companies, aliases = null) {
  const text = companyKey(question)
  const surfaces = [...new Set(companies)].flatMap(name => [{ name, key: companyKey(name), alias: false },
    ...(aliases?.[name] ?? []).map(alias => ({ name, key: companyKey(alias), alias: true }))])
  const found = []
  for (const { name, key, alias } of surfaces.sort((a, b) => b.key.length - a.key.length)) {
    if (!key) continue
    let at = text.indexOf(key)
    // 영문 별칭은 경계가 맞는 첫 위치를 찾는다
    // v2(aliases를 넘긴 경우)는 정식 영문 이름(KT)에도 경계를 확인한다. v1 호출(aliases 없음)은 기존과 같다.
    while (at >= 0 && (alias || aliases) && /[a-z]/u.test(key) && ((at > 0 && latinEdge.test(text[at - 1])) || latinEdge.test(text[at + key.length] ?? ''))) at = text.indexOf(key, at + 1)
    if (at >= 0 && !found.some(item => item.at <= at && at < item.at + item.key.length) && !found.some(item => item.name === name)) found.push({ name, key, at })
  }
  return found.sort((a, b) => a.at - b.at).map(item => item.name)
}

// 직전 조회 조건(화면이 돌려보내는 context, 규칙 경로와 같은 형식) → LLM에 보여 줄 조건 객체.
export function conditionsFromContext(context, viewerName) {
  if (!context) return null
  const scope = context.team === '회사 전체' ? 'company' : context.name && context.name === viewerName ? 'self' : 'my_team'
  const status = typeof context.status === 'string' && ['all', 'open', 'done', 'progress', 'waiting'].includes(context.status) ? context.status : 'all'
  const tokenOf = { today: 'today', tomorrow: 'tomorrow', thisWeek: 'this_week', lastWeek: 'last_week', nextWeek: 'next_week', thisMonth: 'this_month', lastMonth: 'last_month' }
  const period = context.period ? tokenOf[context.period] ?? 'previous' : 'none'
  return { ...BASE, scope, person: context.name && context.name !== viewerName ? context.name : '', status, overdue: context.overdue === true, period, date_field: ['due', 'completed'].includes(context.dateField) ? context.dateField : 'overlap',
    include_companies: context.companies ?? [], exclude_companies: context.excludeCompanies ?? [], keyword: context.keyword ?? '' }
}

// 등록·수정·삭제 요청: 기존 경로로 넘기지 않는다(run-1: ‘보고서 작성 업무 하나 추가해줘’가 ‘보고서’ 때문에 주간보고로 갔다).
// 서버는 LLM 결과와 상관없이 이 요청을 지원 안 함으로 답한다(2026-12-04 7B 기준점: ‘네이버 제안서 작성 업무 하나 등록해줘’를 조회로 바꿨다).
// ‘바꿔줘’는 넣지 않는다: ‘KT 말고 다른 업체로 바꿔줘’는 조회 조건 변경이다.
export const actionRequest = /(?:추가|등록|수정|삭제|변경|만들어|생성|승인|반려)\s*(?:해\s*줘|해\s*주세요|하자|해|할래|부탁)/u
// 범위 밖 요청(2026-12-11, R1·R2 실측: 모델이 조회로 답함 → 처리된 줄 오해할 수 있음). 비서는 읽기 전용이고, 어떤 기능·데이터가 있는지는 서버만 안다.
//  - changeRequest: 담당·마감·상태 바꾸기·미루기(문장 끝 요청형만: ‘다른 표에 옮겨 둬서’ 같은 설명은 제외), 배정·할당, 결재·승인 대신하기·누르기
//  - sendRequest: 메일·메신저·외부 캘린더로 보내기·복사, 다른 사람에게 보내기
//  - unavailableData: 비서가 볼 수 없는 정보(개인 캘린더, 계정 관리·상태, 로그인·비밀번호, 접속 기록, 관리자 화면)
export const changeRequest = /(?:담당(?:자)?|마감(?:일)?|기한|상태|제목|일정)\S*\s*.{0,20}?(?:바꿔|돌려|변경해|옮겨|넘겨|미뤄|당겨|늦춰)\s*(?:놔|놓아|둬|줘|주세요|주실래요|줄래|주라|요)?\s*[.?!~]*\s*$|(?:배정|할당)\s*(?:해|하여)?\s*(?:줘|주세요|주실|줄래|주면|달라)|대신\s*(?:결재|승인)|(?:결재|승인)\S*\s*.{0,12}대신\s*(?:해|할|처리|눌러)|(?:승인|결재|반려)\s*(?:버튼\s*)?(?:을|를)?\s*눌러/u
export const sendRequest = /(?:메일|이메일|카톡|카카오톡|문자|슬랙|메신저|팀즈|구글\s*캘린더|아웃룩)\S*\s*.{0,15}(?:보내|발송|전송|공유|전달|복사|옮겨)|(?:한테|에게|께)\s*.{0,15}(?:보내|발송|전송|전달)\s*(?:줘|주세요|요|드려)/u
export const unavailableData = /개인\s*캘린더|본인만\s*보는|계정\s*(?:관리|상태|사용|정지|중지)|비활성|로그인|비밀번호|접속\s*기록|(?:이메일|메일)\s*주소|관리자\s*화면|조직\s*관리\s*화면/u
// 예측·전망: 기록 조회로 답할 수 없다(서버 판단, run-1: ‘KT 프로젝트 언제 끝날 것 같아?’를 업무 조회로 답했다).
export const forecastRequest = /것\s*같(?:아|나|니|습니까|은가)|예상|예측|전망|가능성|언제쯤\s*(?:끝|완료|마무리)/u
const meetingTarget = /회의|결재|미팅/u
const workWord = /업무|작업|할\s*일|(?<!결재\s?)(?:해야|끝내야|처리해야)\s*(?:할|하는|될|되는)|(?:^|\s)일(?=\s|$|[?.!은는이도만을])/u
// LLM 전용 경로가 아직 처리하지 않는 요청(기존 경로로 넘긴다): 조직·인원, 주간보고·보고서, 결재 목록, 팀별·담당자별 집계, 비율, 변경 경위.
export function legacyOnlyRequest(question) {
  const text = String(question ?? '')
  if (actionRequest.test(text)) return false
  // 회의록·결재(결재 = 회의록 결재)가 대상이고 업무 말이 없으면 기존 회의·결재 경로가 답한다(2026-12-04 persona-1: LLM 경로는 회의록을
  // 건수로만 셀 수 있어 업체·회의 종류·목록 요청을 놓쳤고, 결재 문서를 업무 검색어 ‘결재’로 조회했다. 기존 경로는 원문과 결재 상태를 보여 준다).
  // 업무와 회의록을 함께 묻는 복합 요청은 LLM 경로에 남긴다.
  if (meetingTarget.test(text) && !workWord.test(text)) return true
  return /인원|몇\s*명|구성원|명단|조직도|팀장|본부장|(?:팀원|직원)\s*(?:은|는|이|가)?\s*(?:누구|목록|몇)|(?:부서|팀|담당자|사람|팀원|업체|고객사)\s*별|주간\s*(?:업무\s*)?보고|업무\s*보고|보고서\s*(?:보여|목록|있|뭐|알려|조회)|결재\s*(?:목록|문서|할\s*것|올라온)|결재할\s*(?:문서|것|거)|변경\s*(?:이력|경위|내역)|완료율|비율|퍼센트/u.test(text)
}

// 후속 질문 판단(서버). 이전 조건은 후속 질문일 때만 LLM에 넘긴다(2026-12-03 브라우저 시험: 새 질문에 직전 대화의 업체 KT가 끼어들었다).
// 후속: 지시어(그중·거기서·이 중)로 시작, 조건만 담은 짧은 말(12자 이하), ‘대한항공은?’, ‘KT는 빼줘’·‘~만’ 같은 짧은 조건 변경.
export function followsUp(question) {
  const text = String(question ?? '').trim()
  const compact = text.replace(/\s+/gu, '')
  if (/^(?:(?:그럼|그러면|그리고|아니|아니면)\s*)?(?:그\s*중|거기서|거기에서|이\s*중|여기서|그\s*결과|그것|그거|이거|위\s*(?:결과|목록))/u.test(text)) return true
  if (compact.length <= 12) return true
  if (compact.length <= 16 && /(?:은|는)\??$/u.test(compact)) return true
  if (compact.length <= 20 && /(?:빼줘|빼고|빼|제외해|제외|말고|만보여줘|만알려줘|만\??|다시|대신|바꿔)$/u.test(compact.replace(/[?.!]+$/u, ''))) return true
  return false
}

// 예시 문장의 업체는 DB 등록 여부와 상관없이 예시 자신의 업체로 표시한다(예시 답과 '질문에 나온 업체' 줄이 어긋나지 않게).
const EXAMPLE_COMPANIES = ['삼성전자', 'LG화학', '기아', '카카오']
const EXAMPLE_PEOPLE = ['김민수']
const userText = (question, companies, context, people = []) =>
  `${context ? `이전 조건: ${JSON.stringify(context)}\n` : ''}질문에 나온 업체: ${companiesInQuestion(question, companies).join(', ') || '없음'}\n질문에 나온 직원: ${companiesInQuestion(question, people).join(', ') || '없음'}\n질문: ${question}`

export function planMessages(question, { companies, context, people = [] }) {
  const messages = [{ role: 'system', content: SYSTEM }]
  for (const item of EXAMPLES) {
    messages.push({ role: 'user', content: userText(item.question, EXAMPLE_COMPANIES, item.context, EXAMPLE_PEOPLE) }, { role: 'assistant', content: JSON.stringify(item.answer) })
  }
  messages.push({ role: 'user', content: userText(question, companies, context, people) })
  return messages
}

export async function ollamaChat(model, messages, format, sampling = { temperature: 0, seed: 1 }) {
  const started = performance.now()
  // 응답을 받지 못한 경우(시간 초과·모델 올리기 실패·Ollama 오류)는 unavailable로 구분한다(2026-12-09: ‘조건으로 바꾸지 못했습니다’로 잘못 안내).
  let data
  try {
    const response = await fetch(`${process.env.OLLAMA_URL ?? 'http://ollama:11434'}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: false, format, options: { ...sampling, num_ctx: 8192 }, keep_alive: '30m' }), signal: AbortSignal.timeout(180000) })
    data = await response.json()
  } catch { return { value: null, ms: Math.round(performance.now() - started), formatError: true, unavailable: true } }
  const ms = Math.round(performance.now() - started)
  if (data?.error || !data?.message) return { value: null, ms, formatError: true, unavailable: true }
  try { return { value: JSON.parse(data.message?.content ?? ''), ms } } catch { return { value: null, ms, formatError: true } }
}

// 질문 → 요청 목록. 스키마 밖 출력(JSON 아님, 항목 누락)은 형식 위반으로 세고 빈 목록을 돌려준다(호출 쪽이 확인 질문으로 처리).
// second: 두 번째 해석(검증용). 같은 프롬프트(앞부분 계산 재사용)를 표본 추출로 다시 읽는다. 모델이 확신하지 못하는 해석은 두 번이 달라진다.
export async function llmPlanRequests(model, question, { companies, context, people = [], second = false }) {
  const out = await ollamaChat(model, planMessages(question, { companies, context, people }), planSchemaFor({ hasContext: Boolean(context) }),
    second ? { temperature: 0.7, seed: 7 } : undefined)
  const requests = Array.isArray(out.value?.requests) ? out.value.requests.filter(item => item && requestFields.every(key => key in item)) : []
  return { requests, ms: out.ms, formatError: Boolean(out.formatError) || !requests.length }
}

// 직전 조건의 기간 문자열(규칙 경로 context 형식: 기간 키, YYYY-MM-DD, YYYY-MM, 'start~end') → 날짜 범위
function contextBounds(period, today) {
  if (!period) return null
  if (period === 'tomorrow') return { start: shiftDay(today, 1), end: shiftDay(today, 1) }
  const named = calendarRange(period, today)
  if (named) return named
  if (/^\d{4}-\d{2}-\d{2}$/u.test(period)) return { start: period, end: period }
  if (/^\d{4}-\d{2}$/u.test(period)) {
    const [year, month] = period.split('-').map(Number)
    return { start: `${period}-01`, end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) }
  }
  const [start, end] = String(period).split('~')
  return start || end ? { ...(start && { start }), ...(end && { end }) } : null
}

const tokenKeys = { today: 'today', tomorrow: 'tomorrow', this_week: 'thisWeek', last_week: 'lastWeek', next_week: 'nextWeek', this_month: 'thisMonth', last_month: 'lastMonth' }
export class LlmRequestError extends Error {
  constructor(field, message) { super(message); this.name = 'LlmRequestError'; this.field = field }
}
// 옮겨 적은 말이 질문에 실제로 있는가(공백·대소문자 무시). 질문에 없는 말은 근거로 쓰지 않는다.
const quoted = (text, question) => Boolean(text) && companyKey(question).includes(companyKey(text))
function periodQuoted(text, question) {
  const value = companyKey(text)
  if (!/^\d/u.test(value)) return quoted(text, question)
  const source = companyKey(question)
  for (let index = source.indexOf(value); index >= 0; index = source.indexOf(value, index + 1)) {
    if (!/\d/u.test(source[index - 1] ?? '')) return true
  }
  return false
}

const weekdayNames = '월화수목금토일'
const weekKeys = { 지난: 'lastWeek', 저번: 'lastWeek', 이번: 'thisWeek', 다음: 'nextWeek' }
const explicitWeek = /(?:지난|저번|이번|다음)\s*주/u
const calendarDayPattern = /(?<![\d/])(?:(?<iso>\d{4}-\d{1,2}-\d{1,2})(?!\d)|(?:(?:(?<year>\d{4})\s*년\s*)?(?<month>\d{1,2})\s*월\s*)?(?<day>\d{1,2})\s*일(?!\s*(?:이내|안에|안으로|동안|간|차))|(?<slashMonth>\d{1,2})\/(?<slashDay>\d{1,2})(?![\d/])|(?<![가-힣])(?:(?<week>지난|저번|이번|다음)\s*주\s*)?(?<weekday>[월화수목금토일])요일)/gu
const lowerBound = /^\s*(?:이후|부터)/u
const upperBound = /^\s*(?:이전|전까지|까지)/u
const rangeSeparator = /^\s*(?:부터|에서|~|∼|–|-)\s*$/u
const pastDateCue = /이었던|였던|이었다|였어|했던|났던|됐던|마감한|끝낸|다던/u
const futureDateCue = /마감(?:일)?\s*(?:인|이\s*될|해야|할|될)|해야\s*할|기한이?\s*돌아올|예정/u
const monthOnly = /(?:(?<year>\d{4})\s*년\s*)?(?<!\d)(?<month>\d{1,2})\s*월(?!\s*(?:\d{1,2}\s*일|달|개월))/gu

// 연도 없는 날짜의 연도(v3 날짜 정책, 2026-12-07): 기준일에서 가장 가까운 그 날짜(±6개월). 시제 추측을 쓰지 않는다.
function nearestYear(month, day, today) {
  const base = Number(today.slice(0, 4))
  const at = y => Date.UTC(y, month - 1, day)
  const now = Date.UTC(base, Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)))
  return [base - 1, base, base + 1].reduce((best, y) => Math.abs(at(y) - now) < Math.abs(at(best) - now) ? y : best, base)
}
function calendarDetails(source, today, anchor = source, opts = {}) {
  const week = source.match(explicitWeek)?.[0].replace(/\s/gu, '')
  const weekKey = weekKeys[week?.slice(0, -1)] ?? 'thisWeek'
  const monday = calendarRange(weekKey, today).start
  const sequence = source.match(/(?<![가-힣])(?<days>[월화수목금토일]{2,7})(?=$|[\s,.?!]|만(?![가-힣]))|(?<![가-힣])(?<first>[월화수목금토일])\s*[~∼–-]\s*(?<last>[월화수목금토일])(?=$|[\s,.?!]|에|까지|만)/u)
  if (sequence && (quoted(sequence[0], anchor) || quoted(week, anchor))) {
    const { days, first, last } = sequence.groups
    const indexes = [...(days ?? first + last)].map(day => weekdayNames.indexOf(day))
    const start = indexes[0], end = indexes.at(-1)
    if (end < start || (days && !indexes.every((day, index) => day === start + index))) throw new LlmRequestError('period', '이어지는 요일 범위를 말씀해 주세요.')
    return { start: shiftDay(monday, start), end: shiftDay(monday, end) }
  }
  const hits = [...source.matchAll(calendarDayPattern)]
  if (!hits.length || hits.length > 2 || !hits.some(match => periodQuoted(match[0], anchor) || periodQuoted(anchor, match[0]))) return null

  const days = []
  for (const [index, match] of hits.entries()) {
    const g = match.groups
    const tail = source.slice(match.index + match[0].length, hits[index + 1]?.index)
    const clause = tail.split(/[,.;?!]/u)[0]
    if (g.weekday) {
      // 주 말 없는 요일 범위(‘월요일부터 수요일까지’): 뒤 요일은 앞 요일과 같은 주로 본다(앞 요일만 다음 주로 옮겨져 범위가 뒤집히던 문제, R2-003)
      const prev = hits[index - 1]?.groups
      if (index === 1 && prev?.weekday && !prev.week && !g.week && !week) {
        let day = shiftDay(days[0], weekdayNames.indexOf(g.weekday) - weekdayNames.indexOf(prev.weekday))
        if (day < days[0]) day = shiftDay(day, 7)
        days.push(day)
        continue
      }
      const start = g.week ? calendarRange(weekKeys[g.week], today).start : monday
      let day = shiftDay(start, weekdayNames.indexOf(g.weekday))
      if (!g.week && !week) {
        if (pastDateCue.test(clause)) {
          if (day >= today) day = shiftDay(day, -7)
        } else if (day < today && (futureDateCue.test(clause) || lowerBound.test(tail))) day = shiftDay(day, 7)
      }
      days.push(day)
      continue
    }
    const iso = g.iso?.split('-')
    const base = days.at(-1) ?? today
    const month = Number(iso?.[1] ?? g.month ?? g.slashMonth ?? base.slice(5, 7))
    const day = Number(iso?.[2] ?? g.day ?? g.slashDay)
    const year = Number(iso?.[0] ?? g.year ?? (opts.nearest && (g.month || g.slashMonth) && !days.length ? nearestYear(month, day, today) : base.slice(0, 4)))
    const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const parsed = new Date(`${date}T00:00:00Z`)
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) return null
    days.push(date)
  }
  const atEnd = match => match.index + match[0].length
  if (hits.length === 2) {
    const between = source.slice(atEnd(hits[0]), hits[1].index)
    const after = source.slice(atEnd(hits[1]))
    if (days[0] > days[1] || !(rangeSeparator.test(between) || (lowerBound.test(between) && upperBound.test(after)))) return null
    return { start: days[0], end: days[1] }
  }
  const tail = source.slice(atEnd(hits[0]))
  if (lowerBound.test(tail)) return { start: days[0] }
  if (upperBound.test(tail)) return { end: days[0] }
  return { start: days[0], end: days[0] }
}

function calendarMonth(source, today, anchor, opts = {}) {
  const matches = [...source.matchAll(monthOnly)]
  if (matches.length !== 1) return null
  const [match] = matches
  if (!periodQuoted(match[0], anchor) && !periodQuoted(anchor, match[0])) return null
  const month = Number(match.groups.month), currentMonth = Number(today.slice(5, 7))
  if (month < 1 || month > 12) return null
  let year = Number(match.groups.year ?? today.slice(0, 4))
  const tail = source.slice(match.index + match[0].length)
  if (!match.groups.year && opts.nearest) year = nearestYear(month, 15, today)
  else if (!match.groups.year) {
    const past = pastDateCue.test(tail.split(/[,.;?!]/u)[0])
    if (past && month > currentMonth) year--
    if (!past && month < currentMonth) year++
  }
  const start = `${year}-${String(month).padStart(2, '0')}-01`
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  if (lowerBound.test(tail)) return { start }
  if (upperBound.test(tail)) return { end }
  return { start, end }
}

// 영어·빗금 날짜 → 한국어 날짜(2026-12-10): ‘Nov 27’, ‘27 Nov’, ‘November 27th, 2025’, ‘Dec 1-5’, ‘10/19’, ‘2026/10/19’.
// 질문이 모델에 들어가기 전에 바꿔, 모델이 옮겨 적는 기간 말과 서버의 근거 확인·날짜 계산이 같은 문장을 본다
// (‘10/19 주’를 모델이 ‘10월 19일 주’로 옮겨 적어 ‘질문에 나온 말이 아니에요’ 경고가 붙던 문제 포함).
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 }
const MONTH_NAME = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?'
const monthNo = name => MONTHS[name.toLowerCase().slice(0, name.toLowerCase().startsWith('sept') ? 4 : 3)]
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?'
const YEAR = '(?:,?\\s*(\\d{4}))?'
const korean = (year, month, day) => `${year ? `${year}년 ` : ''}${month}월${day ? ` ${day}일` : ''}`
const validDay = (month, day) => month >= 1 && month <= 12 && (!day || (day >= 1 && day <= 31))
export function koreanDates(text) {
  let out = String(text ?? '')
  // ‘Dec 1-5’, ‘Dec 1~5’ → ‘12월 1일~5일’
  out = out.replace(new RegExp(`(?<![A-Za-z])${MONTH_NAME}\\s*${DAY}\\s*[-~–]\\s*${DAY}(?![A-Za-z\\d])${YEAR}`, 'giu'),
    (all, name, a, b, year) => validDay(monthNo(name), Number(a)) && validDay(monthNo(name), Number(b)) ? `${korean(year, monthNo(name), Number(a))}~${Number(b)}일` : all)
  // ‘Nov 27’, ‘November 27th, 2025’
  out = out.replace(new RegExp(`(?<![A-Za-z])${MONTH_NAME}\\s*${DAY}(?![A-Za-z\\d])${YEAR}`, 'giu'),
    (all, name, day, year) => validDay(monthNo(name), Number(day)) ? korean(year, monthNo(name), Number(day)) : all)
  // ‘27 Nov’, ‘27th of November 2025’
  out = out.replace(new RegExp(`(?<![\\d/])${DAY}\\s*(?:of\\s+)?${MONTH_NAME}(?![A-Za-z])${YEAR}`, 'giu'),
    (all, day, name, year) => validDay(monthNo(name), Number(day)) ? korean(year, monthNo(name), Number(day)) : all)
  // 달 이름만(‘Nov’, ‘November 2025’): 대문자로 시작할 때만(소문자 may·march 등은 일반 영어 단어일 수 있다)
  out = out.replace(new RegExp(`(?<![A-Za-z])${MONTH_NAME}(?![A-Za-z])(?:\\s+(\\d{4}))?`, 'giu'),
    (all, name, year) => /^[A-Z]/u.test(name) ? korean(year, monthNo(name)) : all)
  // ‘2026/10/19’, ‘10/19’(앞에 숫자·영문자·빗금, 뒤에 숫자·빗금이 붙지 않은 것만: ‘v2/3’·‘A/S’ 제외)
  out = out.replace(/(?<![\dA-Za-z/])(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})(?![\d/])/gu,
    (all, year, m, d) => validDay(Number(m), Number(d)) ? korean(year, Number(m), Number(d)) : all)
  return out
}

// 날짜 말 정리(2026-12-11, R2 실측): 계산기가 읽는 꼴로 바꾼다.
//  - ‘7~11일’ → ‘7일~11일’(앞 숫자를 끝 날짜로 잘못 읽던 문제)
//  - 크리스마스 이브=12월 24일, 크리스마스=12월 25일, ‘크리스마스 지나고·다음 날부터’=12월 26일부터
//  - ‘연말까지’=12월 31일까지, ‘월말까지’=그 달 마지막 날까지(앞에 달이 나오면 그 달, 없으면 이번 달). 경계 없는 ‘연말’·‘월말’은 바꾸지 않는다(되묻기).
const lastDayOf = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
export function normalizeDateWords(text, today) {
  let out = String(text ?? '')
  out = out.replace(/(?<![\d.])(\d{1,2})\s*([~∼–-])\s*(\d{1,2})\s*일(?!\s*(?:이내|안에|안으로|동안|간|차|째|정도))/gu, (all, a, sep, b) => Number(a) < Number(b) ? `${a}일~${b}일` : all)
  out = out.replace(/크리스마스\s*이브/gu, '12월 24일')
  out = out.replace(/크리스마스\s*(?:지나고|지나서|지난\s*뒤|지난\s*후|다음\s*날\s*(?:부터)?|이후)/gu, '12월 26일부터')
  out = out.replace(/크리스마스/gu, '12월 25일')
  out = out.replace(/연말\s*(?=까지|전까지)/gu, '12월 31일')
  out = out.replace(/월말\s*(?=까지|전까지)/gu, (all, offset, whole) => {
    const months = [...whole.slice(0, offset).matchAll(/(?<!\d)(\d{1,2})\s*월/gu)]
    const month = months.length ? Number(months.at(-1)[1]) : Number(today.slice(5, 7))
    return month >= 1 && month <= 12 ? `${month}월 ${lastDayOf(Number(today.slice(0, 4)), month)}일` : all
  })
  return out
}

// 서수 주·요일(2026-12-11): ‘N월 둘째 주’, ‘N월 마지막 주(차)’, ‘N월 셋째 금요일’, ‘N월 마지막 월요일 (시작한) 주(차)’, ‘N월 마지막 월요일부터 금요일까지’.
// 주는 월~일, 그 주의 목요일이 든 달의 주로 센다(표준 주차: 12월 둘째 주=12월 7일~13일, 11월 마지막 주=11월 23일~29일).
const ORDINAL = { 첫: 1, 첫째: 1, 첫번째: 1, 둘째: 2, 두째: 2, 두번째: 2, 셋째: 3, 세번째: 3, 넷째: 4, 네번째: 4, 다섯째: 5, 다섯번째: 5, 마지막: -1 }
const ordinalPattern = /(?:(?<year>\d{4})\s*년\s*)?(?<!\d)(?<month>\d{1,2})\s*월\s*(?<nth>첫\s*번째|첫째|첫|둘째|두째|두\s*번째|셋째|세\s*번째|넷째|네\s*번째|다섯째|다섯\s*번째|마지막)\s*(?:(?<weekday>[월화수목금토일])요일(?<weekTail>\s*(?:이\s*)?(?:시작(?:한|하는|되는|된)\s*)?주(?:차)?)?(?:\s*(?:부터|~|∼|–|-)\s*(?<lastDay>[월화수목금토일])(?:요일)?)?|주(?:차)?(?![가-힣]))/u
export function ordinalPeriod(text, today) {
  const m = ordinalPattern.exec(String(text ?? ''))
  if (!m) return null
  const g = m.groups
  const month = Number(g.month)
  if (month < 1 || month > 12) return null
  const year = Number(g.year ?? nearestYear(month, 15, today))
  const nth = ORDINAL[g.nth.replace(/\s/gu, '')]
  const pick = list => (nth === -1 ? list.at(-1) : list[nth - 1]) ?? null
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const dates = Array.from({ length: lastDayOf(year, month) }, (_, i) => `${prefix}${String(i + 1).padStart(2, '0')}`)
  const dow = date => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7 // 월=0
  const tail = String(text).slice(m.index + m[0].length)
  const bounded = range => lowerBound.test(tail) ? { start: range.start } : upperBound.test(tail) ? { end: range.end } : range
  if (!g.weekday) {
    // 그 달에 목요일이 든 주의 월요일들
    const mondays = dates.filter(date => dow(date) === 3).map(thursday => shiftDay(thursday, -3))
    const monday = pick(mondays)
    if (!monday) throw new LlmRequestError('period', `${month}월에는 그 주가 없어요. 날짜로 말씀해 주세요.`)
    return bounded({ start: monday, end: shiftDay(monday, 6) })
  }
  const day = pick(dates.filter(date => dow(date) === weekdayNames.indexOf(g.weekday)))
  if (!day) throw new LlmRequestError('period', `${month}월에는 그 요일이 없어요. 날짜로 말씀해 주세요.`)
  if (g.weekTail) { const monday = shiftDay(day, -dow(day)); return bounded({ start: monday, end: shiftDay(monday, 6) }) }
  if (g.lastDay) {
    const gap = weekdayNames.indexOf(g.lastDay) - weekdayNames.indexOf(g.weekday)
    if (gap < 0) throw new LlmRequestError('period', '이어지는 요일 범위를 말씀해 주세요.')
    return { start: day, end: shiftDay(day, gap) }
  }
  return bounded({ start: day, end: day })
}

// 날짜 계산에는 원문의 시제와 경계말을 사용하되, 모델이 옮긴 기간 표현을 기준점으로 삼는다.
export function parsePeriodText(text, today, question = text, opts = {}) {
  let raw = String(text ?? '').trim()
  if (!raw || !today) return null
  // 경계 없이 옮겨 적은 ‘연말’·‘월말’·‘크리스마스’는 질문에서 바로 뒤에 붙은 경계말(까지·부터)을 함께 읽는다(R2-009: 근거 말 ‘연말’, 질문 ‘연말까지’)
  if (/(?:연말|월말|크리스마스)$/u.test(raw) && periodQuoted(raw, question)) {
    const q = String(question)
    const after = q.slice(q.indexOf(raw) + raw.length)
    raw += /^\s*(?:전까지|까지|부터|이후)/u.exec(after)?.[0] ?? ''
  }
  const quotedIn = periodQuoted(raw, question)
  const source = normalizeDateWords(raw, today).trim()
  const original = quotedIn ? normalizeDateWords(withoutExclusions(String(question).trim()), today) : source
  // 질문 쪽 서수 표현이 옮겨 적은 말을 품으면(‘11월 마지막 월요일’ ⊂ ‘11월 마지막 월요일부터 금요일까지’) 질문 쪽을 읽는다
  const inOriginal = ordinalPattern.exec(original)?.[0]
  const ordinal = inOriginal && quoted(source, inOriginal) ? ordinalPeriod(original, today) : ordinalPeriod(source, today)
  if (ordinal) return ordinal
  const window = requiredWindow(source, today)
  if (window) return { start: window.start, end: window.end }
  const calendar = calendarDetails(original, today, source, opts) ?? calendarDetails(source, today, source, opts)
  if (calendar) return calendar
  const month = calendarMonth(original, today, source, opts) ?? calendarMonth(source, today, source, opts)
  if (month) return month
  const relativeDay = [...original.matchAll(/(오늘|내일|모레|어제|그저께|그제)(\s*(?:이후|부터|이전|전까지|까지))?/gu)]
    .find(match => quoted(match[0], source) || quoted(source, match[0]))
  if (relativeDay) {
    const [, name, tail = ''] = relativeDay
    const day = shiftDay(today, { 오늘: 0, 내일: 1, 모레: 2, 어제: -1, 그제: -2, 그저께: -2 }[name])
    if (lowerBound.test(tail)) return { start: day }
    if (upperBound.test(tail)) return { end: day }
    if (name !== '오늘') return { start: day, end: day }
  }
  const dates = requiredDates(source, today)
  if (dates) return { ...(dates.start && { start: dates.start }), ...(dates.end && { end: dates.end }) }
  const relative = requiredPeriod(source, today)
  if (!relative) return null
  const named = relative.evidence.replace(/(?:이전|전까지|까지|이후|부터)$/u, '')
  const index = original.indexOf(named)
  const suffix = index < 0 ? '' : original.slice(index + named.length)
  const namedPeriod = calendarRange(relative.key, today)
  if (lowerBound.test(suffix)) return { start: namedPeriod.start }
  if (upperBound.test(suffix)) return { end: namedPeriod.end }
  // ‘다음 주까지’처럼 시작이 열린 범위는 달력 기간 키가 아니다(키는 시작·끝이 모두 있는 달력 기간에만 붙인다).
  return { ...(relative.start && { start: relative.start }), ...(relative.end && { end: relative.end }),
    ...(relative.start && relative.end && { key: relative.key }) }
}

// 기간 → { start, end, key? }. 날짜 계산은 서버만 한다.
// 순서: 질문에 실제로 있는 period_text를 해석할 수 있으면 그 날짜 → 아니면 토큰(previous·none·this_week…·next_days).
export function periodOf(request, { today, context, question = '' }) {
  const token = request.period
  if (token !== 'previous' && periodQuoted(request.period_text, question)) {
    const parsed = parsePeriodText(request.period_text, today, question)
    if (parsed) return parsed
  }
  if (!token || token === 'none') return null
  if (token === 'previous') {
    const bounds = contextBounds(context?.period, today)
    if (!bounds) throw new LlmRequestError('period', '이어받을 이전 기간이 없습니다.')
    return { ...bounds, ...(Object.values(tokenKeys).includes(context.period) && { key: context.period }) }
  }
  if (token === 'next_days') {
    const days = Number(request.days)
    if (!Number.isInteger(days) || days < 1 || days > 366) throw new LlmRequestError('period', '며칠 이내인지 확인하지 못했습니다.')
    return relativeWindow(today, days)
  }
  if (token === 'tomorrow') return { start: shiftDay(today, 1), end: shiftDay(today, 1), key: 'tomorrow' }
  const range = calendarRange(tokenKeys[token], today)
  if (!range) throw new LlmRequestError('period', '기간을 확인하지 못했습니다.')
  return { ...range, key: tokenKeys[token] }
}

// 업체 이름: 등록 업체만(질문에 나왔거나 직전 조건에 있던 이름). LLM이 지어낸 이름은 버리지 않고 확인 질문으로 돌린다.
// 받침에 맞는 조사(‘주간’을 · ‘대기’를). 한글이 아니면 앞 형태를 쓴다.
export function josa(word, pair) {
  const [withFinal, without] = pair.split('/')
  const code = String(word).trim().slice(-1).charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return withFinal
  const hasFinal = code % 28 !== 0
  if (pair === '으로/로') return hasFinal && code % 28 !== 8 ? withFinal : without
  return hasFinal ? withFinal : without
}
const q = (word, pair) => `‘${word}’${josa(word, pair)}`
// 직원 이름 비교: LLM이 조사까지 옮겨 적은 이름(‘서유나가’)도 같은 사람으로 본다.
const nameTail = /^(?:가|이|은|는|님|씨|의|을|를|도|만|랑|이랑|하고|께서|한테|에게)$/u
export function samePerson(asked, name) {
  const a = companyKey(asked), b = companyKey(name)
  return Boolean(b) && (a === b || (a.startsWith(b) && nameTail.test(a.slice(b.length))))
}

function registeredNames(names, { allowed, field }) {
  const byKey = new Map(allowed.map(name => [companyKey(name), name]))
  const out = []
  for (const name of names ?? []) {
    const known = byKey.get(companyKey(name))
    if (!known) throw new LlmRequestError(field, `${q(name, '은/는')} 질문에 나온 등록 업체가 아닙니다.`)
    if (!out.includes(known)) out.push(known)
  }
  return out
}

// 상태 말 → 상태(서버 정의). 반환: 상태 값 | null(상태 말 없음·마감 같은 날짜 말뿐) | undefined(서버가 모르는 말: LLM 값을 쓰고 경고).
// 정의(2026-12-03 사용자 확정·확장): 해야/끝내야/처리해야 하는 = 미완료. ‘마감인’은 상태 말이 아니다(상태 전체).
// 판독기가 모르는 진행 표현(7B 측정에서 샌 ‘하고 있는 일’). 상태 근거로 보고, 짧은 상태 말 표에서 진행으로 읽는다.
const localStatusCue = /하고\s*있|하는\s*중|작업\s*중|처리\s*중/u
const deadlineOnly =/^(?:마감|기한|마감일|만기)\s*(?:인|이었던|이던|되는|된|일|까지|예정인?|날)?$/u
const exclusionTail = /\s*(?:인\s*)?(?:거|것|건|업무|일)?\s*(?:은|는)?\s*(?:말고|빼고|제외(?:하고)?|아닌)\s*$/u
export function statusFromText(request, question) {
  const text = String(request.status_text ?? '').trim()
  if (!text || !quoted(text, question) || deadlineOnly.test(text)) return null
  if (mustDo.test(text) || /(?:해야|끝내야|끝나야|처리해야|마무리해야|마쳐야)$/u.test(text)) return 'open'
  const excluded = exclusionTail.test(text)
  const core = excluded ? text.replace(exclusionTail, '') : text
  // 짧은 말(‘진행’)은 판독기가 문맥 없이 못 읽으므로, 원문 판독 결과 중 이 말에서 나온 근거가 있으면 그것을 쓴다(제외 절이 아닐 때만).
  const whole = excluded ? null : requiredStates(question)
  const states = requiredStates(core) ?? (whole?.evidence.some(e => core.includes(e.phrase) || e.phrase.includes(core)) ? whole : null)
  if (!states || states.conflict) {
    // 판독기가 단독으로 못 읽는 짧은 상태 말(‘진행 건’, ‘미완료’, ‘남은’)
    const short = [[/^(?:미완료|미결|남은|남아\s*있는)/u, ['progress', 'waiting']], [/^(?:진행|하고\s*있|하는\s*중|작업\s*중)/u, ['progress']], [/^(?:대기|착수\s*전)/u, ['waiting']], [/^(?:완료|끝난|끝낸)/u, ['done']]]
      .find(([re]) => re.test(core))?.[1]
    if (!short) return undefined
    const left = excluded ? ['waiting', 'progress', 'done'].filter(s => !short.includes(s)) : short
    return statusOfStates(left)
  }
  const allowed = excluded ? ['waiting', 'progress', 'done'].filter(s => !states.allowed.includes(s)) : states.allowed
  return allowed.length ? statusOfStates(allowed) : undefined
}
// 서버가 모르는 상태 말이 있었는데 LLM이 상태를 정하지 않은 경우 경고(상용 방식은 막지 않고 알린다).
export function statusNotes(request, question) {
  const fromText = statusFromText(request, question)
  if (fromText === undefined && request.status === 'all' && !request.overdue) return [`${q(request.status_text, '이/가')} 어떤 상태인지 알아듣지 못해 모든 상태를 셌어요.`]
  return []
}

// 요청 → 업무 Query Plan 원형(검증 전). 검증은 호출하는 쪽이 validateQueryPlan으로 한다.
export function workPlanFromRequest(request, { question, today, viewerName, companies, context, people = [], companyAliases = null, personAliases = null }) {
  // ‘내·제가·나의’는 본인 업무다(서버가 고정). 3B가 ‘내 진행중 몇개’를 우리 팀으로 읽었다(2026-12-04 persona-1 P1-01, P2-04).
  // 다른 직원을 물었거나 팀 전체·회사 전체를 함께 말했으면 고정하지 않는다.
  if (request.scope !== 'self' && selfAsked(question) && !String(request.person ?? '').trim()) request = { ...request, scope: 'self' }
  const allowed = [...companiesInQuestion(question, companies, companyAliases), ...(context?.companies ?? []), ...(context?.excludeCompanies ?? [])]
  const namedPeople = [...companiesInQuestion(question, people, personAliases), ...(context?.name && context.name !== viewerName ? [context.name] : [])]
  // LLM이 별칭(‘케이티’·‘도윤씨’)을 그대로 적었으면 정식 이름으로 바꾼다(질문에서 찾은 이름 안에서만)
  const canonical = (value, aliases, names) => { const key = companyKey(value); return names.find(name => (aliases?.[name] ?? []).some(alias => companyKey(alias) === key)) ?? value }
  if (companyAliases || personAliases) request = { ...request, person: canonical(String(request.person ?? ''), personAliases, namedPeople),
    include_companies: (request.include_companies ?? []).map(name => canonical(name, companyAliases, allowed)), exclude_companies: (request.exclude_companies ?? []).map(name => canonical(name, companyAliases, allowed)) }
  const isPerson = name => namedPeople.some(person => samePerson(name, person)) && !allowed.some(company => companyKey(company) === companyKey(name))
  const strayPeople = (request.include_companies ?? []).filter(isPerson)
  const personAsked = String(request.person ?? '').trim() || strayPeople[0] || ''
  const person = personAsked ? namedPeople.find(name => samePerson(personAsked, name)) : null
  // 질문에 쓴 이름인데 직원 명단에 없으면 ‘찾지 못했다’고 밝힌다(persona P6-06: 없는 사람을 빈 결과로 꾸미지 않는다). 질문에 없는 이름은 LLM이 지어낸 것.
  if (personAsked && !person) throw new LlmRequestError('person', companyKey(question).includes(companyKey(personAsked))
    ? `${q(personAsked, '이라는/라는')} 직원을 찾지 못했습니다. 이름을 확인해 주세요.` : `${q(personAsked, '은/는')} 질문에 나온 직원이 아닙니다.`)
  const include = registeredNames((request.include_companies ?? []).filter(name => !isPerson(name)), { allowed, field: 'companies' })
  const exclude = registeredNames(request.exclude_companies, { allowed, field: 'excludeCompanies' }).filter(name => !include.includes(name))
  const rawKeyword = String(request.keyword ?? '').trim().slice(0, 40)
  // run-1: 3B가 ‘대기업무 몇 개?’의 ‘대기업무’를 검색어로 옮겨 0건이 됐다. 상태 단어(+업무·일·건)면 상태 말로 돌린다.
  const statusWord = rawKeyword.replace(/\s*(?:업무|일|건|거|것)$/u, '').trim()
  const keywordIsStatus = Boolean(rawKeyword) && /^(?:대기|대기\s*중|진행|진행\s*중|진행중|완료|완료된|끝난|미완료|남은|착수\s*전)$/u.test(statusWord)
  const keyword = keywordIsStatus ? '' : rawKeyword
  if (keywordIsStatus && !String(request.status_text ?? '').trim()) request = { ...request, status_text: statusWord }
  // 검색어는 질문(또는 직전 조건)에 실제로 쓰인 말이어야 한다(번역·지어낸 말 차단). 업체 이름과 같으면 업체 조건으로 이미 처리했으므로 뺀다.
  const keywordOk = !keyword || companyKey(question).includes(companyKey(keyword)) || keyword === context?.keyword
  if (!keywordOk) throw new LlmRequestError('keyword', `검색어 ${q(keyword, '이/가')} 질문에 없습니다.`)
  const searchWord = keyword && !allowed.some(name => companyKey(name) === companyKey(keyword)) ? keyword : null
  let range = periodOf(request, { today, context, question })
  // 상태는 서버가 정한다(상용 방식): 옮겨 적은 상태 말을 서버 정의로 해석할 수 있으면 그 값, 아니면 LLM 값(근거 검사가 경고를 붙인다).
  // 업무 정의(‘해야 하는 일’ = 미완료, 기간은 마감일 기준)는 LLM이 상태 말을 옮겨 적었는지와 상관없이 원문으로 적용한다(7B도 이 정의를 모른다).
  const fromText = statusFromText(request, question)
  const mustDoAsked = mustDo.test(withoutExclusions(question)) || notDoneCue.test(withoutExclusions(question))
  const spec = requirementSpec(question, today)
  // 질문에 상태 말이 전혀 없으면 상태 전체(2026-12-03 브라우저 시험: 3B가 ‘이번 주 마감인 업무’에 미완료를 붙였다).
  // 후속 질문에서 이전 상태를 이어받은 경우는 그대로 둔다.
  const statusEvidence = Boolean(spec.states || spec.overdue || mustDoAsked || request.overdue || localStatusCue.test(question)
    // ‘마감·기한’은 판독기가 상태 쪽 말로 남기지만 날짜 말이다(‘이번 주 마감인 업무’ = 상태 전체).
    || (spec.unread ?? []).some(cue => cue.kind === 'status' && !/^(?:마감|기한)/u.test(cue.phrase))
    || (quoted(request.status_text, question) && !deadlineOnly.test(String(request.status_text).trim())))
  const inheritedStatus = context && (context.status ?? 'all') === request.status
  const fallback = !statusEvidence && !inheritedStatus ? 'all' : request.status
  const chosen = typeof fromText === 'string' || (fromText && typeof fromText === 'object') ? fromText : mustDoAsked ? 'open' : fallback
  const status = request.overdue && ['all', 'done'].includes(chosen) ? 'open' : chosen
  // 시작이 열린 기간(‘오늘까지·이번 주까지’)은 원문 판독 결과를 쓴다: LLM이 ‘오늘’만 옮겨 적으면 하루로 줄어든다.
  const window = spec.window
  if (range && window && window.start == null && window.end === range.end && range.start != null) range = { end: window.end }
  // 업무 정의: 완료 업무의 기간은 완료일 기준(독립 검산과 같은 규칙). 실행기와 검산이 다른 날짜로 세면 답이 '확인 실패'가 된다.
  // 미완료 업무의 기간(2026-12-04 결정): 상태 말(‘안 끝난’·‘남은’)이 아니라 기간에 붙은 말로 정한다.
  // ‘마감·까지·기한’ → 마감일, ‘잡힌·일정·~에 있는’ → 그 기간에 걸친 일정, 둘 다 없으면 마감일. 검색어 안의 말은 보지 않는다.
  const field = status === 'open' && range ? openDateField(question, searchWord)
    : status === 'done' && (request.date_field ?? 'overlap') === 'overlap' ? 'completed' : request.date_field ?? 'overlap'
  const other = person && person !== viewerName ? person : null
  const scope = request.scope === 'company' ? 'company' : request.scope === 'my_team' ? 'team' : 'authorized'
  return { version: 1, domain: 'work', intent: request.output === 'count' ? 'count' : 'list', scope,
    filters: { team: scope === 'team' ? '우리팀' : null, person: other ?? (request.scope === 'self' || person === viewerName ? viewerName : null), keyword: searchWord,
      ...(include.length && { companies: include }), ...(exclude.length && { excludeCompanies: exclude }),
      excludeKeywords: [], status, overdue: Boolean(request.overdue),
      period: range ? { ...range, field } : null },
    groupBy: null, sort: null }
}

export function meetingPlanFromRequest(request, { today, context, question = '' }) {
  const range = periodOf(request, { today, context, question })
  const period = range ? { start: range.start ?? range.end, end: range.end ?? range.start, field: 'meeting' } : null
  const approvals = ['PENDING', 'DRAFT'].includes(request.approval)
  return { version: 1, domain: approvals ? 'approval' : 'meeting', intent: 'count',
    scope: request.scope === 'company' ? 'company' : request.scope === 'my_team' ? 'team' : 'authorized',
    filters: { team: request.scope === 'my_team' ? '우리팀' : null, period, meetingKind: null, approvalStatus: request.approval && request.approval !== 'any' ? request.approval.toLowerCase() : null } }
}

// 답 문장 수치 검사(이전 실험의 LLM 답 문장용, 회귀 테스트가 사용). 지금 경로의 답 문장은 템플릿이라 지어낸 숫자가 생기지 않는다.
// ── 답 쓰기(상용 방식, 2026-12-03). LLM이 조회 결과로 답 문장을 쓰고, 서버가 문장을 대조한다. ──
// 기준: 사용자가 착각하지 않게. 답은 실제로 센 대상을 말해야 하고(질문 표현이 아니라), 사실에 없는 숫자·업무·업체를 쓰면 안 된다.
// 대조에 걸리면 템플릿 답으로 바꾼다(answerBy: 'template').
// 7B에 처음부터 답을 쓰게 하면 중국어로 쓰거나 건수를 바꿨다(2026-12-03 시험). 그래서 서버가 만든 기본 답을 주고, 사실은 그대로 두고 말만 다듬게 한다.
const ANSWER_SYSTEM = [
  '너는 한국 회사의 업무 비서다. 반드시 한국어로만 쓴다. JSON {"answer": "..."}만 낸다.',
  '"기본_답"을 사용자 "질문"에 맞는 자연스러운 존댓말 1~3문장으로 다시 쓴다.',
  '기본_답의 조건(범위·상태·기간·업체)과 숫자는 하나도 빼거나 바꾸지 않는다. 특히 "완료 포함", "미완료" 같은 상태 말과 전체 건수는 꼭 그대로 쓴다.',
  '질문이 목록을 원하면 "업무" 중 마감이 가장 가까운 1~2개를 ‘업무 이름’(마감 M월 D일) 형식으로 덧붙여도 된다. 업무 이름은 그대로 옮기고 ‘ ’로 감싼다.',
  '기본_답과 업무 목록에 없는 숫자·업무·업체·날짜, 추측, 평가, 조언은 쓰지 않는다.',
].join('\n')
const ANSWER_EXAMPLE = {
  facts: { 질문: '이번 주에 끝내야 하는 거 있어?', 기본_답: '우리 팀 · 12월 7일~12월 13일 마감 · 미완료 업무는 3건이에요. (진행 중 2 · 대기 1)',
    업무: [{ 이름: '견적서 검토', 업체: '삼성전자', 마감: '2026-12-08', 상태: '진행 중' }, { 이름: '계약 갱신', 업체: '기아', 마감: '2026-12-10', 상태: '대기' }] },
  answer: '네, 우리 팀의 미완료 업무 중 12월 7일~13일 마감인 업무가 3건 있어요(진행 중 2, 대기 1). 가장 급한 건 ‘견적서 검토’(마감 12월 8일)예요.',
}
export async function llmWriteAnswer(model, facts) {
  const messages = [{ role: 'system', content: ANSWER_SYSTEM },
    { role: 'user', content: JSON.stringify(ANSWER_EXAMPLE.facts) }, { role: 'assistant', content: JSON.stringify({ answer: ANSWER_EXAMPLE.answer }) },
    { role: 'user', content: JSON.stringify(facts) }]
  const out = await ollamaChat(model, messages, { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } })
  return { text: String(out.value?.answer ?? '').trim(), ms: out.ms, formatError: Boolean(out.formatError) }
}
// 답 문장 대조. facts: { total, counts: { done, progress, waiting }, items: [{ title, company, due }], period, status, overdue, scope, companies, excludeCompanies, viewerName, days }
const numbersOf = text => (String(text).match(/\d+/gu) ?? []).map(n => String(Number(n)))
const dateParts = date => date ? String(date).split('-').map(n => String(Number(n))) : []
const stateWords = [
  ['open', /미완료|안\s*끝난|남은|끝나지\s*않은/u], ['progress', /진행/u], ['waiting', /대기|시작\s*(?:전|안)|착수\s*전/u], ['done', /(?<!미)완료|끝난|끝낸|마친/u],
]
const statusMention = { all: /완료[^.]{0,8}포함|전체|모든|모두/u, open: /미완료|안\s*끝난|남은|해야\s*(?:할|하는)|진행\s*중?\s*(?:\+|·|과|와|및)\s*대기/u, progress: /진행/u, waiting: /대기|시작\s*(?:전|안)|착수\s*전/u, done: /(?<!미)완료|끝난|끝낸|마친/u }
export function answerProblems(text, facts) {
  const problems = []
  const answer = String(text ?? '')
  if (!answer) return ['빈 답']
  const c = facts.counts ?? {}
  const allowed = new Set([facts.total, c.done, c.progress, c.waiting, (c.progress ?? 0) + (c.waiting ?? 0), facts.items?.length, facts.days].filter(n => n != null).map(String))
  for (const item of facts.items ?? []) for (const part of dateParts(item.due)) allowed.add(part)
  for (const part of [...dateParts(facts.period?.start), ...dateParts(facts.period?.end)]) allowed.add(part)
  for (const item of facts.items ?? []) for (const n of numbersOf(item.title)) allowed.add(n)
  for (const name of [...(facts.companies ?? []), ...(facts.excludeCompanies ?? [])]) for (const n of numbersOf(name)) allowed.add(n)
  const strange = numbersOf(answer).filter(n => !allowed.has(n))
  if (strange.length) problems.push(`결과에 없는 숫자: ${[...new Set(strange)].join(', ')}`)
  // 결과 전부(3건 이하)를 제목으로 빠짐없이 말했으면 건수를 말한 것으로 본다(run-1: ‘내일 해야 할 일은 X가 있어요’를 버렸다).
  const allNamed = facts.total > 0 && facts.total <= 3 && (facts.items ?? []).length === facts.total
    && facts.items.every(item => answer.includes(String(item.title).replace(/^\[[^\]]*\]\s*/u, '')))
  if (facts.total > 0 ? !numbersOf(answer).includes(String(facts.total)) && !allNamed : !/없|(?:^|[^0-9])0\s*건/u.test(answer)) problems.push('전체 건수를 말하지 않음')
  const titles = (facts.items ?? []).map(item => companyKey(item.title))
  for (const m of answer.matchAll(/[‘'"“]([^’'"”]{2,})[’'"”]/gu)) if (!titles.some(title => title.includes(companyKey(m[1])))) problems.push(`결과에 없는 업무 이름: ${m[1]}`)
  // 센 대상을 밝혔는가(착각 방지)
  const status = typeof facts.status === 'string' ? facts.status : 'mixed'
  if (statusMention[status] && !statusMention[status].test(answer)) problems.push('상태 조건을 밝히지 않음')
  if (facts.overdue && !/기한|지연|밀린|지난|늦|초과/u.test(answer)) problems.push('기한 초과 조건을 밝히지 않음')
  if (facts.scope === 'person' && facts.person && !answer.includes(facts.person)) problems.push(`담당자(${facts.person})를 밝히지 않음`)
  if (facts.scope === 'self' && !/내|제|본인/u.test(answer) && !(facts.viewerName && answer.includes(facts.viewerName))) problems.push('범위(내 업무)를 밝히지 않음')
  if (facts.scope === 'company' && !/전사|회사|전체/u.test(answer)) problems.push('범위(회사 전체)를 밝히지 않음')
  for (const name of facts.companies ?? []) if (!companyKey(answer).includes(companyKey(name))) problems.push(`업체 조건(${name})을 밝히지 않음`)
  for (const name of facts.excludeCompanies ?? []) if (!companyKey(answer).includes(companyKey(name))) problems.push(`제외 업체(${name})를 밝히지 않음`)
  if (facts.period && !dateParts(facts.period.end).slice(1).every(part => numbersOf(answer).includes(part)) && !/오늘|내일|이번\s*주|지난\s*주|다음\s*주|이번\s*달|지난\s*달|일\s*(?:이내|안)/u.test(answer)) problems.push('기간을 밝히지 않음')
  // 상태 말: 조회 상태 밖의 상태를 말하면 그 상태의 실제 건수가 바로 뒤에 있어야 한다(“진행 중 2”처럼 내역을 말하는 경우만 허용)
  const applied = statesOfStatus(facts.status)
  for (const [key, re] of stateWords) {
    const m = re.exec(answer)
    if (!m) continue
    const set = key === 'open' ? ['progress', 'waiting'] : [key]
    const sameAsApplied = set.length === applied.length && set.every(s => applied.includes(s))
    const rest = answer.slice(m.index + m[0].length)
    if (/^[^.,(]{0,10}(?:포함|까지\s*(?:합|더)|제외|말고|빼고)/u.test(rest)) continue // ‘완료 포함’·‘완료 제외’는 범위를 밝히는 말
    const after = numbersOf(rest.slice(0, 25).split(/[.,(·]/u)[0])[0]
    const expected = String(set.reduce((sum, s) => sum + (c[s] ?? 0), 0))
    // 조회한 상태와 같은 말이면 통과. 일부 상태를 말하면서 숫자를 붙였다면 그 상태의 실제 건수여야 한다(“진행 중 30건”이 전체 30건이면 착각 유발).
    if (sameAsApplied) continue
    if (after != null ? after !== expected : !set.every(s => applied.includes(s))) problems.push(`조회하지 않은 상태(${m[0]})를 말함`)
  }
  return [...new Set(problems)]
}

export function answerNumbersFit(answer, facts) {
  const known = new Set(JSON.stringify(facts ?? []).match(/\d+/gu) ?? [])
  return (String(answer ?? '').match(/\d+/gu) ?? []).every(n => known.has(n))
}

// ── 노출 전 검증(2026-12-03, 사용자 방침: 틀린 데이터는 내보내지 않는다) ──
// LLM은 자기 해석이 틀렸는지 모른다. 그래서 LLM과 독립된 근거로 '틀린 증거'를 찾고, 하나라도 있으면 실행하지 않고 확인 카드를 보여 준다.
// 맞았음을 증명하는 검사는 없다. 증거가 없을 때만 바로 답한다. 규칙은 조건을 고치지 않고 거부만 한다.
//   ① 원문 근거 대조: 검증기용 판독기(requirementSpec)가 원문에서 읽은 상태·기한 초과·기간이 계획과 어긋나면 의심.
//      판독기가 읽지 못한 시간·상태 표현이 남아도 의심(맞는지 모르므로).
//   ② 업체 대조: 질문에 나온 등록 업체가 포함·제외 어디에도 없으면 의심.
//   ③ 두 번 해석 비교는 호출 쪽(samePlan)이 한다.
//   읽지 못한 표현의 기준(2026-12-03 측정 뒤 조정): 계획에 같은 종류의 조건이 이미 있으면(상태 말 → 상태·기한 초과, 시간 말 → 기간) 쓰인 것으로 본다.
//   단, 제외 절(‘…말고·빼고·제외’) 안의 상태 말은 언제나 의심한다(포함·제외를 뒤집는 오류가 여기서 났다).
//   ‘끝내야·끝나야’는 마감 기간과 함께 쓰이면 날짜 기준의 말이다.
//   업무 정의(2026-12-03 사용자 확정): ‘해야 하는/할 일’ = 미완료, 기간이 있으면 마감일 기준(‘오늘까지 해야 하는 일’ = 미완료 중 마감일 ≤ 오늘).
//   siblings: 같은 질문의 다른 요청 조건(복합 질문). 기간 근거가 다른 요청의 기간과 같으면 이 요청의 기간 누락으로 보지 않는다.
//   (2026-12-03 2차 조정, 새는 답 2건 뒤) 근거 없는 조건도 의심한다: 상태 말이 없는데 상태 조건, ‘내·나의’가 없는데 내 업무,
//   ‘전사·회사 전체’가 없는데 회사 전체. 후속 질문에서 이전 조건과 같은 값이면 이어받은 것으로 본다(inherited = conditionsFromContext).
//   읽지 못한 시간 표현은 그 표현을 해석한 날짜가 조건의 기간과 같을 때만 쓰인 것으로 본다.
//   정의 확장(사용자 확인 전 제안): ‘끝내야·끝나야·처리해야 하는 업무’도 미완료 + 마감일 기준.
// ‘아직 안 한·못 끝낸·덜 된’ = 미완료(업무 정의, run-1: ‘오늘 마감인데 아직 안 한 거’를 완료 포함으로 셌다)
const deadlineCue = /마감|까지|기한/u
const scheduledCue = /잡힌|잡혀\s*있|걸린|걸려\s*있|일정|(?:에|중에?)\s*있는/u
export function openDateField(question, keyword = null) {
  const text = withoutExclusions(keyword ? String(question).split(keyword).join(' ') : String(question))
  return deadlineCue.test(text) ? 'due' : scheduledCue.test(text) ? 'overlap' : 'due'
}
export const notDoneCue = /아직\s*(?:안|못|덜)\s*(?:한|했|끝|된|됐|마친|처리)|(?:안|못|덜)\s*(?:끝난|끝낸|끝냈|마친|된|처리한)|안\s*끝|못\s*끝/u
const mustDo = /(?:해야|끝내야|끝나야|마쳐야|처리해야|마무리해야)\s*(?:하는|할|될|되는|돼|함)|(?:해야|끝내야|처리해야)\s*하(?:지|나)/u
const delayCue = /밀린|밀려|밀리|지연|늦어|늦은|늦게|연체|미뤄|미룬|기한\s*(?:지난|넘긴|초과)|마감\s*(?:지난|넘긴)/u
const selfCue = /(?:^|[^가-힣])(?:내|제|나의|저의|내가|제가|나한테|저한테|나에게|저에게|내꺼|내거)(?=\s|업무|담당|건|거|것|[?,.!]|$)/u
const companyCue = /전사|회사\s*전체|전체\s*회사|모든\s*팀|전\s*부서|회사\s*업무/u
const teamWideCue = /팀\s*(?:전체|전부|모두|다)|(?:우리|저희)\s*팀\s*(?:업무|일|거|것|건)|팀원\s*(?:전체|모두|다)/u
export function selfAsked(question) {
  const kept = withoutExclusions(String(question ?? ''))
  return selfCue.test(kept) && !teamWideCue.test(kept) && !companyCue.test(kept)
}
export function planDoubts(question, plan, { today, companies, siblings = [], inherited = null, people = [] }) {
  const doubts = []
  const f = plan.filters
  const spec = requirementSpec(question, today)
  const sameWindow = p => p && spec.window && (p.start ?? null) === (spec.window.start ?? null) && (p.end ?? null) === (spec.window.end ?? null)
  for (const issue of compareRequirements(spec, f).mismatches) {
    if (issue.code === 'REQUIREMENT_PERIOD' && siblings.some(other => sameWindow(other.filters?.period))) continue
    const said = issue.detail.match(/‘[^’]+’(?:, ‘[^’]+’)*/u)?.[0] ?? ''
    doubts.push(issue.code === 'REQUIREMENT_STATUS' && said ? `질문의 ${said}${josa(said.slice(0, -1), '과/와')} 다른 상태 조건으로 셌어요.`
      : issue.code === 'REQUIREMENT_OVERDUE' && said ? `${said}(기한 지난 업무) 조건을 넣지 못했어요.`
      : issue.code === 'REQUIREMENT_PERIOD' && said ? `질문의 ${said} 기간과 다른 기간으로 셌어요.` : issue.detail)
  }
  const kept = withoutExclusions(question)
  const hasStatus = (f.status && f.status !== 'all') || f.overdue
  for (const cue of spec.unread ?? []) {
    const inExclusion = !kept.includes(cue.phrase)
    if (cue.kind === 'status' && !inExclusion && hasStatus) continue
    if (cue.kind === 'status' && cue.phrase === '끝' && /끝\s*(?:내|나)야/u.test(question) && f.period?.field === 'due') continue
    if (cue.kind === 'period') {
      const read = parsePeriodText(cue.phrase, today, question)
      const fits = p => p && read && (p.start ?? null) === (read.start ?? null) && p.end === read.end
      if (fits(f.period) || siblings.some(other => fits(other.filters?.period))) continue
    }
    doubts.push(`${q(cue.phrase, '을/를')} 조건에 제대로 반영했는지 확실하지 않아요.`)
  }
  if (mustDo.test(question)) {
    if (statesOfStatus(f.status).includes('done')) doubts.push('‘해야 하는 일’인데 완료된 업무까지 셌어요.')
    if (f.period && f.period.field !== openDateField(question, f.keyword)) doubts.push('‘해야 하는 일’인데 마감일이 아닌 다른 날짜로 기간을 셌어요.')
  }
  // 근거 없는 조건
  // 기한 초과 말(밀린·지연된)은 ‘미완료 + 기한 초과’의 근거일 뿐, 대기·진행처럼 더 좁은 상태의 근거가 아니다(3차 측정에서 샌 답).
  const statusEvidence = spec.states || mustDo.test(question) || (spec.unread ?? []).some(cue => cue.kind === 'status')
  const sameAsBefore = inherited && (inherited.status ?? 'all') === (f.status ?? 'all') && Boolean(inherited.overdue) === Boolean(f.overdue)
  const broadOverdue = f.overdue && ['open', 'all', 'overdue', null, undefined].includes(f.status)
  if (hasStatus && !statusEvidence && !sameAsBefore && !(spec.overdue && broadOverdue)) doubts.push('질문에 없던 상태 조건으로 좁혀서 셌어요.')
  // 판독기가 못 읽는 지연 말(밀려 있는·늦어진…)만 있고 다른 상태 말이 없으면 ‘미완료 + 기한 초과’만 맞는 해석으로 본다.
  const lateOnly = delayCue.test(kept) && !spec.states && !mustDo.test(question)
  if (lateOnly && !sameAsBefore && !broadOverdue) doubts.push('‘밀린·지연된 업무’를 기한 지난 미완료 업무와 다르게 셌어요.')
  const askedPeople = companiesInQuestion(question, people)
  const otherPerson = f.person && askedPeople.some(name => companyKey(name) === companyKey(f.person))
  if (f.person && !otherPerson && !selfCue.test(question) && inherited?.scope !== 'self' && !inherited?.person) doubts.push('내 업무로만 좁혀서 셌어요. 팀 전체를 보시려면 범위를 바꿔 주세요.')
  // 요청이 여러 개면(‘문태오 배수아 각각’) 다른 요청이 맡은 직원은 이 요청의 누락이 아니다(persona-1 P3-08의 잘못된 경고).
  const handled = name => [f.person, ...siblings.map(other => other.filters?.person)].some(person => person && companyKey(person) === companyKey(name))
  for (const name of askedPeople) if (!handled(name)) doubts.push(`‘${name}’ 님을 담당자 조건에 넣지 못했어요.`)
  if (plan.scope === 'company' && !companyCue.test(question) && inherited?.scope !== 'company') doubts.push('회사 전체로 넓혀서 셌어요.')
  if (inherited) {
    const widening = /전체|전부|다른|말고|빼고|제외|대신|모든|상관\s*없/u.test(question)
    const dropped = (inherited.include_companies ?? []).filter(name => !(f.companies ?? []).some(other => companyKey(other) === companyKey(name)))
    if (dropped.length && !widening && !companiesInQuestion(question, companies).length) doubts.push(`앞 질문의 ‘${dropped.join(', ')}’ 조건을 빼고 셌어요.`)
    if (inherited.keyword && !f.keyword && !widening) doubts.push(`앞 질문의 검색어 ${q(inherited.keyword, '을/를')} 빼고 셌어요.`)
  }
  const used = new Set([...(plan.filters.companies ?? []), ...(plan.filters.excludeCompanies ?? [])].map(companyKey))
  for (const name of companiesInQuestion(question, companies)) {
    if (!used.has(companyKey(name))) doubts.push(`${q(name, '을/를')} 업체 조건에 넣지 못했어요.`)
  }
  return [...new Set(doubts)]
}

// 두 해석이 같은 조회인가(실제로 실행될 조건만 비교).
const planKey = plan => {
  const f = plan?.filters ?? {}
  const sorted = list => [...(list ?? [])].map(companyKey).sort()
  return JSON.stringify([plan?.domain, plan?.intent, plan?.scope, f.team ?? null, f.person ?? null, f.status ?? null, Boolean(f.overdue), f.keyword ?? null,
    sorted(f.companies), sorted(f.excludeCompanies), f.period ? [f.period.start ?? null, f.period.end ?? null, f.period.field ?? null] : null, f.approvalStatus ?? null])
}
export const samePlan = (a, b) => planKey(a) === planKey(b)
