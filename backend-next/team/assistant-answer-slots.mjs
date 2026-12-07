// LLM 답 쓰기, 자리표 방식(v3 A6.1, 2026-12-07). 설계: docs/AI_ASSISTANT_ARCHITECTURE_V3.md
// 왜: 자유 문장을 정규식으로 대조하면 "무엇이 무엇에 속하는지"(업체의 포함·제외, 업무별 날짜·담당)를 확인하지 못한다
//     (Codex A6 감사: 채택 160건 중 52건 왜곡·누락). 그래서 사실은 서버가 쓰고 LLM은 문장의 틀과 말투만 짠다.
// LLM: 질문에 맞는 문장 틀을 쓴다. 숫자·이름·날짜·조건 말 대신 자리표({조건}·{전체}·{진행중}·{업무1}…)를 쓴다.
// 서버: 자리표 밖에 사실 말(숫자·등록 이름·날짜·상태·기간·제외·판단 말)이 없는지 확인하고, 자리표를 확정 사실로 채운다.
//       업무 하나의 제목·마감·상태·담당은 한 자리표로 함께 채워 서로 섞일 수 없다. 어긋나면 템플릿 답.
// 답 문장 기준(사용자 결정 2026-12-07): 사용자가 정한 조건(날짜·업체·제외·담당자·검색어·특정 상태·기한 초과)과
//   기대와 다를 수 있는 범위(다른 팀·회사 전체)는 {조건}으로 반드시 밝힌다. 뜻이 바뀌지 않는 기본값(우리 팀·모든 상태)은 생략.
import { ollamaChat } from './assistant-llm-path.mjs'
import { conditionParts } from './assistant-facts.mjs'

