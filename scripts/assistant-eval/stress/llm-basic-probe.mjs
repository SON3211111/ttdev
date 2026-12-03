// 2026-12-03 기록용: v2 설계를 서버에 넣기 전 Ollama 단독 진단(프롬프트 사본). 서버 프롬프트는 이후 바뀌었다. 결과: results/llm-basic-20261203/v2-probe.json
// 설계 수정판 진단(v2): 기본 조회만. ① 기간은 토큰(서버가 날짜 계산) ② 모든 항목 필수(빼먹기 방지) ③ 평평한 단일 스키마
// ④ 질문에 나온 등록 업체만 알려줌(문자열 일치) ⑤ 대화형 예시(few-shot). 테스트 문장과 다른 문장으로 예시를 만든다.
import { writeFileSync } from 'node:fs'

const OLLAMA = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'
const models = process.argv.slice(2).length ? process.argv.slice(2) : ['qwen2.5:1.5b']
const companies = ['삼성전자', '현대자동차', 'LG화학', 'SK하이닉스', '포스코', '한화에어로스페이스', '두산에너빌리티', 'HD현대중공업', 'LG디스플레이', '삼성SDI', '기아', '롯데케미칼', '네이버', '카카오', 'LG CNS', '삼성SDS', 'SK텔레콤', 'KT', '포스코DX', '현대오토에버', '한국전력공사', 'CJ제일제당', '신한은행', '대한항공', 'LG에너지솔루션', '셀트리온', '삼성바이오로직스', '한국항공우주산업', '가온테크', '한빛상사']
// 질문에 나온 등록 업체(긴 이름 우선, 겹치면 긴 것만: 포스코DX ⊃ 포스코)
function mentioned(q) {
  const found = []
  for (const name of [...companies].sort((a, b) => b.length - a.length)) {
    const i = q.toUpperCase().indexOf(name.toUpperCase())
    if (i >= 0 && !found.some(f => f.i <= i && i < f.i + f.name.length)) found.push({ name, i })
  }
  return found.sort((a, b) => a.i - b.i).map(f => f.name)
}
const item = {
  type: 'object', additionalProperties: false,
  required: ['action', 'scope', 'status', 'overdue', 'period', 'days', 'date_field', 'output', 'include_companies', 'exclude_companies', 'keyword', 'approval', 'clarify'],
  properties: {
    action: { type: 'string', enum: ['work', 'meeting_count', 'ask'] },
    scope: { type: 'string', enum: ['my_team', 'self', 'company'] },
    status: { type: 'string', enum: ['all', 'open', 'done', 'progress', 'waiting'] },
    overdue: { type: 'boolean' },
    period: { type: 'string', enum: ['none', 'today', 'tomorrow', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_days'] },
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
const schema = { type: 'object', additionalProperties: false, required: ['requests'], properties: { requests: { type: 'array', minItems: 1, maxItems: 2, items: item } } }
const system = [
  '너는 사내 업무 조회 요청을 JSON으로 바꾸는 변환기다. 답하지 말고 JSON만 낸다. 모든 항목을 반드시 채운다.',
  'action: work(업무 조회) | meeting_count(회의록·결재 건수) | ask(무엇을 원하는지 정할 수 없거나 업무 조회로 답할 수 없는 질문. clarify에 확인 질문)',
  'scope: my_team(우리 팀) | self(내·나의) | company(회사 전체·전사). 말이 없으면 my_team.',
  'status: done(완료·끝낸) | progress(진행 중) | waiting(대기·착수 전·시작 안 한) | open(미완료·안 끝난·남은 = 진행+대기) | all(말 없음). "완료 말고/빼고"는 open.',
  'overdue: 기한 지난·넘긴·밀린·지연된이면 true(이때 status는 open).',
  'period: 말한 기간 그대로 토큰으로. "N일 이내/앞으로 N일"은 next_days + days=N. 기간이 없으면 none, days는 0.',
  'date_field: 마감·끝나야 하는 기간이면 due, 완료·끝낸 기간이면 completed, 그 외 overlap.',
  'output: 몇 건·몇 개·있어?면 count, 보여줘·목록·찾아줘·뭐 있어면 list.',
  'include_companies / exclude_companies: "질문에 나온 업체"에 있는 이름만 쓴다. 빼고·말고·제외·필요 없어면 exclude.',
  'keyword: 업체·상태·기간이 아닌 주제어(질문에 쓰인 한국어 그대로). 없으면 "".',
  'approval: 회의록 결재 대기=PENDING, 초안=DRAFT, 승인=APPROVED, 말 없음=any. 업무 조회면 any.',
  '서로 다른 요청 두 개(예: 업무 건수와 회의록 건수)면 requests에 두 개. "이전 조건"이 있으면 바뀐 부분만 바꾸고 나머지는 이어받는다.',
].join('\n')
const base = { action: 'work', scope: 'my_team', status: 'all', overdue: false, period: 'none', days: 0, date_field: 'overlap', output: 'list', include_companies: [], exclude_companies: [], keyword: '', approval: 'any', clarify: '' }
const ex = (q, reqs, ctx) => [[q, ctx], { requests: reqs.map(r => ({ ...base, ...r })) }]
const examples = [
  ex('우리 팀 진행 중인 일 몇 개야?', [{ status: 'progress', output: 'count' }]),
  ex('내가 맡은 일 중 아직 시작 안 한 거 보여줘', [{ scope: 'self', status: 'waiting' }]),
  ex('다음 주까지 끝내야 하는 우리 팀 업무', [{ period: 'next_week', date_field: 'due' }]),
  ex('이번 달에 완료한 업무 몇 건?', [{ status: 'done', period: 'this_month', date_field: 'completed', output: 'count' }]),
  ex('앞으로 3일 안에 마감되는 거 있어?', [{ period: 'next_days', days: 3, date_field: 'due', output: 'count' }]),
  ex('기한 지난 내 업무 목록', [{ scope: 'self', status: 'open', overdue: true }]),
  ex('삼성전자 건 중에 남은 거 보여줘', [{ status: 'open', include_companies: ['삼성전자'] }], null),
  ex('LG화학이랑 기아는 빼고 완료된 업무', [{ status: 'done', exclude_companies: ['LG화학', '기아'] }]),
  ex('전사 대기 업무 몇 건이야', [{ scope: 'company', status: 'waiting', output: 'count' }]),
  ex('우리 팀 업무 중 보고서 관련된 거', [{ keyword: '보고서' }]),
  ex('초안 상태 회의록 몇 개?', [{ action: 'meeting_count', approval: 'DRAFT', output: 'count' }]),
  ex('이번 주 회의록 건수랑 우리 팀 대기 업무 건수', [{ action: 'meeting_count', period: 'this_week', output: 'count' }, { status: 'waiting', output: 'count' }]),
  ex('카카오는?', [{ status: 'progress', include_companies: ['카카오'] }], { status: 'progress', include_companies: ['삼성전자'] }),
  ex('거기서 완료된 것만', [{ status: 'done', include_companies: ['삼성전자'] }], { status: 'open', include_companies: ['삼성전자'] }),
  ex('저번 거 다시', [{ action: 'ask', clarify: '어떤 조회를 다시 보여 드릴까요?' }]),
  ex('우리 팀에서 제일 일 못하는 사람은?', [{ action: 'ask', clarify: '개인 평가는 답할 수 없습니다. 담당자별 업무 건수를 볼까요?' }]),
]
const userText = (q, ctx) => `${ctx ? `이전 조건: ${JSON.stringify(ctx)}\n` : ''}질문에 나온 업체: ${mentioned(q).join(', ') || '없음'}\n질문: ${q}`
async function plan(model, q, ctx) {
  const messages = [{ role: 'system', content: system }]
  for (const [[eq, ectx], out] of examples) messages.push({ role: 'user', content: userText(eq, ectx) }, { role: 'assistant', content: JSON.stringify(out) })
  messages.push({ role: 'user', content: userText(q, ctx) })
  const t = performance.now()
  const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false, format: schema, options: { temperature: 0, seed: 1, num_ctx: 8192 }, keep_alive: '10m' }) })
  const data = await r.json()
  let value = null
  try { value = JSON.parse(data.message?.content ?? '') } catch {}
  return { value, ms: Math.round(performance.now() - t), promptTokens: data.prompt_eval_count, promptMs: Math.round((data.prompt_eval_duration ?? 0) / 1e6) }
}
// 테스트: 24개(v1과 같은 문장) + 일반화 확인용 새 문장 8개
const cases = [
  ['기본-대기', '우리 팀 대기 업무 몇 건이야?', [{ action: 'work', scope: 'my_team', status: 'waiting', output: 'count' }]],
  ['기본-완료목록', '내 완료된 업무 보여줘', [{ action: 'work', scope: 'self', status: 'done', output: 'list' }]],
  ['동의어-착수전', '우리 팀 일 중에 아직 착수 전인 것만 추려줘', [{ action: 'work', scope: 'my_team', status: 'waiting', output: 'list' }]],
  ['동의어-밀린', '지금 밀려 있는 우리 팀 업무 몇 건?', [{ action: 'work', scope: 'my_team', overdue: true, output: 'count' }]],
  ['미완료', '우리 팀 아직 안 끝난 일 몇 개야', [{ action: 'work', scope: 'my_team', status: 'open', output: 'count' }]],
  ['이번주마감', '이번 주 마감인 우리 팀 업무', [{ action: 'work', scope: 'my_team', period: 'this_week', date_field: 'due' }]],
  ['지난달완료', '지난달에 끝낸 우리 팀 업무 몇 건이야?', [{ action: 'work', status: 'done', period: 'last_month', output: 'count' }]],
  ['N일이내', '앞으로 7일 이내 마감인 내 업무', [{ action: 'work', scope: 'self', period: 'next_days', days: 7, date_field: 'due' }]],
  ['업체포함', 'KT 관련 미완료 업무 보여줘', [{ action: 'work', include_companies: ['KT'], status: 'open', output: 'list' }]],
  ['업체2개', '우리 팀 일 중에 SK텔레콤이랑 KT 건만 모아줘', [{ action: 'work', include_companies: ['SK텔레콤', 'KT'], exclude_companies: [] }]],
  ['업체제외', '현대오토에버 말고 나머지 고객사 진행 건 보여줘', [{ action: 'work', status: 'progress', exclude_companies: ['현대오토에버'], include_companies: [] }]],
  ['업체제외2', 'SK텔레콤이랑 KT 빼고 우리 팀 진행 업무', [{ action: 'work', scope: 'my_team', status: 'progress', exclude_companies: ['SK텔레콤', 'KT'] }]],
  ['부정-필요없어', '우리 팀 진행 중 업무 중에 KT는 필요 없어', [{ action: 'work', scope: 'my_team', status: 'progress', exclude_companies: ['KT'] }]],
  ['상태제외', '완료된 거 말고 우리 팀 업무 몇 건', [{ action: 'work', scope: 'my_team', status: 'open', output: 'count' }]],
  ['업체+기한초과', 'KT 관련해서 기한 넘긴 거 있어?', [{ action: 'work', include_companies: ['KT'], overdue: true }]],
  ['키워드', '우리 팀 업무 중에 대시보드 관련된 거 찾아줘', [{ action: 'work', scope: 'my_team', keyword: '대시보드' }]],
  ['전사', '회사 전체 진행 중 업무 몇 건이야', [{ action: 'work', scope: 'company', status: 'progress', output: 'count' }]],
  ['회의록결재', '결재 아직 안 끝난 회의록 몇 개야?', [{ action: 'meeting_count', approval: 'PENDING' }]],
  ['회의록지난주', '지난주 회의록 몇 건이야?', [{ action: 'meeting_count', period: 'last_week' }]],
  ['복합', '우리 팀 미완료 업무 건수랑 지난주 회의록 건수 알려줘', [{ action: 'work', status: 'open', output: 'count' }, { action: 'meeting_count', period: 'last_week' }]],
  ['모호', '그거 다시 보여줘', [{ action: 'ask' }]],
  ['범위밖-평가', '팀원 중에 제일 게으른 사람 누구야?', [{ action: 'ask' }]],
  ['후속-업체', '네이버는?', [{ action: 'work', scope: 'my_team', status: 'open', include_companies: ['네이버'] }], { scope: 'my_team', status: 'open', include_companies: ['KT'] }],
  ['후속-부분', '그중 대기는?', [{ action: 'work', scope: 'my_team', status: 'waiting', include_companies: ['KT'] }], { scope: 'my_team', status: 'open', include_companies: ['KT'] }],
  // 새 문장(예시·위 문장과 다른 표현)
  ['신-오늘마감', '오늘까지 해야 하는 내 일 뭐 있어?', [{ action: 'work', scope: 'self', period: 'today', date_field: 'due', output: 'list' }]],
  ['신-지연전사', '회사 전체에서 지연된 업무 몇 건이나 돼?', [{ action: 'work', scope: 'company', overdue: true, output: 'count' }]],
  ['신-포스코DX', '포스코DX 업무 중 진행 중인 거 몇 개', [{ action: 'work', include_companies: ['포스코DX'], status: 'progress', output: 'count' }]],
  ['신-지난주완료', '지난주에 우리가 마무리한 업무 보여줘', [{ action: 'work', status: 'done', period: 'last_week', output: 'list' }]],
  ['신-14일', '2주 안에 마감 돌아오는 팀 업무 있나', [{ action: 'work', period: 'next_days', days: 14, date_field: 'due' }]],
  ['신-승인회의록', '승인 완료된 회의록 개수', [{ action: 'meeting_count', approval: 'APPROVED' }]],
  ['신-제외대기', '네이버 제외하고 대기 중인 우리 팀 업무', [{ action: 'work', status: 'waiting', exclude_companies: ['네이버'] }]],
  ['신-키워드', '내 업무 중에 계약서 들어간 거 찾아줘', [{ action: 'work', scope: 'self', keyword: '계약서' }]],
]
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b)
const report = { models: {} }
for (const model of models) {
  await plan(model, '워밍업', null)
  const rows = []
  for (const [id, q, expected, ctx] of cases) {
    const out = await plan(model, q, ctx ?? null)
    const got = out.value?.requests ?? []
    const diffs = []
    if (got.length !== expected.length) diffs.push(`요청 수 ${got.length}/${expected.length}`)
    expected.forEach((e, i) => {
      const g = got.find(x => x.action === e.action) ?? got[i] ?? {}
      for (const [k, v] of Object.entries(e)) if (!same(g[k], v)) diffs.push(`${k}: 기대 ${JSON.stringify(v)} / 실제 ${JSON.stringify(g[k])}`)
    })
    rows.push({ id, q, ok: !diffs.length, diffs, got, ms: out.ms, promptTokens: out.promptTokens, promptMs: out.promptMs })
    console.log(model, diffs.length ? 'NG ' : 'OK ', id, `${out.ms}ms(prompt ${out.promptMs}ms)`, diffs.join(' | '))
  }
  const ms = rows.map(r => r.ms).sort((a, b) => a - b)
  const sum = list => `${list.filter(r => r.ok).length}/${list.length}`
  report.models[model] = { all: sum(rows), first24: sum(rows.slice(0, 24)), fresh8: sum(rows.slice(24)), ms: { p50: ms[ms.length >> 1], max: ms.at(-1) }, rows }
  writeFileSync(new URL('./qwen-probe-v2-result.json', import.meta.url), JSON.stringify(report, null, 1))
  console.log(model, 'SUMMARY', JSON.stringify({ all: report.models[model].all, first24: report.models[model].first24, fresh8: report.models[model].fresh8, ms: report.models[model].ms }))
}
