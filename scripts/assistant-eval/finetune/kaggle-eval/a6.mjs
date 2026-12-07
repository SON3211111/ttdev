// A6 답 쓰기 Kaggle 이관(2026-12-07). bench/a6-exec.mjs(WRITE_MODE=record)가 남긴 답 쓰기 요청 본문을 Kaggle 요청으로 내보내고,
// Kaggle 결과를 a6-exec.mjs 재생용(요청 해시 → 원문) 파일로 되돌린다. 요청 본문은 서버가 실제로 보낸 것 그대로(프롬프트를 다시 만들지 않음).
//   내보내기: node a6.mjs export --label <라벨> <bench/results/a6-*-rec*.json ...> [--no-pseudo]
//   되돌리기: node a6.mjs unpack --label <라벨> --outputs <outputs-<라벨>.jsonl> --out <재생용.json>
// 가명 처리·엔진 고정·H1 금지는 export.mjs와 같은 규칙(lib.mjs). H1 결과 파일은 받지 않는다(최종 평가 전용).
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ENGINE, FINETUNE, LOCAL_ROOT, UPLOAD_ROOT, HERE, arg, buildMapping, pseudonymizeBody, pseudonymizer, readJsonl, requestSha, sha256, writeJson, writeJsonl } from './lib.mjs'
import { loadNames } from './export.mjs'

const REPO = `${FINETUNE}/../../..`
const [cmd, ...args] = process.argv.slice(2)
const label = arg(args, '--label')
if (!label || !/^[\w.-]+$/u.test(label)) { console.error('사용: a6.mjs export|unpack --label <라벨> ...'); process.exit(2) }
const localDir = `${LOCAL_ROOT}/${label}`, upDir = `${UPLOAD_ROOT}/${label}`

if (cmd === 'export') {
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--label')
  if (files.some(f => /a6-H1-/u.test(basename(f)))) { console.error('H1은 최종 평가 전용이다. A6 내보내기에 넣지 않는다.'); process.exit(2) }
  const bodies = new Map() // 원본 해시 → { body, where }
  for (const file of files) for (const row of JSON.parse(readFileSync(file, 'utf8'))) for (const w of row.writes ?? []) {
    if (!w.body) throw new Error(`${file}: 기록 모드(record) 결과가 아니다`)
    if (!bodies.has(w.sha)) bodies.set(w.sha, { body: w.body, where: `${basename(file)}:${row.id}#${row.turn}`, question: row.q })
  }
  const pseudo = !args.includes('--no-pseudo')
  let map = null, p = null
  if (pseudo) {
    const names = loadNames(arg(args, '--names'))
    const { companyAliasesFor } = await import(pathToFileURL(`${REPO}/backend-next/team/assistant-aliases.mjs`).href)
    map = buildMapping(names, companyAliasesFor(names.companies))
    p = pseudonymizer(map)
  }
  const up = [], raw = [], index = [], problems = []
  let n = 0
  for (const [shaOrig, { body, where, question }] of bodies) {
    const id = `a6:${body.model}:${String(++n).padStart(4, '0')}`
    let ub = body
    if (p) {
      const last = String(body.messages.at(-1).content)
      const col = p.collisions(last)
      if (col.length) problems.push({ id, collisions: col })
      ub = pseudonymizeBody(body, p)
      const leak = p.leaks(ub.messages.map(m => m.content).join('\n'))
      if (leak.length) problems.push({ id, leaks: leak })
    }
    const row = b => { const { model, messages, format, options, ...extra } = b; return { id, sha: requestSha(b), job: 'answer', kind: 'answer', model, messages, format: format ?? null, options: options ?? null, extra } }
    up.push(row(ub)); raw.push(row(body))
    index.push({ id, sha: requestSha(ub), shaOrig, where, question, model: body.model })
  }
  if (problems.length) { console.error('가명 처리 실패(내보내지 않음):', JSON.stringify(problems, null, 1)); process.exit(1) }
  const models = [...new Set(up.map(r => r.model))]
  for (const m of models) if (!ENGINE.models[m]) { console.error(`엔진 표에 없는 모델: ${m}`); process.exit(1) }
  rmSync(upDir, { recursive: true, force: true }); mkdirSync(upDir, { recursive: true })
  writeJsonl(`${upDir}/requests.jsonl`, up)
  for (const m of models) if (ENGINE.models[m].modelfile) copyFileSync(`${HERE}/${ENGINE.models[m].modelfile}`, `${upDir}/${ENGINE.models[m].modelfile}`)
  writeJson(`${upDir}/manifest.json`, { label, job: 'answer', created: new Date().toISOString(), count: up.length, models, pseudonymized: pseudo,
    requestsSha: sha256(readFileSync(`${upDir}/requests.jsonl`)), engine: { ...ENGINE, models: Object.fromEntries(models.map(m => [m, ENGINE.models[m]])) } })
  writeJsonl(`${localDir}/index.jsonl`, index)
  writeJsonl(`${localDir}/requests-raw.jsonl`, raw)
  if (map) writeJson(`${localDir}/mapping.json`, map); else rmSync(`${localDir}/mapping.json`, { force: true })
  writeJson(`${localDir}/export-info.json`, { label, job: 'a6-write', files: files.map(f => basename(f)), count: up.length, models, pseudonymized: pseudo })
  console.log(`내보냄 ${up.length}개 답 쓰기 요청 · 모델 ${models.join(', ')} · 가명 ${pseudo ? '처리함' : '안 함'}\n올릴 폴더: ${upDir}\n로컬 전용: ${localDir}`)
} else if (cmd === 'unpack') {
  const outputsFile = arg(args, '--outputs'), out = arg(args, '--out')
  const index = readJsonl(`${localDir}/index.jsonl`)
  let map = null
  try { map = JSON.parse(readFileSync(`${localDir}/mapping.json`, 'utf8')) } catch {}
  const p = map ? pseudonymizer(map) : null
  const byId = new Map(index.map(r => [r.id, r]))
  const result = {}
  let failed = 0
  for (const o of readJsonl(outputsFile)) {
    const row = byId.get(o.id)
    if (!row) throw new Error(`index에 없는 id: ${o.id}`)
    if (o.error) { failed++; continue }
    if (o.sha !== row.sha && o.sha !== row.shaOrig) throw new Error(`요청 해시가 맞지 않는다(${o.id})`)
    const content = o.sha === row.sha && row.sha !== row.shaOrig ? p.backward(o.content) : o.content
    result[row.shaOrig] = { content, ms: Math.round(o.total_duration ? o.total_duration / 1e6 : (o.seconds ?? 0) * 1000) }
  }
  writeJson(out, result)
  console.log(`되돌림 ${Object.keys(result).length}/${index.length} · 실패 ${failed} → ${out}`)
} else { console.error('명령: export | unpack'); process.exit(2) }
