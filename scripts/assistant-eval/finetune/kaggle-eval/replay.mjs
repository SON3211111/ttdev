// Kaggle 결과 재생(2026-12-07): outputs.jsonl의 원문을 가짜 Ollama로 기존 채점 코드에 그대로 돌려준다. 채점·검산 코드는 바꾸지 않는다.
//   node scripts/assistant-eval/finetune/kaggle-eval/replay.mjs --label <export 라벨> --outputs <outputs.jsonl> [--out-dir <답변 결과 폴더>] [--tag kaggle]
// 매칭: 기존 코드가 보내는 요청 본문의 해시(가명 처리 전) → local/<label>/index.jsonl → 요청 id → outputs의 원문.
//   outputs가 가명 요청(upload)의 결과면 원문의 가명을 정식 이름으로 되돌린다(local/<label>/mapping.json). 원본 요청(requests-raw)의 결과면 그대로.
// plan: bench/score-v2.mjs를 export 때와 같은 인자로 다시 실행 → bench/results/score-v2-<모델>-replay-<라벨>-<tag>-<시각>.json
//       (형식은 보통 결과 파일과 같고, 턴별 ms를 Kaggle 측정값으로 바꾸고 replay 블록을 덧붙인다)
// answer: Codex answer-eval/generate.mjs의 generate()에 재생용 fetch를 넣어 → <out-dir>/out-<모델>.jsonl(grade.mjs가 읽는 형식 그대로, ms만 Kaggle 측정값)
//       기본 out-dir은 local/<label>/answer-eval/. grade.mjs로 채점하려면 이 파일들을 answer-eval 폴더로 복사한다(Codex 폴더는 이 도구가 쓰지 않는다).
// 기록에 없는 요청이 하나라도 오면 결과를 버리고 종료 코드 1.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { LOCAL_ROOT, arg, loadAnswers, readJsonl, requestSha, sha256, startStub, stubFetch, writeJsonl } from './lib.mjs'
import { loadAnswerEval, runScoreV2 } from './export.mjs'

const args = process.argv.slice(2)
const label = arg(args, '--label'), outputsFile = arg(args, '--outputs'), tag = arg(args, '--tag', 'kaggle')
if (!label) { console.error('사용: replay.mjs --label <라벨> [--outputs <outputs.jsonl>(없으면 D:/models·내려받기의 outputs-<라벨>.jsonl)] [--out-dir 폴더] [--tag 이름]'); process.exit(2) }
const localDir = `${LOCAL_ROOT}/${label}`
const info = JSON.parse(readFileSync(`${localDir}/export-info.json`, 'utf8'))
const index = readJsonl(`${localDir}/index.jsonl`)
// 재사용(export --reuse): 이전 라벨의 결과를 먼저 담고, 이번 라벨의 결과를 그 위에 담는다
const answerOf = new Map() // shaOrig → { content, ms, id }
for (const prev of info.reuse ?? []) { const got = loadAnswers(prev); for (const [k, v] of got.answers) answerOf.set(k, v); console.log(`재사용 ${prev}: ${got.answers.size}개`) }
const own = index.length ? loadAnswers(label, outputsFile ?? undefined) : { answers: new Map(), reversed: 0, rawRows: 0 }
for (const [k, v] of own.answers) answerOf.set(k, v)
const reversed = own.reversed
const need = (info.reusedShas ?? []).filter(s => !answerOf.has(s)).length
console.log(`결과 ${own.answers.size}개 · 가명 되돌림 ${reversed} · 원본 요청 결과 ${own.rawRows} · 이번 라벨 빠진 요청 ${index.length - own.answers.size} · 재사용 빠짐 ${need}`)
const served = [], misses = []
const handler = body => {
  const got = answerOf.get(requestSha(body))
  if (!got) { misses.push(requestSha(body)); return null }
  served.push(got)
  return { content: got.content }
}
const replayInfo = { label, outputs: own.outputsFile ? basename(own.outputsFile) : null, outputsSha: own.outputsFile ? sha256(readFileSync(own.outputsFile)) : null, reuse: info.reuse ?? [], pseudonymizedRequests: reversed > 0, reverseMapped: reversed, msSource: 'outputs.jsonl total_duration(없으면 seconds)' }

if (info.job === 'plan') {
  const stub = await startStub(handler)
  let file
  try { ({ file } = await runScoreV2(info, stub.url)) } finally { await stub.close() }
  if (misses.length) { console.error(`기록에 없는 요청 ${misses.length}개 → 결과를 버린다`); if (file && existsSync(file)) unlinkSync(file); process.exit(1) }
  const result = JSON.parse(readFileSync(file, 'utf8'))
  // 턴별 ms를 Kaggle 측정값으로: score-v2는 턴마다 첫 해석 1번, --second면 형식 오류가 아닌 턴에 두 번째 해석 1번을 순서대로 부른다
  let k = 0
  for (const row of result.rows) { row.ms = served[k++].ms; if (result.second && !row.formatError) k++ }
  if (k !== served.length) throw new Error(`요청 순서 대응 실패: ${k} != ${served.length}`)
  const median = xs => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0
  for (const [set, s] of Object.entries(result.summary)) s.medianMs = median(result.rows.filter(r => r.set === set).map(r => r.ms))
  result.replay = replayInfo
  const out = file.replace(/score-v2-(.+)-(\d{12})\.json$/u, `score-v2-$1-replay-${label}-${tag}-$2.json`)
  writeFileSync(out, JSON.stringify(result, null, 1))
  if (out !== file) unlinkSync(file)
  console.log('saved', out)
} else {
  const ae = await loadAnswerEval(info.answerEval)
  const ids = new Set(index.map(r => r.factId))
  const facts = ae.facts.filter(f => ids.has(f.id))
  const outDir = arg(args, '--out-dir', `${localDir}/answer-eval`)
  const fetchImpl = stubFetch(handler)
  for (const model of info.models.split(',')) {
    const rows = []
    for (const fact of facts) {
      const before = served.length
      const row = await ae.generate(fact, model, fetchImpl)
      if (served.length > before) row.ms = served.at(-1).ms
      rows.push(row)
    }
    const dest = `${outDir}/${basename(ae.modelFile(model).pathname)}`
    if (!misses.length) { writeJsonl(dest, rows); console.log('saved', dest, rows.length, '줄') }
  }
  if (misses.length) { console.error(`기록에 없는 요청 ${misses.length}개 → 결과를 쓰지 않았다`); process.exit(1) }
  writeFileSync(`${outDir}/replay-info.json`, JSON.stringify(replayInfo, null, 1) + '\n')
}
