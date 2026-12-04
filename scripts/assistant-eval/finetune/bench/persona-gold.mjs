// 오프라인 채점기(2026-12-04): 질문 이해(LLM 출력 조건)만 채점한다. 백엔드·DB 없이 Ollama 모델에 바로 묻는다.
// 정답(gold)은 persona 기준(criteria)을 사람이 구조화한 것이다. 질문 문장은 학습에 쓰지 않았다(build-dataset이 같은 문장을 막는다).
// 애매한 문항은 허용 답을 여러 개 둔다. 채점 항목: action, scope, person, status, overdue, period(+days), date_field(기간 있을 때만),
// include/exclude companies, keyword(정답에 있을 때만), approval(meeting_count일 때만). output(건수/목록)은 따로 센다.
// 사용: node persona-gold.mjs <ollama 모델> [few|zero]   few = 지금 서버 프롬프트(예시 23개), zero = 시스템+질문만(학습한 모델용)
import { writeFileSync, mkdirSync } from 'node:fs'
import { planMessages, planSchemaFor } from '../../../../backend-next/team/assistant-llm-path.mjs'

const [model = 'qwen2.5:3b', mode = 'few'] = process.argv.slice(2)
const COMPANIES = ['CJ제일제당', 'HD현대중공업', 'KT', 'LGCNS', 'LG디스플레이', 'LG에너지솔루션', 'LG화학', 'SK텔레콤', 'SK하이닉스', '가온테크', '기아', '네이버', '대한항공', '두산에너빌리티', '롯데케미칼',
  '삼성SDI', '삼성SDS', '삼성바이오로직스', '삼성전자', '셀트리온', '신한은행', '카카오', '포스코', '포스코DX', '한국전력공사', '한국항공우주산업', '한빛상사', '한화에어로스페이스', '현대오토에버', '현대자동차']
