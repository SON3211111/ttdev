// R1 정답 확정(2026-12-04): 두 정답이 같은 턴은 둘의 표기를 모두 정답으로(기간 토큰·날짜 범위 등 같은 뜻의 표기), 갈린 9턴은 결정한 정답.
// 결정 근거: docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md §12. 사용: node rounds/R1/finalize-gold.mjs → rounds/R1/gold.json
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('./', import.meta.url)
const load = f => JSON.parse(readFileSync(new URL(f, here), 'utf8'))
const codex = load('gold-codex.json'), claude = new Map(load('gold-claude.json').map(c => [c.id, c]))
const pickCodex = 'codex', pickClaude = 'claude'
const decided = {
  'R1-027#1': pickCodex,  // 11월 마지막 월요일 = 11-30(Claude 계산 실수)
  'R1-034#1': pickCodex, 'R1-037#1': pickCodex, 'R1-064#2': pickCodex, // 작성자·결재자 = detail
  'R1-047#1': pickClaude, // 제출률 = report 하나(답에 전체 인원 포함)
  'R1-054#1': pickClaude, 'R1-066#1': pickClaude, // 사람 소속 조회 = org members + person(범위 무시)
  'R1-058#1': pickClaude, // 부서 이름 거르기 = teams + keyword
  'R1-075#1': [[{ action: 'work', keyword: '루멘유통', status: 'open', status_text: '안 끝난' }]], // 등록 안 된 업체 이름 = keyword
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
