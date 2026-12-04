// R3 정답 확정(2026-12-04): 두 정답이 같은 턴은 둘의 표기를 모두 정답으로(기간 토큰·날짜 범위 등 같은 뜻의 표기), 갈린 9턴은 결정한 정답.
// 결정 근거: docs/AI_ASSISTANT_SCHEMA_V2_DRAFT.md §12. 사용: node rounds/R3/finalize-gold.mjs → rounds/R3/gold.json
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('./', import.meta.url)
const load = f => JSON.parse(readFileSync(new URL(f, here), 'utf8'))
const codex = load('gold-codex.json'), claude = new Map(load('gold-claude.json').map(c => [c.id, c]))
const pickCodex = 'codex', pickClaude = 'claude'
const decided = {
  'R3-054#1': null, // 두 부서 인원수 요청 둘: 순서만 다름 → 두 표기 모두 정답(기본 합치기)
  'R3-056#1': pickCodex, // ‘팀장 빼면 몇 명’: 직책 제외 칸이 없다. 건수만 주면 팀장 포함 숫자(틀린 답)가 되므로 직책이 보이는 명단이 가장 가까운 답
  'R3-058#1': null, // 두 부서의 공식 이름: 부서 목록을 이름으로 거르는 방식 차이 → 모두 정답
}
const key = JSON.stringify
const gold = codex.map(c => ({ id: c.id, turns: c.turns.map((t, i) => {
  const mine = claude.get(c.id).turns[i]
  const d = decided[`${c.id}#${i + 1}`] ?? undefined
  const accept = d === pickCodex ? t.accept : d === pickClaude ? mine.accept : d ?? [...t.accept, ...mine.accept.filter(a => !t.accept.some(b => key(a) === key(b)))]
  return { q: t.q, accept, ...(t.note ? { note: t.note } : {}), ...(d ? { decided: true } : {}) }
}) }))
writeFileSync(new URL('gold.json', here), JSON.stringify(gold, null, 1))
console.log(`gold.json: ${gold.length}문항 ${gold.reduce((n, c) => n + c.turns.length, 0)}턴, 결정 ${Object.keys(decided).length}턴`)
