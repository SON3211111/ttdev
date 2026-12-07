// 두 outputs.jsonl의 정확 비교(2026-12-07): 같은 id끼리 원문 바이트 일치, JSON으로 읽은 값 일치, 항목별 속도.
//   node scripts/assistant-eval/finetune/kaggle-eval/parity.mjs <A.jsonl> <B.jsonl> [--label <export 라벨>] [--unmap-a] [--unmap-b] [--json <보고 파일>]
// --unmap-a/-b: 그쪽 원문이 가명 요청의 결과면 local/<label>/mapping.json으로 정식 이름으로 되돌린 뒤 비교한다
//   (예: 로컬 원본 결과 vs 로컬 가명 결과 → 가명 처리 자체가 답을 바꾸는지).
// 종료 코드: 모든 짝이 바이트 일치면 0, 아니면 1.
import { readFileSync } from 'node:fs'
import { LOCAL_ROOT, arg, canonical, pseudonymizer, readJsonl, writeJson } from './lib.mjs'

const args = process.argv.slice(2)
const [fa, fb] = args.filter((a, i) => !a.startsWith('--') && !['--label', '--json'].includes(args[i - 1]))
if (!fa || !fb) { console.error('사용: parity.mjs A.jsonl B.jsonl [--label L --unmap-a|--unmap-b] [--json 보고]'); process.exit(2) }
const label = arg(args, '--label')
const p = label && (args.includes('--unmap-a') || args.includes('--unmap-b')) ? pseudonymizer(JSON.parse(readFileSync(`${LOCAL_ROOT}/${label}/mapping.json`, 'utf8'))) : null
const load = (f, unmap) => new Map(readJsonl(f).map(r => [r.id, unmap && r.content != null ? { ...r, content: p.backward(r.content) } : r]))
const A = load(fa, args.includes('--unmap-a')), B = load(fb, args.includes('--unmap-b'))
const parse = s => { try { return canonical(JSON.parse(s)) } catch { return null } }
const firstDiff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i }
const items = []
for (const [id, a] of A) {
  const b = B.get(id)
  if (!b) { items.push({ id, missing: 'B' }); continue }
  const bytes = a.content != null && a.content === b.content
  const ja = a.content != null ? parse(a.content) : null, jb = b.content != null ? parse(b.content) : null
  const at = bytes ? null : firstDiff(a.content ?? '', b.content ?? '')
  items.push({ id, bytes, json: ja !== null && ja === jb, secA: a.seconds, secB: b.seconds, evalA: a.eval_count, evalB: b.eval_count,
    ...(bytes ? {} : { diffAt: at, a: (a.content ?? `ERR ${a.error}`).slice(Math.max(0, at - 40), at + 80), b: (b.content ?? `ERR ${b.error}`).slice(Math.max(0, at - 40), at + 80) }) })
}
for (const id of B.keys()) if (!A.has(id)) items.push({ id, missing: 'A' })
const both = items.filter(i => !i.missing)
const sum = xs => xs.reduce((s, x) => s + (x ?? 0), 0)
for (const i of items) {
  if (i.missing) { console.log(`--  ${i.id} ${i.missing}에 없음`); continue }
  console.log(`${i.bytes ? '==' : i.json ? '~=' : '!='} ${i.id}  A ${i.secA}s  B ${i.secB}s${i.bytes ? '' : `\n     A: ${JSON.stringify(i.a)}\n     B: ${JSON.stringify(i.b)}`}`)
}
const summary = { A: fa, B: fb, unmapA: args.includes('--unmap-a'), unmapB: args.includes('--unmap-b'), pairs: both.length, missing: items.length - both.length,
  bytesEqual: both.filter(i => i.bytes).length, jsonEqual: both.filter(i => i.json).length,
  secondsA: Number(sum(both.map(i => i.secA)).toFixed(2)), secondsB: Number(sum(both.map(i => i.secB)).toFixed(2)),
  perItemA: Number((sum(both.map(i => i.secA)) / (both.length || 1)).toFixed(2)), perItemB: Number((sum(both.map(i => i.secB)) / (both.length || 1)).toFixed(2)) }
console.log(`\n짝 ${summary.pairs} · 바이트 일치 ${summary.bytesEqual} · JSON 일치 ${summary.jsonEqual} · 빠짐 ${summary.missing}`)
console.log(`속도: A 합계 ${summary.secondsA}s(항목당 ${summary.perItemA}s) · B 합계 ${summary.secondsB}s(항목당 ${summary.perItemB}s)`)
if (arg(args, '--json')) writeJson(arg(args, '--json'), { summary, items })
process.exit(summary.bytesEqual === summary.pairs && !summary.missing ? 0 : 1)
