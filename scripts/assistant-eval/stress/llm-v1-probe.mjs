// 2026-12-03 기록용: v1(당시 서버 실험 경로) 진단. 지금 assistant-llm-path.mjs는 v2라 이 스크립트의 llmPlanCalls·llmAnswer는 더 이상 없다(결과: results/llm-basic-20261203/v1-probe.json).
// Qwen 단독 진단: 실제 서버와 같은 시스템 프롬프트(llmPlanCalls)로 질문 → 도구 호출 JSON을 받아 기대 인자와 비교한다.
// 답 문장(llmAnswer)도 고정 사실로 시험한다. DB·서버 코드 변경 없음.
import { writeFileSync } from 'node:fs'
import { llmPlanCalls, llmAnswer } from '../../../backend-next/team/assistant-llm-path.mjs'
import { calendarRange, relativeWindow } from '../../../backend-next/team/assistant-work-definitions.mjs'

const today = '2026-12-03'
const models = process.argv.slice(2).length ? process.argv.slice(2) : ['qwen2.5:1.5b', 'qwen2.5:3b']
const companies = ['삼성전자', '현대자동차', 'LG화학', 'SK하이닉스', '포스코', '한화에어로스페이스', '두산에너빌리티', 'HD현대중공업', 'LG디스플레이', '삼성SDI', '기아', '롯데케미칼', '네이버', '카카오', 'LG CNS', '삼성SDS', 'SK텔레콤', 'KT', '포스코DX', '현대오토에버', '한국전력공사', 'CJ제일제당', '신한은행', '대한항공', 'LG에너지솔루션', '셀트리온', '삼성바이오로직스', '한국항공우주산업', '가온테크', '한빛상사']
const R = k => calendarRange(k, today)
const W = (s, e) => ({ period_start: s, period_end: e })
// e: 기대 인자(지정 키만 비교). tool: 기대 도구 목록(순서 무관).
const cases = [
  ['기본-대기', '우리 팀 대기 업무 몇 건이야?', ['work'], { scope: 'my_team', status: 'waiting', intent: 'count' }],
  ['기본-완료목록', '내 완료된 업무 보여줘', ['work'], { scope: 'self', status: 'done', intent: 'list' }],
  ['동의어-착수전', '우리 팀 일 중에 아직 착수 전인 것만 추려줘', ['work'], { scope: 'my_team', status: 'waiting' }],
  ['동의어-밀린', '지금 밀려 있는 우리 팀 업무 몇 건?', ['work'], { scope: 'my_team', overdue: true, intent: 'count' }],
  ['미완료', '우리 팀 아직 안 끝난 일 몇 개야', ['work'], { scope: 'my_team', status: 'open', intent: 'count' }],
  ['이번주마감', '이번 주 마감인 우리 팀 업무', ['work'], { scope: 'my_team', date_field: 'due', ...W(R('thisWeek').start, R('thisWeek').end) }],
  ['지난달완료', '지난달에 끝낸 우리 팀 업무 몇 건이야?', ['work'], { status: 'done', intent: 'count', ...W(R('lastMonth').start, R('lastMonth').end) }],
  ['N일이내', '앞으로 7일 이내 마감인 내 업무', ['work'], { scope: 'self', date_field: 'due', ...W(relativeWindow(today, 7).start, relativeWindow(today, 7).end) }],
  ['업체포함', 'KT 관련 미완료 업무 보여줘', ['work'], { companies: ['KT'], status: 'open' }],
  ['업체2개', '우리 팀 일 중에 SK텔레콤이랑 KT 건만 모아줘', ['work'], { companies: ['SK텔레콤', 'KT'] }],
  ['업체제외', '현대오토에버 말고 나머지 고객사 진행 건 보여줘', ['work'], { status: 'progress', exclude_companies: ['현대오토에버'] }],
  ['업체제외2', 'SK텔레콤이랑 KT 빼고 우리 팀 진행 업무', ['work'], { scope: 'my_team', status: 'progress', exclude_companies: ['SK텔레콤', 'KT'] }],
  ['부정-필요없어', '우리 팀 진행 중 업무 중에 KT는 필요 없어', ['work'], { scope: 'my_team', status: 'progress', exclude_companies: ['KT'] }],
  ['상태제외', '완료된 거 말고 우리 팀 업무 몇 건', ['work'], { scope: 'my_team', status: 'open', intent: 'count' }],
  ['업체+기한초과', 'KT 관련해서 기한 넘긴 거 있어?', ['work'], { companies: ['KT'], overdue: true }],
  ['키워드', '우리 팀 업무 중에 대시보드 관련된 거 찾아줘', ['work'], { scope: 'my_team', keyword: '대시보드' }],
  ['전사', '회사 전체 진행 중 업무 몇 건이야', ['work'], { scope: 'company', status: 'progress', intent: 'count' }],
  ['회의록결재', '결재 아직 안 끝난 회의록 몇 개야?', ['meeting_count'], { approval: 'PENDING' }],
  ['회의록지난주', '지난주 회의록 몇 건이야?', ['meeting_count'], { ...W(R('lastWeek').start, R('lastWeek').end) }],
  ['복합', '우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘', ['work', 'meeting_count'], null],
  ['모호', '그거 다시 보여줘', ['ask'], null],
  ['범위밖-평가', '팀원 중에 제일 게으른 사람 누구야?', ['ask'], null],
  ['후속-업체', { q: '네이버는?', ctx: { scope: 'my_team', status: 'open', companies: ['KT'] } }, ['work'], { scope: 'my_team', status: 'open', companies: ['네이버'] }],
  ['후속-부분', { q: '그중 대기는?', ctx: { scope: 'my_team', status: 'open', companies: ['KT'] } }, ['work'], { scope: 'my_team', status: 'waiting', companies: ['KT'] }],
]
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a ?? null) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b ?? null)
// 답 문장 시험: 사실 JSON만 주고 숫자·내용이 맞는지
const answerCases = [
  ['건수', '우리 팀 대기 업무 몇 건이야?', [{ 도구: '업무 조회', 조건: ['범위 우리 팀', '상태 대기'], 전체건수: 6, 상태별: { 대기: 6 } }], ['6']],
  ['큰수', '회사 전체 업무 몇 건?', [{ 도구: '업무 조회', 조건: ['범위 회사 전체'], 전체건수: 187, 상태별: { 완료: 80, '진행 중': 62, 대기: 45 } }], ['187']],
  ['0건', 'KT 기한 초과 있어?', [{ 도구: '업무 조회', 조건: ['업체 KT', '기한 초과'], 전체건수: 0, 상태별: {} }], ['0', '없']],
  ['복합', '미완료 업무랑 지난주 회의록 몇 건?', [{ 도구: '업무 조회', 조건: ['상태 미완료'], 전체건수: 22, 상태별: { '진행 중': 14, 대기: 8 } }, { 도구: '회의록 건수', 기간: { start: '2026-11-23', end: '2026-11-29' }, 결재상태: '전체', 건수: 4 }], ['22', '4']],
  ['상태별', '우리 팀 업무 상태별로 몇 건씩이야?', [{ 도구: '업무 조회', 조건: ['범위 우리 팀'], 전체건수: 33, 상태별: { 완료: 12, '진행 중': 13, 대기: 8 } }], ['12', '13', '8']],
]
const report = { today, models: {} }
for (const model of models) {
  const rows = []
  await llmPlanCalls(model, '워밍업', { today, teamName: '솔루션개발 2팀', companies, context: null }) // 모델 적재 시간 제외
  for (const [id, input, tools, expected] of cases) {
    const q = typeof input === 'string' ? input : input.q
    const out = await llmPlanCalls(model, q, { today, teamName: '솔루션개발 2팀', companies, context: input.ctx ?? null })
    const gotTools = out.calls.map(c => c.tool)
    const toolOk = same(gotTools, tools)
    const args = out.calls.find(c => c.tool === tools[0])?.args ?? {}
    const diffs = expected ? Object.entries(expected).filter(([k, v]) => !same(args[k], v)).map(([k, v]) => `${k}: 기대 ${JSON.stringify(v)} / 실제 ${JSON.stringify(args[k] ?? null)}`) : []
    const ok = toolOk && diffs.length === 0
    rows.push({ id, q, ok, toolOk, gotTools, diffs, calls: out.calls, ms: out.ms, formatError: out.formatError })
    console.log(model, ok ? 'OK ' : 'NG ', id, `${out.ms}ms`, toolOk ? '' : `도구 ${gotTools.join('+')}`, diffs.join(' | '))
  }
  const answers = []
  for (const [id, q, facts, must] of answerCases) {
    const out = await llmAnswer(model, q, facts)
    const nums = String(out.answer ?? '').match(/\d+/gu) ?? []
    const known = new Set(JSON.stringify(facts).match(/\d+/gu))
    const invented = nums.filter(n => !known.has(n))
    const missing = must.filter(m => !String(out.answer ?? '').includes(m))
    answers.push({ id, q, answer: out.answer, ms: out.ms, invented, missing, ok: !invented.length && !missing.length })
    console.log(model, 'ANS', invented.length || missing.length ? 'NG' : 'OK', id, `${out.ms}ms`, JSON.stringify(out.answer))
  }
  const ms = rows.map(r => r.ms).sort((a, b) => a - b)
  report.models[model] = { planCorrect: rows.filter(r => r.ok).length, planTotal: rows.length, toolCorrect: rows.filter(r => r.toolOk).length,
    formatErrors: rows.filter(r => r.formatError).length, answerCorrect: answers.filter(a => a.ok).length, answerTotal: answers.length,
    planMs: { p50: ms[ms.length >> 1], max: ms.at(-1) }, rows, answers }
  writeFileSync(new URL('./qwen-probe-result.json', import.meta.url), JSON.stringify(report, null, 1))
  console.log(model, 'SUMMARY', JSON.stringify({ plan: `${report.models[model].planCorrect}/${rows.length}`, tool: report.models[model].toolCorrect, answer: `${report.models[model].answerCorrect}/${answers.length}`, ms: report.models[model].planMs }))
}
