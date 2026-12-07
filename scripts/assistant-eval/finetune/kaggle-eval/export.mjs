// Kaggle 추론용 요청 내보내기(2026-12-07). 기존 채점 코드를 그대로 돌리면서, 그 코드가 Ollama에 보내는 /api/chat 본문을 받아 적는다.
// 프롬프트·스키마·생성 설정을 여기서 다시 만들지 않는다(받아 적은 본문 그대로). 기록 중 Ollama 자리에는 형식만 맞춘 자리 채움 답을 돌려준다.
//
// 작업 1 질문 이해(plan): bench/score-v2.mjs를 가짜 Ollama(OLLAMA_URL)로 실행한다.
//   node scripts/assistant-eval/finetune/kaggle-eval/export.mjs --label r1-e2 --job plan --model ttech-planner-v2-e2 --sets R1 [--second] [--ids A,B] [--limit N] [--examples K]
//   후속 턴의 이전 조건은 정답 첫 대안(teacher forcing)이라 요청 목록이 모델 답에 따라 바뀌지 않는다.
//   --second: 두 번째 해석 요청도 모두 내보낸다(첫 답이 형식 오류인 턴의 두 번째 요청은 재생 때 쓰이지 않을 뿐).
// 작업 2 답변 생성(answer): Codex answer-eval/generate.mjs의 generate(fact, model, fetchImpl)에 기록용 fetch를 넣어 그대로 호출한다.
//   node .../export.mjs --label ans --job answer [--models qwen2.5:7b,ttech-planner-v2-e2] [--answer-eval <answer-eval 폴더>] [--ids 사실id,...]
// 공통: --reuse <라벨,...>(이전 결과와 해시가 같은 요청은 올리지 않음), --no-pseudo(가명 처리 끔), --allow-h1(H1은 최종 평가 전용. 이 깃발 없이는 내보내지 않는다), --names <names-db.json>, --max N(앞 N개 요청만)
// 결과: upload/<label>/ requests.jsonl·manifest.json(·Modelfile.e2) ← Kaggle에 올림
//       local/<label>/ index.jsonl·requests-raw.jsonl·mapping.json·export-info.json ← 로컬 전용(올리지 않음)
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { ENGINE, FINETUNE, HERE, LOCAL_ROOT, UPLOAD_ROOT, arg, buildMapping, loadAnswers, kindOf, placeholderFor, pseudonymizeBody, pseudonymizer, questionOf, readJsonl,
  requestSha, sha256, startStub, stubFetch, writeJson, writeJsonl } from './lib.mjs'

const REPO = `${FINETUNE}/../../..`
export const DEFAULT_ANSWER_EVAL = `${REPO}/.worktrees/assistant-eval-tools/scripts/assistant-eval/finetune/answer-eval`

// score-v2 실행(기록·재생 공통). 저장소 루트에서 실행해야 별칭 파일(backend-next/team/assistant-aliases.json)을 찾는다.
export function runScoreV2(opts, ollamaUrl) {
  const argv = [`${FINETUNE}/bench/score-v2.mjs`, opts.model, opts.sets, ...(opts.second ? ['--second'] : []), ...(opts.ids ? ['--ids', opts.ids] : []), ...(opts.limit ? ['--limit', String(opts.limit)] : []), ...(opts.examples ? ['--examples', String(opts.examples)] : [])]
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd: REPO, env: { ...process.env, OLLAMA_URL: ollamaUrl }, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', d => { out += d })
    child.on('error', reject)
    child.on('close', code => {
      const saved = out.match(/^saved (.+)$/mu)?.[1]?.trim()
      const file = saved ? decodeURIComponent(saved).replace(/^\/([A-Za-z]:)/u, '$1') : null
      code === 0 ? resolve({ stdout: out, file }) : reject(new Error(`score-v2 종료 코드 ${code}\n${out.slice(-2000)}`))
    })
  })
}
export async function loadAnswerEval(dir) {
  const gen = await import(pathToFileURL(`${dir}/generate.mjs`).href)
  const shared = await import(pathToFileURL(`${dir}/shared.mjs`).href)
  const facts = readJsonl(`${dir}/facts.jsonl`)
  return { generate: gen.generate, models: shared.models, modelFile: shared.modelFile, facts }
}
const isH1Fact = f => f.source?.set === 'H1' || String(f.id).startsWith('H1/')
export const loadNames = file => JSON.parse(readFileSync(file ?? `${FINETUNE}/bench/rounds/names-db.json`, 'utf8'))

