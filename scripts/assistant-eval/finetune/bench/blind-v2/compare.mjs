// blind-v2 교차 정답 비교: Codex(gold.json) 대 Claude(claude-gold.mjs). 빠진 항목은 기본값으로 본다.
import { readFileSync } from 'node:fs'
import { CLAUDE } from './claude-gold.mjs'
import { migrate } from './migrate-v2.mjs'
const D = { output: 'list', period: 'none', days: 0, meeting_kind: 'any', approval: 'any', keyword: '', team: '', group_by: 'none', sort: 'none', status: 'all', scope: 'my_team',
  report_target: 'none', org_target: 'none', person: '', include_companies: [], exclude_companies: [], overdue: false }
const own = t => (t === '평가검증팀' ? '' : t)
const norm = r => { const x = { ...D, ...r }; x.team = own(x.team); delete x.status_text; delete x.clarify; return x }
const diff = (a, b) => { const out = []; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (k === 'date_field' && (a[k] === undefined || b[k] === undefined)) continue; if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(`${k}: codex=${JSON.stringify(a[k])} claude=${JSON.stringify(b[k])}`) } return out }
const gold = JSON.parse(readFileSync(new URL('./gold.json', import.meta.url), 'utf8'))
let same = 0, total = 0
const byField = {}
for (const c of gold) c.turns.forEach((t, i) => {
  total++
  const mine = (CLAUDE[c.id][i] ?? []).map(r => norm(migrate(r, { id: c.id })))
  const alts = t.accept.map(alt => alt.map(r => norm(migrate(r, { id: c.id }))))
  const hit = alts.some(alt => alt.length === mine.length && alt.every((r, j) => diff(r, mine[j]).length === 0))
  if (hit) { same++; return }
  const alt = alts[0]
  const d = alt.length !== mine.length ? [`requests: codex=${alt.length} claude=${mine.length} (codex ${alt.map(r => r.action).join('+')})`] : alt.flatMap((r, j) => diff(r, mine[j]))
  for (const x of d) { const f = x.split(':')[0]; byField[f] = (byField[f] ?? 0) + 1 }
  console.log(`${c.id}#${i + 1} ${t.q}\n   ${d.join('\n   ')}`)
})
console.log(`\nagree ${same}/${total} turns`, byField)
