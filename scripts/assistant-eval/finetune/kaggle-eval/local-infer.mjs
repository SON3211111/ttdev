// 로컬 Ollama로 requests.jsonl을 그대로 보내 outputs.jsonl을 만든다(2026-12-07). Kaggle 노트북의 실행 셀과 같은 동작(동등성 비교의 로컬 쪽).
//   node scripts/assistant-eval/finetune/kaggle-eval/local-infer.mjs --requests <requests.jsonl> --out <outputs.jsonl> [--url http://127.0.0.1:11434] [--max N]
// 한 번에 한 요청(순차). 이미 out에 있는 id는 건너뛴다(이어 하기). 줄마다: id, sha, content(원문 그대로), eval_count, prompt_eval_count,
// total_duration·load_duration(ns), seconds(벽시계), done_reason, error.
import { appendFileSync } from 'node:fs'
import { arg, readJsonl } from './lib.mjs'

const args = process.argv.slice(2)
const reqFile = arg(args, '--requests'), outFile = arg(args, '--out'), url = arg(args, '--url', 'http://127.0.0.1:11434'), MAX = Number(arg(args, '--max', Infinity))
if (!reqFile || !outFile) { console.error('사용: local-infer.mjs --requests <파일> --out <파일> [--url] [--max N]'); process.exit(2) }
const done = new Set(readJsonl(outFile).filter(r => !r.error).map(r => r.id)) // 실패한 줄은 다시 시도
const requests = readJsonl(reqFile).slice(0, MAX)
// 공유 Ollama 보호(2026-12-07): dev-ollama 컨테이너 메모리(12GB)에는 7B 두 개가 같이 못 올라간다. e1 채점 중에 e2를 올렸다가
// 두 모델 프로세스가 모두 강제 종료됐다. 다른 7B 모델이 올라가 있으면 멈춘다(--force로 무시).
const ps = await fetch(`${url}/api/ps`).then(r => r.json()).catch(() => ({ models: [] }))
const others = (ps.models ?? []).filter(m => !requests.some(r => r.model === m.name || `${r.model}:latest` === m.name) && m.size > 3e9)
if (others.length && !args.includes('--force')) {
  console.error(`다른 큰 모델이 올라가 있다(${others.map(m => m.name).join(', ')}). 그 채점이 끝난 뒤 실행한다(--force로 무시).`); process.exit(3)
}
for (const r of requests) {
  if (done.has(r.id)) continue
  const body = { model: r.model, messages: r.messages, ...(r.format !== null ? { format: r.format } : {}), ...(r.options !== null ? { options: r.options } : {}), ...r.extra, stream: false }
  const started = performance.now()
  let row
  try {
    const res = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(900000) })
    const data = await res.json()
    const seconds = (performance.now() - started) / 1000
    row = res.ok ? { id: r.id, sha: r.sha, content: data.message?.content ?? '', eval_count: data.eval_count, prompt_eval_count: data.prompt_eval_count,
      total_duration: data.total_duration, load_duration: data.load_duration, seconds: Number(seconds.toFixed(3)), done_reason: data.done_reason ?? null, error: null }
      : { id: r.id, sha: r.sha, content: null, seconds: Number(seconds.toFixed(3)), error: `HTTP ${res.status} ${JSON.stringify(data).slice(0, 300)}` }
  } catch (e) { row = { id: r.id, sha: r.sha, content: null, seconds: Number(((performance.now() - started) / 1000).toFixed(3)), error: String(e?.message ?? e) } }
  appendFileSync(outFile, JSON.stringify(row) + '\n')
  console.log(`${row.error ? 'ERR' : 'ok '} ${r.id} ${row.seconds}s${row.load_duration ? ` (load ${(row.load_duration / 1e9).toFixed(1)}s)` : ''}${row.error ? ' ' + row.error : ''}`)
}
