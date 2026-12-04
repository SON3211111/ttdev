// 회차 교차 정답 비교: gold-codex.json 대 gold-claude.json(같은 형식). 빠진 항목은 기본값. 사용: node rounds/compare-round.mjs R1
import { readFileSync } from 'node:fs'
import { periodOf } from '../../../../../backend-next/team/assistant-llm-path.mjs'
const TODAY = '2026-12-04'
const round = process.argv[2]
const dir = new URL(`${round}/`, new URL('./', import.meta.url))
const D = { output: 'list', period: 'none', days: 0, meeting_kind: 'any', approval: 'any', keyword: '', team: '', group_by: 'none', sort: 'none', status: 'all', scope: 'my_team',
  report_target: 'none', org_target: 'none', person: '', include_companies: [], exclude_companies: [], overdue: false }
const OWN_TEAM = '평가검증팀'
const norm = r => { const x = { ...D, ...r }; if (x.team === OWN_TEAM) x.team = ''; if (x.action === 'report' && x.report_target === 'content') x.output = 'detail'; if (x.action === 'org' && x.org_target === 'teams') x.scope = 'my_team'; delete x.status_text; delete x.period_text; delete x.clarify
  return x }
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !(k === 'date_field' && (a[k] === undefined || b[k] === undefined)) && JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => `${k}: codex=${JSON.stringify(a[k])} claude=${JSON.stringify(b[k])}`)
const load = f => new Map(JSON.parse(readFileSync(new URL(f, dir), 'utf8')).map(c => [c.id, c]))
const codex = load('gold-codex.json'), claude = load('gold-claude.json')
// 기간은 실제 날짜로 풀어 비교한다(표기 차이 제거): period_range 그대로, 토큰은 오늘 기준, previous는 같은 쪽 직전 턴의 같은 순서 요청 기간.
// 결과 칸 range = '시작~끝'(없으면 ''). 원래 칸(period·period_range·days)은 지운다. 풀 수 없으면 원래 표기를 남긴다.
function resolveTurns(turns) {
  let prev = []
  return turns.map(t => {
    const alts = t.accept.map(alt => alt.map((r, j) => {
      const x = norm(r)
      let range = null
      if (x.period_range) range = { start: x.period_range[0], end: x.period_range[1] }
      else if (x.period === 'previous') range = prev[j] ?? prev.at(-1) ?? null
      else if (x.period !== 'none') { try { range = periodOf({ period: x.period, days: x.days, period_text: '' }, { today: TODAY, context: null }) } catch { range = null } }
      const out = { ...x, range: range ? `${range.start ?? ''}~${range.end ?? ''}` : (x.period === 'none' && !x.period_range ? '' : `?${x.period}`) }
      delete out.period; delete out.period_range; delete out.days
      return out
    }))
    prev = alts[0].map(r => r.range && !r.range.startsWith('?') ? { start: r.range.split('~')[0] || undefined, end: r.range.split('~')[1] || undefined } : null)
    return { ...t, alts }
  })
}
const RAW = process.argv.includes('--raw')
// --strict: 대안을 빼고 양쪽 첫 정답끼리만 비교(대안이 많아 일치율이 부풀었는지 확인용)
const STRICT = process.argv.includes('--strict')
let same = 0, total = 0; const byField = {}
for (const [id, c] of codex) { const cr = resolveTurns(c.turns), mr = resolveTurns(claude.get(id)?.turns ?? []); c.turns.forEach((t, i) => {
  total++
  const mine = RAW ? (claude.get(id)?.turns[i]?.accept ?? [[]]).map(alt => alt.map(norm)) : mr[i]?.alts ?? [[]]
  const alts = RAW ? t.accept.map(alt => alt.map(norm)) : cr[i].alts
  const A = STRICT ? alts.slice(0, 1) : alts, M = STRICT ? mine.slice(0, 1) : mine
  if (A.some(a => M.some(m => a.length === m.length && a.every((r, j) => !diff(r, m[j]).length)))) { same++; return }
  const a = alts[0], m = mine[0]
  const d = a.length !== m.length ? [`requests: codex=${a.map(r => r.action).join('+')} claude=${m.map(r => r.action).join('+')}`] : a.flatMap((r, j) => diff(r, m[j]))
  for (const x of d) byField[x.split(':')[0]] = (byField[x.split(':')[0]] ?? 0) + 1
  console.log(`${id}#${i + 1} ${t.q}\n   ${d.join('\n   ')}`)
}) }
console.log(`\n${round} ${RAW ? '표기 그대로' : '기간을 날짜로 풀어'} 일치 ${same}/${total} = ${(same / total * 100).toFixed(1)}%`, byField)
