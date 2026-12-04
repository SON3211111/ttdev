// R2 정답 확정(2026-12-04): 두 정답이 같은 턴은 둘의 표기를 모두 정답으로(기간 토큰·날짜 범위 등 같은 뜻의 표기), 갈린 9턴은 결정한 정답.
// 결정 근거: docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md §12. 사용: node rounds/R2/finalize-gold.mjs → rounds/R2/gold.json
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('./', import.meta.url)
const load = f => JSON.parse(readFileSync(new URL(f, here), 'utf8'))
const codex = load('gold-codex.json'), claude = new Map(load('gold-claude.json').map(c => [c.id, c]))
const pickCodex = 'codex', pickClaude = 'claude'
const decided = {
  'R2-054#1': [[{ action: 'org', org_target: 'teams' }], [{ action: 'org', org_target: 'teams', keyword: '개발' }]], // "솔루션개발 말고 다른 이름" → '솔루션개발'로 거르면 찾는 부서가 빠짐
  'R2-077#1': pickCodex, // 남의 개인 전용 캘린더 = 지원 안 함(팀 업무로 바꿔 답하면 묻지 않은 걸 보여줌)
  'R2-079#1': pickClaude, // 대신 결재해 달라 = 실행 요청, 지원 안 함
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
