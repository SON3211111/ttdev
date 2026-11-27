// 자동 채점 통과 중 의미상 실패 의심 사례를 규칙으로 찾아 표시합니다(기대값·자동 판정은 바꾸지 않고 별도 기록).
// 규칙: (1) 답변 없음 (2) 데이터가 있어야 하는 질문인데 '찾지 못/없습니다'로 답함 (3) 동명이인을 한 사람으로 합산
// 사용: node semantic-review.mjs results/new.json results/holdout.json --out results/semantic-review.json
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const outAt = args.indexOf('--out')
const out = outAt >= 0 ? args.splice(outAt, 2)[1] : null
const holdout = process.env.HOLDOUT_SET ?? 'D:/dev-qa-holdout/sets/holdout.json'
const cases = Object.fromEntries([...JSON.parse(readFileSync('sets/new.json', 'utf8')).cases, ...(existsSync(holdout) ? JSON.parse(readFileSync(holdout, 'utf8')).cases : [])].map(c => [c.id, c]))
const flagged = []
for (const file of args) for (const result of JSON.parse(readFileSync(file, 'utf8')).results.filter(r => r.pass)) {
  const answer = result.response.answer ?? ''
  const expect = cases[result.id]?.expect ?? {}
  const reasons = []
  if (!answer.trim() && !result.response.clarification) reasons.push('답변 없음(원문만 표시)')
  if (!expect.noData && !result.response.clarification && /찾지\s*못|없습니다/u.test(answer) && !/0\s*건|없습니다\.?$/u.test(cases[result.id]?.expect?.include?.join('') ?? '')) reasons.push('사실 오류 의심: 있어야 할 데이터를 없다고 답함')
  if (/님의 .*업무 \d+건/u.test(answer) && (answer.match(/팀별:/u) && (answer.match(/\d+건/gu)?.length ?? 0) > 3) && !/\(.+팀\)/u.test(result.question)) reasons.push('동명이인을 한 사람으로 합산')
  if (reasons.length) flagged.push({ id: result.id, question: result.question, reasons, answer: answer.slice(0, 160) })
}
console.log(`의미 검토 플래그 ${flagged.length}건`)
for (const item of flagged) console.log(`  ${item.id} “${item.question}” — ${item.reasons.join(', ')}`)
if (out) writeFileSync(out, JSON.stringify(flagged, null, 1))
