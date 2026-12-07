// 서버 실행·답변 단계 채점(정답 요청 고정 결과, gold-exec.mjs 출력). 사용: node grade-exec.mjs results/gold-exec-<세트>-<라벨>.json [--list]
// 항목(질문 이해가 맞다는 전제에서 서버가 잃는 것):
//  blocked     답할 수 있는 요청인데 실행하지 않음(되묻기·거절·실패)
//  overAnswer  되묻기·지원 밖 정답인데 실행함
//  count       업무 단일 조회의 건수가 독립 SQL 정답과 다름
//  falseWarn   맞는 조건으로 실행했는데 경고가 붙음
//  missing     실제 적용한 조건(업체·제외 업체·담당자·상태·기간·검색어)을 답 문장이 밝히지 않음
import { readFileSync } from 'node:fs'
const file = process.argv[2], LIST = process.argv.includes('--list')
const rows = JSON.parse(readFileSync(file, 'utf8'))
const answered = d => ['answered', 'answered-with-warning'].includes(d)
const STATUS_WORD = { open: /미완료|안\s*끝난|남은|진행\s*중.*대기/u, progress: /진행/u, waiting: /대기/u, done: /(?<!미)완료|끝낸|끝난/u }
const md = d => d ? `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : ''
function missingConditions(r, row) {
  const a = row.answer ?? '', miss = []
  for (const c of r.include_companies ?? []) if (!a.includes(c)) miss.push(`업체 ${c}`)
  for (const c of r.exclude_companies ?? []) if (!a.includes(c)) miss.push(`제외 ${c}`)
  if (r.person && !a.includes(r.person)) miss.push(`담당자 ${r.person}`)
  if (r.keyword && !a.includes(r.keyword)) miss.push(`검색어 ${r.keyword}`)
  if (r.status && r.status !== 'all' && !STATUS_WORD[r.status]?.test(a)) miss.push(`상태 ${r.status}`)
  if (row.range && (row.range.start || row.range.end)) {
    const ends = [row.range.start, row.range.end].filter(Boolean)
    if (!ends.some(d => a.includes(d) || a.includes(md(d))) && !/오늘|내일|이번\s*주|지난\s*주|다음\s*주|이번\s*달|지난\s*달/u.test(a)) miss.push('기간')
  }
  return miss
}
const out = { blocked: [], overAnswer: [], count: [], falseWarn: [], missing: [] }
for (const row of rows) {
  const g = row.gold[0]
  const askable = ['ask', 'unsupported'].includes(g.action)
  if (askable) { if (answered(row.decision)) out.overAnswer.push(row); continue }
  if (!answered(row.decision)) { out.blocked.push(row); continue }
  if (row.warnings?.length) out.falseWarn.push(row)
  if (row.truth != null && row.total != null && row.truth !== row.total) out.count.push(row)
  else if (row.truth != null && row.total == null && row.gold.length === 1) out.count.push({ ...row, note: '건수 없음' })
  if (row.gold.length === 1 && (g.action ?? 'work') === 'work' && g.output !== 'group_count') {
    const miss = missingConditions(g, row)
    if (miss.length) out.missing.push({ ...row, note: miss.join(', ') })
  }
}
const n = rows.length, bad = new Set(Object.values(out).flat().map(r => `${r.id}#${r.turn}`))
console.log(`${file.split(/[\\/]/u).pop()}: ${n}턴 · 문제 없음 ${n - bad.size} (${((n - bad.size) / n * 100).toFixed(1)}%) · ` +
  Object.entries(out).map(([k, v]) => `${k} ${v.length}`).join(' · '))
if (LIST) for (const [k, list] of Object.entries(out)) {
  if (!list.length) continue
  console.log(`\n## ${k} ${list.length}`)
  for (const r of list) console.log(`- [${r.id}#${r.turn}] ${r.q}\n    → ${r.decision ?? r.error} 정답건수=${r.truth} 서버=${r.total}${r.note ? ` (${r.note})` : ''}${r.warnings?.length ? ` ⚠${r.warnings.join(' / ')}` : ''}\n    ${(r.answer ?? r.error ?? '').replace(/\n/gu, ' ⏎ ').slice(0, 200)}`)
}