const SHOWN_ITEMS = 5
const registered = name => String(name ?? '').replace(/\s+\([^)]*\)$/u, '').trim()
const md = day => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`

// 꼭 밝힐 조건(종류와 기본값 여부로만 정한다. 질문 표현은 보지 않는다). 담당자는 본인이어도 사용자가 정한 범위라 밝힌다(Codex A6 감사).
export function mustSay(part, c) {
  if (part.type === 'team') return !c.defaultTeam
  if (part.type === 'status') return !(part.value === 'all' || (part.value === 'open' && c.overdue))
  return true
}
// {조건}: 꼭 밝힐 조건을 자연스러운 꾸밈말로(‘업무’ 앞에 놓인다)
const PHRASE = {
  team: p => p.text, company: p => p.text, person: p => `${registered(p.value)}님 담당`,
  companies: p => p.text, excludeCompanies: p => p.text, keyword: p => p.text, range: p => p.text.replace(/ 기간에 걸친$/u, ' 기간'),
  overdue: () => '기한이 지난', status: p => ({ open: '미완료', progress: '진행 중인', waiting: '대기 중인', done: '완료된' }[p.value] ?? p.text),
}
export const conditionPhrase = (c, today) => conditionParts(c, today).filter(p => mustSay(p, c)).map(p => PHRASE[p.type](p)).join(' ')

const itemText = i => `‘${i.title}’(${[i.due && `마감 ${md(i.due)}`, i.status, i.assignee && `담당 ${registered(i.assignee)}`].filter(Boolean).join(', ')})`
export function slotValues(facts) {
  const r = facts.result, b = r.byStatus
  const values = { 조건: conditionPhrase(facts.conditions, facts.today), 전체: `${r.total}건`,
    진행중: `진행 중 ${b.progress}건`, 대기: `대기 ${b.waiting}건`, 완료: `완료 ${b.done}건`, 미완료: `미완료 ${b.progress + b.waiting}건` }
  r.items.slice(0, SHOWN_ITEMS).forEach((item, i) => { values[`업무${i + 1}`] = itemText(item) })
  return values
}

export const SLOT_SYSTEM = [
  '너는 한국 회사의 업무 비서다. 서버가 조회한 결과로 사용자 질문에 답하는 한국어 존댓말 1~3문장의 "문장 틀"을 쓴다. JSON {"answer":"..."}만 낸다.',
  '숫자·업체·사람 이름·날짜·기간·상태(진행 중·대기·완료) 말은 직접 쓰지 않는다. 반드시 아래 자리표로 쓴다. 서버가 확정 사실로 채운다.',
  '{조건}: 조회 조건(예: ‘가나상사’ 관련 이번 주 마감 진행 중인). 늘 “{조건} 업무”처럼 쓴다. {전체}: 전체 건수(예: 12건).',
  '{진행중} {대기} {완료} {미완료}: 상태별 건수(예: 진행 중 3건). {업무1}~{업무5}: 업무 하나(제목·마감·상태·담당). "업무" 목록 순서대로다.',
  '{조건}과 {전체}는 꼭 쓴다. 0건이면 “{조건} 업무는 찾지 못했어요({전체}).”처럼 쓴다. 목록을 원하면 {업무1}·{업무2}를 들고 “전체 목록은 아래에 있어요.”를 붙인다.',
  '‘가장 이른 마감’은 업무_순서가 마감 이른 순일 때 {업무1}에만, ‘가장 늦은 마감’은 마감 늦은 순일 때 {업무1}에만 쓴다. 가까운·급한·중요한 같은 평가는 쓰지 않는다. 이유 추측·조언도 쓰지 않는다.',
].join('\n')
const SLOT_EXAMPLES = [
  { input: { 질문: '이번 주에 끝내야 하는 거 있어?', 전체: 3, 상태별: { '진행 중': 2, 대기: 1, 완료: 0 }, 업무_순서: '마감 이른 순', 업무: ['{업무1}', '{업무2}', '{업무3}'] },
    answer: '네, {조건} 업무가 {전체} 있어요({진행중}, {대기}). 가장 이른 마감은 {업무1}입니다. 전체 목록은 아래에 있어요.' },
  { input: { 질문: '완료한 거 몇 개야?', 전체: 0, 상태별: { '진행 중': 0, 대기: 0, 완료: 0 }, 업무_순서: '마감 이른 순', 업무: [] },
    answer: '{조건} 업무는 찾지 못했어요({전체}).' },
]
export function slotInput(question, facts) {
  const r = facts.result
  return { 질문: question, 전체: r.total, 상태별: { '진행 중': r.byStatus.progress, 대기: r.byStatus.waiting, 완료: r.byStatus.done },
    업무_순서: r.order === 'due_desc' ? '마감 늦은 순' : '마감 이른 순', 업무: r.items.slice(0, SHOWN_ITEMS).map((_, i) => `{업무${i + 1}}`) }
}
export const slotMessages = (question, facts) => [{ role: 'system', content: SLOT_SYSTEM },
  ...SLOT_EXAMPLES.flatMap(e => [{ role: 'user', content: JSON.stringify(e.input) }, { role: 'assistant', content: JSON.stringify({ answer: e.answer }) }]),
  { role: 'user', content: JSON.stringify(slotInput(question, facts)) }]
const SLOT_FORMAT = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } }

// 자리표 밖에 있으면 안 되는 사실 말
const FACT_WORDS = [
  ['숫자', /\d/u], ['날짜·기간 말', /오늘|내일|어제|모레|(?:이번|지난|다음|저번)\s*(?:주|달)|금주|차주|전주|금월|전월|월요일|화요일|수요일|목요일|금요일|주말|연말|올해|내년/u],
  ['상태 말', /진행|대기|완료|끝난|끝내|끝나지|마친|착수/u], ['제외 말', /제외|빼고|뺀|말고/u], ['기한 초과 말', /기한|지연|밀린/u],
  ['판단·평가 말', /급한|긴급|중요|가까운|임박|우수|부진|게으|성실|무능|열심히|뛰어나|책임|바쁜|여유/u],
  ['한자', /[一-鿿]/u],
]
const SLOT = /\{([^{}]+)\}/gu
// names: { companies, people } 등록 이름(자리표 밖에 쓰면 안 됨)
export function slotProblems(template, facts, { companies = [], people = [] } = {}) {
  const text = String(template ?? '').trim()
  if (!text) return ['빈 답']
  const problems = []
  const values = slotValues(facts)
  const used = [...text.matchAll(SLOT)].map(m => m[1])
  for (const name of used) if (!(name in values)) problems.push(`없는 자리표 {${name}}`)
  if (values.조건 && !used.includes('조건')) problems.push('{조건}을 쓰지 않음')
  if (!used.includes('전체')) problems.push('{전체}를 쓰지 않음')
  const free = text.replace(SLOT, ' ')
  for (const [what, re] of FACT_WORDS) if (re.test(free)) problems.push(`자리표 밖에 ${what}을 씀`)
  for (const name of [...companies, ...people]) if (name && free.includes(name)) problems.push(`자리표 밖에 이름(${name})을 씀`)
  if ((free.match(/[A-Za-z]{3,}/gu) ?? []).length) problems.push('외국어 섞임')
  // 최상급은 순서상 맨 앞 업무({업무1})에만, 순서 방향에 맞는 말로
  for (const m of text.matchAll(/(?:가장|제일)\s*(\S+)[^{.]{0,12}(\{[^{}]+\})?/gu)) {
    const okWord = facts.result.order === 'due_desc' ? /^(?:늦은|나중)/u : /^(?:이른|빠른|먼저)/u
    if (!okWord.test(m[1]) || m[2] !== '{업무1}') problems.push(`최상급(${m[0].trim()})은 업무 순서의 맨 앞 {업무1}에만 쓸 수 있음`)
  }
  if (text.length > 300) problems.push('답이 너무 김')
  return [...new Set(problems)]
}
export const fillSlots = (template, facts) => {
  const values = slotValues(facts)
  return String(template).replace(SLOT, (_, name) => values[name] ?? '').replace(/^\s+|\s+(?=[.,)])/gu, '').replace(/\s{2,}/gu, ' ').trim()
}

// 답 쓰기. 실패·검증 탈락이면 템플릿 답(fallback). 결과에 LLM 원문(틀)과 탈락 이유를 남긴다.
export async function writeSlotAnswer(model, question, facts, fallback, names, recordNotes = []) {
  try {
    const out = await ollamaChat(model, slotMessages(question, facts), SLOT_FORMAT)
    const text = String(out.value?.answer ?? '').trim()
    const problems = out.formatError ? ['형식 오류'] : slotProblems(text, facts, names)
    return problems.length ? { answer: fallback, by: 'template', problems, text, ms: out.ms }
      : { answer: [fillSlots(text, facts), ...recordNotes].filter(Boolean).join('\n'), by: 'llm', text, ms: out.ms }
  } catch (error) { return { answer: fallback, by: 'template', problems: [`답 쓰기 실패: ${error?.message ?? error}`], text: '', ms: 0 } }
}
