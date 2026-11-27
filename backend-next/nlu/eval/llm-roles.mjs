// LLM 역할(후보 선택) 효과 측정: NLU가 불확실한 val 문항에서 LLM 선택 vs NLU 1순위.
// 사용: OLLAMA_URL=http://127.0.0.1:11434 node nlu/eval/llm-roles.mjs [최대문항]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { analyzeText } from '../runtime/analyze.mjs'
import { selectCandidate, isClarificationAnswer } from '../../team/assistant-llm-roles.mjs'

const limit = Number(process.argv[2] ?? 60)
const rows = readFileSync(new URL('../data/val.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const domainText = { work: '업무 조회', meeting: '회의·회의록', report: '업무 보고서', org: '조직·구성원·인원', approval: '회의록 결재', document: '기록 내용 검색', briefing: '오늘의 브리핑', chat: '인사·잡담·기능 안내' }
const statusText = { none: '상태 조건 없음', all: '전체(완료 포함)', open: '미완료', done: '완료', progress: '진행 중', waiting: '대기', 'done+progress': '완료와 진행 중', 'done+waiting': '완료와 대기' }
const cases = []
for (const r of rows) {
  if (cases.length >= limit) break
  const a = await analyzeText(r.text, { embedTimeoutMs: 20000 })
  const h = a.heads
  if (r.domain && h.domain.p < 0.5) cases.push({ kind: 'domain', text: r.text, gold: r.domain, nlu: h.domain.label, candidates: [h.domain, ...h.domain.alternatives].slice(0, 3).map(c => ({ id: c.label, text: domainText[c.label] })) })
  else if (r.domain === 'work' && h.status.p < 0.5 && h.status.alternatives[0]?.p >= 0.25) cases.push({ kind: 'status', text: r.text, gold: r.status, nlu: h.status.label, candidates: [h.status, h.status.alternatives[0]].map(c => ({ id: c.label, text: statusText[c.label] + ' 업무' })) })
}
// 첫 호출(모델 적재)은 따로 잰다.
const warm = performance.now(); await selectCandidate('안녕', [{ id: 'a', text: '인사' }], { timeoutMs: 60000 }); const coldMs = Math.round(performance.now() - warm)
const out = []
for (const c of cases) {
  const r = await selectCandidate(c.text, c.candidates, { timeoutMs: 8000 })
  out.push({ ...c, llm: r.choice, error: r.error ?? r.skipped ?? null, ms: Math.round(r.ms ?? 0), goldInCandidates: c.candidates.some(x => x.id === c.gold) })
}
const by = kind => {
  const xs = out.filter(o => o.kind === kind)
  const ms = xs.map(x => x.ms).sort((a, b) => a - b)
  return { n: xs.length, nluCorrect: xs.filter(x => x.nlu === x.gold).length, llmCorrect: xs.filter(x => x.llm === x.gold).length,
    llmNone: xs.filter(x => x.llm === 'none').length, llmErrors: xs.filter(x => x.error).length, goldInCandidates: xs.filter(x => x.goldInCandidates).length,
    p50ms: ms[Math.floor(ms.length / 2)] ?? null, p95ms: ms[Math.floor(ms.length * 0.95)] ?? null }
}
// 확인 질문 답 판정(소형 고정 세트: 답 6, 새 질문 6)
const clar = [['어느 팀을 확인할까요?', '기술영업 2팀', 'answer'], ['어느 기간을 확인할까요?', '지난주', 'answer'], ['어떤 기록을 확인할까요?', '삼성전자 견적', 'answer'],
  ['모든 상태, 미완료, 완료 중 어떤 업무를 확인할까요?', '완료된 것만', 'answer'], ['어느 팀의 구성원을 볼까요?', '경영지원팀이요', 'answer'], ['업무, 회의, 보고서, 구성원 중 무엇을 확인할까요?', '회의', 'answer'],
  ['어느 팀을 확인할까요?', '솔개2팀 이번주 기한초과업무는 몇건이야?', 'new'], ['어느 기간을 확인할까요?', '결재 대기 회의록 몇 건이야', 'new'], ['어떤 기록을 확인할까요?', '오늘 날씨 어때', 'new'],
  ['어느 팀을 확인할까요?', '완료한 건 빼줘', 'new'], ['어느 팀의 구성원을 볼까요?', '내 업무 중에 제일 급한 거 뭐야', 'new'], ['어느 기간을 확인할까요?', '우리 회사 직원 몇 명이야', 'new']]
const clarOut = []
for (const [prompt, reply, gold] of clar) { const r = await isClarificationAnswer(prompt, reply, { timeoutMs: 8000 }); clarOut.push({ prompt, reply, gold, llm: r.kind, ms: Math.round(r.ms ?? 0), error: r.error ?? null }) }
const report = { model: process.env.NLU_LLM_MODEL ?? 'qwen2.5:1.5b', coldMs, select: { domain: by('domain'), status: by('status') },
  clarify: { n: clarOut.length, correct: clarOut.filter(x => x.llm === x.gold).length, p50ms: clarOut.map(x => x.ms).sort((a, b) => a - b)[6] } }
mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
writeFileSync(new URL('./results/llm-roles.json', import.meta.url), JSON.stringify({ report, select: out, clarify: clarOut }, null, 1))
console.log(JSON.stringify(report, null, 1))