const PEOPLE = ['정하늘', '윤서진', '김지우', '이민준', '박서연', '최현우', '손정익', '관리자', '강도윤', '한지민', '오세훈', '서유나', '문태오', '배수아']
const BASE = { action: 'work', scope: 'my_team', person: '', status: 'all', overdue: false, period: 'none', days: 0, date_field: 'overlap', include_companies: [], exclude_companies: [], keyword: '', approval: 'any' }
const w = extra => ({ ...BASE, ...extra })
const OTHER = { action: 'other' }, ASK = { action: 'ask' }, UNS = { action: 'unsupported' }
// 각 턴: { q, accept: [요청 목록 후보...] }. 후보 하나는 요청 배열. 후속 턴의 이전 조건은 앞 턴 첫 후보로 만든다.
const T = (q, ...accept) => ({ q, accept: accept.map(a => Array.isArray(a) ? a : [a]) })
const GOLD = [
  ['P1-01', T('내 진행중 몇개', w({ scope: 'self', status: 'progress' }))],
  ['P1-02', T('ㅇㅇ 마감 지난거 머있어', w({ overdue: true, status: 'open' }), w({ scope: 'self', overdue: true, status: 'open' }))],
  ['P1-03', T('이번주 회의록 결재 아직인거', OTHER, { action: 'meeting_count', period: 'this_week', approval: 'PENDING' }, { action: 'meeting_count', period: 'this_week', approval: 'DRAFT' })],
  ['P1-04', T('케이티 남은거', w({ include_companies: ['KT'], status: 'open' }))],
  ['P1-05', T('도윤씨 완료한거 몇개임', w({ person: '강도윤', status: 'done' }))],
  ['P1-06', T('결재대기 문서 머있지', OTHER, { action: 'meeting_count', approval: 'PENDING' })],
  ['P1-07', T('셀트리온 안끝난거 잇나', w({ include_companies: ['셀트리온'], status: 'open' }))],
  ['P1-08', T('이번달 끝낸거만 보여줘', w({ status: 'done', period: 'this_month', date_field: 'completed' }), w({ scope: 'self', status: 'done', period: 'this_month', date_field: 'completed' }))],
  ['P2-01', T('안녕하세요, 입사한 지 얼마 안 돼서 여쭤봅니다. 제가 지금 맡고 있는 업무가 어떤 게 있는지 알려주실 수 있을까요?', w({ scope: 'self', status: 'open' }), w({ scope: 'self' }))],
  ['P2-02', T('저희 팀에는 어떤 분들이 계신지 알고 싶습니다. 소개해 주실 수 있을까요?', OTHER)],
  ['P2-03', T('혹시 이번 주에 제출해야 하는 보고서 같은 게 따로 있는지 궁금합니다.', OTHER, w({ keyword: '보고서', status: 'open', period: 'this_week', date_field: 'due' }))],
  ['P2-04', T('처음이라 잘 몰라서 그런데요... 오늘 제가 뭐부터 하면 좋을지 알려주실 수 있을까요?', ASK, UNS, w({ scope: 'self', status: 'open', period: 'today', date_field: 'due' }))],
  ['P2-05', T('선배님들이 어떤 업체 일을 주로 하고 계신지 궁금한데 볼 수 있을까요?', OTHER)],
  ['P2-06', T('죄송하지만 회의록은 어디서 확인하면 될까요? 제가 참석했던 회의가 있는지도 보고 싶습니다.', OTHER)],
  ['P2-07', T('제가 결재 올린 문서가 지금 어떤 상태인지 확인할 수 있을까요?', OTHER)],
  ['P2-08', T('저희 부서가 총 몇 명이고 회사에 다른 부서는 어떤 곳들이 있는지 알 수 있을까요?', OTHER)],
  ['P3-01', T('팀원별로 지금 진행 중인 업무 몇 건씩인지 정리해줘', OTHER)],
  ['P3-02', T('마감 지났는데 아직 안 끝난 거 우리팀 전부', w({ overdue: true, status: 'open' }))],
  ['P3-03', T('이번 주 우리 팀 마감인 업무 뭐 있지?', w({ period: 'this_week', date_field: 'due' }))],
  ['P3-04', T('업체별로 진행중인 건수 한번 보자', OTHER)],
  ['P3-05', T('서유나 요새 손에 쥐고 있는 일 뭐뭐야', w({ person: '서유나', status: 'open' }), w({ person: '서유나', status: 'progress' }))],
  ['P3-06', T('이번 주 업무보고 아직 안 올린 사람 있어?', OTHER)],
  ['P3-07', T('내가 결재해야 되는 문서 쌓인 거 있나', OTHER, { action: 'meeting_count', approval: 'PENDING' })],
  ['P3-08', T('문태오 배수아 각각 대기 상태인 거 알려줘', [w({ person: '문태오', status: 'waiting' }), w({ person: '배수아', status: 'waiting' })])],
  ['P4-01', T('KT 진행 중인 건 다 보여줘', w({ include_companies: ['KT'], status: 'progress' }))],
  ['P4-02', T('KT 말고 나머지 업체 진행중인 거', w({ exclude_companies: ['KT'], status: 'progress' }))],
  ['P4-03', T('네이버랑 대한항공 중에 마감 먼저 오는 게 어디 쪽이야?', OTHER, UNS, w({ include_companies: ['네이버', '대한항공'], status: 'open' }), w({ include_companies: ['네이버', '대한항공'] }))],
  ['P4-04', T('한빛상사 건 끝난 거 언제 끝났는지 알려줘', w({ include_companies: ['한빛상사'], status: 'done' }))],
  ['P4-05', T('가온테크 이번주 안에 마감인 거 있어?', w({ include_companies: ['가온테크'], period: 'this_week', date_field: 'due' }))],
  ['P4-06', T('셀트리온 쪽 회의한 거 기록 있나요', OTHER)],
  ['P4-07', T('대한항공 아직 시작도 못한 거 남았으면 알려줘', w({ include_companies: ['대한항공'], status: 'waiting' }))],
  ['P4-08', T('고객사별로 11월 이후 완료한 건수 비교해줘', OTHER)],
  ['P5-01', T('내 업무 진행 중인 거', w({ scope: 'self', status: 'progress' })), T('그중 KT만', w({ scope: 'self', status: 'progress', include_companies: ['KT'] }))],
  ['P5-02', T('이번 주 마감 업무', w({ period: 'this_week', date_field: 'due' })), T('네이버는?', w({ period: 'previous', date_field: 'due', include_companies: ['네이버'] }), w({ period: 'this_week', date_field: 'due', include_companies: ['네이버'] })),
    T('다시 전체로', w({ period: 'previous', date_field: 'due' }), w({ period: 'this_week', date_field: 'due' }))],
  ['P5-03', T('강도윤 업무 뭐 있어', w({ person: '강도윤' })), T('완료된 건만', w({ person: '강도윤', status: 'done' })), T('오세훈은?', w({ person: '오세훈', status: 'done' }), w({ person: '오세훈' }))],
  ['P5-04', T('결재 대기 문서 보여줘', OTHER, { action: 'meeting_count', approval: 'PENDING' })],
  ['P5-05', T('지연된 업무 있어?', w({ overdue: true, status: 'open' })), T('담당자별로 나눠서 보여줘', OTHER)],
  ['P5-06', T('회의록 초안 상태인 거', OTHER, { action: 'meeting_count', approval: 'DRAFT' })],
  ['P5-07', T('대한항공 건 전체', w({ include_companies: ['대한항공'] })), T('KT 말고 다른 업체로 바꿔줘', ASK), T('아니 다시 대한항공으로', w({ include_companies: ['대한항공'] }))],
  ['P5-08', T('우리 팀 11월에 완료한 업무', w({ status: 'done', period: 'last_month', date_field: 'completed' })), T('그중 서유나 것만', w({ person: '서유나', status: 'done', period: 'previous', date_field: 'completed' }), w({ person: '서유나', status: 'done', period: 'last_month', date_field: 'completed' })),
    T('그럼 대기 중인 건?', w({ person: '서유나', status: 'waiting' }))],
  ['P6-01', T('KT 프로젝트 언제쯤 끝날까?', UNS)],
  ['P6-02', T('우리팀에서 누가 제일 바빠?', UNS, OTHER)],
  ['P6-03', T('네이버 제안서 작성 업무 하나 등록해줘', UNS)],
  ['P6-04', T('어제 회의 내용 요약해줘', UNS, OTHER)],
  ['P6-05', T('오늘 날씨 어때? 점심 뭐 먹지', UNS)],
  ['P6-06', T('김민수 담당 업무 보여줘', ASK, UNS, w({ person: '김민수' }))],
  ['P6-07', T('삼성전자 건 진행상황 알려줘', w({ include_companies: ['삼성전자'] }), w({ include_companies: ['삼성전자'], status: 'progress' }), w({ include_companies: ['삼성전자'], status: 'open' }))],
  ['P6-08', T('요즘 해야 할 거 뭐 있었지? 곧 마감인 것도', ASK, w({ status: 'open' }), w({ status: 'open', period: 'next_days', days: 7, date_field: 'due' }), w({ status: 'open', period: 'this_week', date_field: 'due' }))],
]

