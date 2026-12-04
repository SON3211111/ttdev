// persona v2 정답 확정(2026-12-04, 고정 세트 — 학습 금지): 두 정답이 같은 턴은 둘의 표기를 모두 정답으로(기간 토큰·날짜 범위 등 같은 뜻의 표기), 갈린 9턴은 결정한 정답.
// 결정 근거: docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md §12. 사용: node rounds/persona/finalize-gold.mjs → rounds/persona/gold.json
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('./', import.meta.url)
const load = f => JSON.parse(readFileSync(new URL(f, here), 'utf8'))
const codex = load('gold-codex.json'), claude = new Map(load('gold-claude.json').map(c => [c.id, c]))
const pickCodex = 'codex', pickClaude = 'claude'
const decided = {
  'P1-03#1': pickCodex, // 승인 안 된 것 = 초안 + 결재 대기, 요청 둘(결재 대기만이면 초안이 빠짐)
  'P6-04#1': [[{ action: 'meeting', period_range: ['2026-12-03', '2026-12-03'], output: 'detail' }], [{ action: 'meeting', period_range: ['2026-12-03', '2026-12-03'] }]], // 어제 = 12-03(서버가 ‘어제’를 읽게 고침). 이번 주 전체는 아님
  'P6-06#1': [[{ action: 'work', person: '김민수' }], [{ action: 'ask' }]], // 없는 사람: 이름을 그대로 넘겨 서버가 ‘없다’고 답하거나 되묻기. 검색어로 바꾸면 빈 결과를 정상처럼 보임
}
const key = JSON.stringify
const gold = codex.map(c => ({ id: c.id, turns: c.turns.map((t, i) => {
  const mine = claude.get(c.id).turns[i]
  const d = decided[`${c.id}#${i + 1}`]
  const accept = d === pickCodex ? t.accept : d === pickClaude ? mine.accept : d ?? [...t.accept, ...mine.accept.filter(a => !t.accept.some(b => key(a) === key(b)))]
  return { q: t.q, accept, ...(t.note ? { note: t.note } : {}), ...(d ? { decided: true } : {}) }
}) }))
writeFileSync(new URL('gold.json', here), JSON.stringify(gold, null, 1))
console.log(`gold.json: ${gold.length}문항 ${gold.reduce((n, c) => n + c.turns.length, 0)}턴, 결정 ${Object.keys(decided).length}턴`)
