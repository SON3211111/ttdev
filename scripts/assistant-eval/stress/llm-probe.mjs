// LLM 의도 분석 능력 측정(모델 교체·기능 수정 없음). 신규 평가셋의 실패 질문 20개만 사용합니다(비공개 검증셋 미사용).
// A) 현재 해석 경로: AI 서비스 /generate {interpretation:true} — 백엔드 interpretQuestion과 같은 요청.
// B) 구조화 의도 추출: 같은 모델에 JSON 스키마 지시를 주고 슬롯 정확도를 채점.
// 도커 네트워크 안에서 실행: docker run --rm --network dev_default -v <stress>:/p -e AI_URL=... -e OLLAMA_URL=... node:24-bookworm-slim node /p/llm-probe.mjs
import { writeFileSync } from 'node:fs'

const today = '2026-11-26'
const model = process.env.PROBE_MODEL ?? 'qwen2.5:1.5b'
const probes = [
  ['n002', '오늘 전사적으로 처리해야될 일 몇개나 있음?', { intent: 'work_count', period: 'today', status: 'open', team: null }],
  ['n006', '지금 밀려있는 업무 총 몇건?', { intent: 'work_count', status: 'overdue' }],
  ['n008', '다음주에 끝나야 하는 업무들 쭉 보여줘', { intent: 'work_list', period: 'nextWeek', dateField: 'due' }],
  ['n020', 'KT 거 기한 넘긴 거 있어?', { intent: 'work_list', company: 'KT', status: 'overdue' }],
  ['n018', '카카오 관련 미완료 업무만 추려줘', { intent: 'work_list', company: '카카오', status: 'open' }],
  ['n023', '솔루션개발1팀 요즘 뭐하고 있어', { intent: 'work_list', team: '솔루션개발 1팀' }],
  ['n028', '서울지사 영업팀 미완료 업무', { intent: 'work_list', team: '기술영업팀(서울지사)', status: 'open' }],
  ['n029', '팀별로 지연 업무 몇 건인지 순서대로', { intent: 'work_stats', groupBy: 'team', status: 'overdue' }],
  ['n040', '인원이 제일 많은 팀은?', { intent: 'headcount', groupBy: 'team' }],
  ['n039', '대표 빼고 전체 인원 몇명이야', { intent: 'headcount', team: null }],
  ['n052', '회의록 아직 초안인 거 몇 개야', { intent: 'meeting_count', approval: 'draft' }],
  ['n060', '모레 마감 업무 뭐 있지', { intent: 'work_list', period: '2026-11-28', dateField: 'due' }],
  ['n065', '완료된 거 말고 진행중인 것만 회사 전체', { intent: 'work_list', status: 'progress', team: null }],
  ['n019', '셀트리온 일 맡고 있는 사람 누구야', { intent: 'work_assignees', company: '셀트리온' }],
  ['n036', '연구소 인원', { intent: 'headcount', team: '기업부설연구소' }],
  ['n069', 'TSK-10 변경 이력 알려줘', { intent: 'history', workId: 10 }],
  ['n073', '기술영업1팀 인원이랑 이번주 업무 같이 알려줘', { intent: 'multi', team: '기술영업 1팀' }],
  ['n071', '오늘 마감이랑 밀린 업무 같이 정리해줘', { intent: 'multi' }],
  ['n001', '출근했어 오늘 회사 돌아가는 거 좀 요약해줘', { intent: 'briefing' }],
  ['n110', '아니 2팀 말한 거야 (직전 질문: 기술영업 1팀 이번주 업무)', { intent: 'work_list', team: '기술영업 2팀', period: 'thisWeek' }],
]
const teams = ['기술영업 1팀', '기술영업 2팀', '기술영업팀(서울지사)', '솔루션개발 1팀', '솔루션개발 2팀', '경영지원팀', '기업부설연구소']
const companies = ['삼성전자', '현대자동차', 'LG화학', 'SK하이닉스', '포스코', '한화에어로스페이스', '두산에너빌리티', 'HD현대중공업', 'LG디스플레이', '삼성SDI', '기아', '롯데케미칼', '네이버', '카카오', 'LG CNS', '삼성SDS', 'SK텔레콤', 'KT', '포스코DX', '현대오토에버', '한국전력공사', 'CJ제일제당', '신한은행', '대한항공', 'LG에너지솔루션', '셀트리온', '삼성바이오로직스', '한국항공우주산업']
const system = [
  '사내 업무 시스템 질문을 조회 조건 JSON 한 개로 바꾸세요. 답하지 말고 JSON만 출력하세요.',
  `오늘은 ${today}(목)입니다.`,
  '키: intent, team, company, assignee, status, period, dateField, groupBy, approval, workId. 모르면 null.',
  'intent: work_list(업무 목록) | work_count(업무 건수) | work_stats(팀·담당자별 집계) | work_assignees(담당자) | headcount(인원) | org_members(명단) | meeting(회의 내용) | meeting_count | approval(결재 대기) | weekly_report | history(변경 경위) | briefing(종합 브리핑) | multi(여러 요청) | chat | unknown',
  `team은 다음 중 하나로 정규화: ${teams.join(', ')}. 회사 전체면 null.`,
  `company는 다음 중 하나로 정규화: ${companies.join(', ')}.`,
  'status: open(미완료) | done(완료) | progress(진행 중) | waiting(대기·시작 전) | overdue(지연·기한 초과) | all',
  'period: today | tomorrow | yesterday | thisWeek | lastWeek | nextWeek | thisMonth | lastMonth | YYYY-MM-DD',
  'dateField: due(마감) | start(시작) | overlap(기간 겹침). groupBy: team | assignee. approval: pending | draft | approved.',
].join('\n')