async function main() {
  const args = process.argv.slice(2)
  const label = arg(args, '--label'), job = arg(args, '--job')
  if (!label || !/^[\w.-]+$/u.test(label) || !['plan', 'answer'].includes(job)) {
    console.error('사용: export.mjs --label <이름> --job plan|answer ... (파일 머리 주석 참고)'); process.exit(2)
  }
  const pseudo = !args.includes('--no-pseudo'), allowH1 = args.includes('--allow-h1')
  const MAX = Number(arg(args, '--max', Infinity))
  const opts = { job, label }
  const recorded = []
  const record = body => {
    recorded.push(JSON.parse(JSON.stringify(body)))
    return { content: JSON.stringify(placeholderFor(body.format)) }
  }
  if (job === 'plan') {
    Object.assign(opts, { model: arg(args, '--model', 'ttech-planner-v2-e2'), sets: arg(args, '--sets'), second: args.includes('--second'), ids: arg(args, '--ids'), limit: arg(args, '--limit'), examples: arg(args, '--examples') })
    if (!opts.sets) { console.error('--sets가 필요하다(예: R1 또는 persona,R1). 기본값은 두지 않는다.'); process.exit(2) }
    if (opts.sets.split(',').includes('H1') && !allowH1) { console.error('H1은 최종 평가 전용이다. 정말 최종 평가라면 --allow-h1을 붙인다.'); process.exit(2) }
    const stub = await startStub(record)
    try {
      const { file } = await runScoreV2(opts, stub.url)
      // 자리 채움 답으로 채점한 결과 파일은 의미가 없으니 지운다(bench/results를 더럽히지 않음)
      if (file && existsSync(file)) unlinkSync(file)
    } finally { await stub.close() }
  } else {
    opts.answerEval = arg(args, '--answer-eval', DEFAULT_ANSWER_EVAL)
    const ae = await loadAnswerEval(opts.answerEval)
    opts.models = arg(args, '--models', ae.models.join(','))
    const ids = arg(args, '--ids') ? new Set(arg(args, '--ids').split(',')) : null
    const facts = ae.facts.filter(f => !ids || ids.has(f.id))
    if (facts.some(isH1Fact) && !allowH1) { console.error('사실 객체에 H1 문항이 있다. H1은 최종 평가 전용이라 --allow-h1 없이는 내보내지 않는다.'); process.exit(2) }
    opts.factIds = facts.map(f => f.id)
    opts.factsSha = sha256(readFileSync(`${opts.answerEval}/facts.jsonl`, 'utf8').replace(/\r\n/gu, '\n'))
    opts.generateSha = sha256(readFileSync(`${opts.answerEval}/generate.mjs`, 'utf8').replace(/\r\n/gu, '\n'))
    const fetchImpl = stubFetch(record)
    for (const model of opts.models.split(',')) for (const fact of facts) {
      const row = await ae.generate(fact, model, fetchImpl)
      recorded.at(-1).__factId = fact.id
      if (row.error) throw new Error(`기록 중 generate 오류(${fact.id}): ${row.error}`)
    }
  }

  // --reuse 라벨,...: 이전 Kaggle 결과에 같은 요청(원본 해시)이 있으면 올리지 않는다. 재생 때 그 결과를 그대로 쓴다.
  opts.reuse = arg(args, '--reuse') ? arg(args, '--reuse').split(',') : []
  const reusable = new Set(opts.reuse.flatMap(l => [...loadAnswers(l).answers.keys()]))
  const all = recorded.slice(0, MAX)
  const bodies = all.filter(b => !reusable.has(requestSha(b)))
  opts.reusedShas = [...new Set(all.filter(b => reusable.has(requestSha(b))).map(requestSha))]
  if (opts.reuse.length) console.log(`재사용 ${all.length - bodies.length}개 · 새로 추론 ${bodies.length}개`)
  const names = loadNames(arg(args, '--names'))
  let map = null, p = null
  if (pseudo) {
    const { companyAliasesFor } = await import(pathToFileURL(`${REPO}/backend-next/team/assistant-aliases.mjs`).href)
    map = buildMapping(names, companyAliasesFor(names.companies))
    p = pseudonymizer(map)
  }
  const raw = [], up = [], index = [], problems = { collisions: [], leaks: [] }
  bodies.forEach((b, i) => {
    const factId = b.__factId; delete b.__factId
    const kind = kindOf(b)
    const id = job === 'answer' ? `answer:${b.model}:${factId}` : `${kind}:${String(i + 1).padStart(4, '0')}`
    const shaOrig = requestSha(b)
    let ub = b
    if (p) {
      const col = [...new Set((opts.examples ? b.messages.slice(1) : [b.messages.at(-1)]).flatMap(m => p.collisions(String(m.content))))]
      if (col.length) problems.collisions.push({ id, names: col })
      // 예시 찾아주기(--examples): 학습 예시가 시스템 다음 메시지들에 들어가므로 시스템 밖 메시지를 모두 가명 처리하고 모두 검사한다
      ub = pseudonymizeBody(b, p, { all: Boolean(opts.examples) })
      const leak = [...new Set(ub.messages.slice(1).flatMap(m => p.leaks(String(m.content))))]
      if (leak.length) problems.leaks.push({ id, names: leak })
    }
    const row = body => { const { model, messages, format, options, ...extra } = body; return { id, sha: requestSha(body), job, kind, model, messages, format: format ?? null, options: options ?? null, extra } }
    raw.push(row(b)); up.push(row(ub))
    index.push({ id, sha: requestSha(ub), shaOrig, job, kind, model: b.model, question: questionOf(b), ...(factId ? { factId } : {}) })
  })
  if (problems.collisions.length || problems.leaks.length) {
    console.error('가명 처리 실패(내보내지 않음):', JSON.stringify(problems, null, 1)); process.exit(1)
  }
  const upDir = `${UPLOAD_ROOT}/${label}`, localDir = `${LOCAL_ROOT}/${label}`
  rmSync(upDir, { recursive: true, force: true }); mkdirSync(upDir, { recursive: true })
  writeJsonl(`${upDir}/requests.jsonl`, up)
  const models = [...new Set(up.map(r => r.model))]
  for (const m of models) if (!ENGINE.models[m]) { console.error(`엔진 표에 없는 모델: ${m}(lib.mjs ENGINE에 GGUF·Modelfile 해시를 먼저 적는다)`); process.exit(1) }
  for (const m of models) if (ENGINE.models[m].modelfile) copyFileSync(`${HERE}/${ENGINE.models[m].modelfile}`, `${upDir}/${ENGINE.models[m].modelfile}`)
  // manifest에는 이름·질문을 넣지 않는다(해시와 설정만)
  writeJson(`${upDir}/manifest.json`, { label, job, created: new Date().toISOString(), count: up.length, models, pseudonymized: pseudo,
    requestsSha: sha256(readFileSync(`${upDir}/requests.jsonl`)), engine: { ...ENGINE, models: Object.fromEntries(models.map(m => [m, ENGINE.models[m]])) } })
  writeJsonl(`${localDir}/index.jsonl`, index)
  writeJsonl(`${localDir}/requests-raw.jsonl`, raw)
  if (map) writeJson(`${localDir}/mapping.json`, map)
  else rmSync(`${localDir}/mapping.json`, { force: true })
  const { factIds, ...shown } = opts
  writeJson(`${localDir}/export-info.json`, { ...shown, ...(factIds ? { factCount: factIds.length } : {}), pseudonymized: pseudo, count: up.length, recorded: recorded.length,
    byKind: index.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] ?? 0) + 1 }), {}) })
  console.log(`내보냄 ${up.length}개 요청(기록 ${recorded.length}) · 모델 ${models.join(', ')} · 가명 ${pseudo ? '처리함' : '안 함'}`)
  console.log(`올릴 폴더: ${upDir}`)
  console.log(`로컬 전용: ${localDir} (올리지 않는다)`)
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main()