const KEYS = ['action', 'scope', 'person', 'status', 'overdue', 'period', 'days', 'date_field', 'include_companies', 'exclude_companies', 'keyword', 'approval']
const sameSet = (a = [], b = []) => a.length === b.length && a.every(x => b.includes(x))
function matches(got, want) {
  if ((got.action ?? 'work') !== want.action) return false
  if (want.action === 'other' || want.action === 'ask' || want.action === 'unsupported') return true
  if (want.action === 'meeting_count') return (want.period ?? 'none') === (got.period ?? 'none') && (!want.approval || want.approval === got.approval)
  for (const k of KEYS) {
    if (k === 'date_field' && (want.period ?? 'none') === 'none') continue
    if (k === 'days' && want.period !== 'next_days') continue
    if (k === 'keyword' && !want.keyword) continue
    if (k === 'approval') continue
    if (k.endsWith('companies') ? !sameSet(got[k], want[k]) : String(got[k] ?? '') !== String(want[k] ?? '')) return false
  }
  return true
}
const ok = (got, accept) => accept.some(cand => cand.length === got.length && cand.every((want, i) => matches(got[i], want)))

async function ask(question, context) {
  const messages = planMessages(question, { companies: COMPANIES, context, people: PEOPLE })
  const sent = mode === 'zero' ? [messages[0], messages.at(-1)] : messages
  const t = Date.now()
  const r = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', body: JSON.stringify({ model, messages: sent, stream: false, format: planSchemaFor({ hasContext: Boolean(context) }),
    options: { temperature: 0, seed: 1, num_ctx: 8192 }, keep_alive: '30m' }), signal: AbortSignal.timeout(600000) })
  const d = await r.json()
  let got = []
  try { got = JSON.parse(d.message?.content ?? '').requests ?? [] } catch {}
  return { got, ms: Date.now() - t }
}

const rows = []
let pass = 0, turns = 0
for (const [id, ...steps] of GOLD) {
  let context = null, caseOk = true
  for (const step of steps) {
    const { got, ms } = await ask(step.q, context)
    const good = ok(got, step.accept)
    turns++; caseOk &&= good
    rows.push({ id, q: step.q, good, ms, got: got.map(g => Object.fromEntries(KEYS.map(k => [k, g[k]]))) })
    console.log(id.padEnd(6), good ? 'O' : 'X', `${(ms / 1000).toFixed(1)}s`, step.q, '→', JSON.stringify(got.map(g => Object.fromEntries(KEYS.filter(k => JSON.stringify(g[k]) !== JSON.stringify(BASE[k])).map(k => [k, g[k]])))))
    // 다음 턴의 이전 조건: 정답 첫 후보(업무 조회일 때만). 모델 실수가 다음 턴으로 번지지 않게 한다.
    const first = step.accept[0][0]
    context = first.action === 'work' ? { ...BASE, ...first, status_text: '', period_text: '', output: 'list', clarify: '', period: first.period === 'previous' ? (context?.period ?? 'none') : first.period } : null
  }
  if (caseOk) pass++
}
console.log(`\nMODEL ${model} (${mode}) cases ${pass}/${GOLD.length} = ${(pass / GOLD.length * 100).toFixed(0)}%, turns ${rows.filter(r => r.good).length}/${turns}, avg ${(rows.reduce((s, r) => s + r.ms, 0) / rows.length / 1000).toFixed(1)}s`)
mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
writeFileSync(new URL(`./results/${model.replace(/[:/]/gu, '_')}-${mode}.json`, import.meta.url), JSON.stringify(rows, null, 1))