async function post(url, body, timeout = 60000) {
  const began = performance.now()
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) })
  return { ms: Math.round(performance.now() - began), status: response.status, data: response.ok ? await response.json() : await response.text() }
}
const parse = text => { try { return JSON.parse(text) } catch { return null } }
const results = []
for (const [id, question, expected] of probes) {
  // A) 현재 해석 경로
  const current = await post(process.env.AI_URL + '/generate', { interpretation: true, prompt: JSON.stringify({ question, today }) }).catch(error => ({ ms: null, error: String(error) }))
  const currentOut = parse(current.data?.response ?? '')
  // B) 구조화 의도 추출
  const structured = await post(process.env.OLLAMA_URL + '/api/generate', { model, system, prompt: question, stream: false, format: 'json', options: { temperature: 0, num_predict: 160 } })
    .catch(error => ({ ms: null, error: String(error) }))
  const out = parse(structured.data?.response ?? '') ?? {}
  const norm = value => value == null || value === '' || value === 'null' ? null : String(value).replace(/\s/gu, '').toLowerCase()
  const slots = Object.entries(expected).map(([key, value]) => ({ key, expected: value, got: out[key] ?? null, ok: norm(out[key]) === norm(value) }))
  results.push({ id, question, current: { ms: current.ms, output: currentOut ?? current.data?.response ?? current.error },
    structured: { ms: structured.ms, output: out, slots, allSlotsOk: slots.every(slot => slot.ok), intentOk: slots.find(slot => slot.key === 'intent')?.ok } })
}
const pct = (n, d) => `${n}/${d} (${(100 * n / d).toFixed(0)}%)`
const allSlots = results.flatMap(result => result.structured.slots)
const msOf = key => results.map(result => result[key].ms).filter(Number.isFinite).sort((a, b) => a - b)
const summary = {
  model, probes: results.length,
  current: { rewriteOrClarify: pct(results.filter(r => ['rewrite', 'clarify'].includes(r.current.output?.action)).length, results.length),
    unknownOrInvalid: pct(results.filter(r => !['rewrite', 'clarify'].includes(r.current.output?.action)).length, results.length), p50ms: msOf('current')[10] },
  structured: { intentAccuracy: pct(results.filter(r => r.structured.intentOk).length, results.length), slotAccuracy: pct(allSlots.filter(s => s.ok).length, allSlots.length),
    allSlotsCorrect: pct(results.filter(r => r.structured.allSlotsOk).length, results.length), p50ms: msOf('structured')[10], maxMs: msOf('structured').at(-1) },
}
writeFileSync('/p/results/llm-probe.json', JSON.stringify({ summary, results }, null, 1))
console.log(JSON.stringify(summary))
for (const r of results) console.log(`${r.id} intent=${r.structured.output.intent ?? '-'} ${r.structured.allSlotsOk ? 'OK' : 'x ' + r.structured.slots.filter(s => !s.ok).map(s => `${s.key}:${JSON.stringify(s.got)}≠${JSON.stringify(s.expected)}`).join(' ')} | 현재해석=${JSON.stringify(r.current.output).slice(0, 80)}`)
