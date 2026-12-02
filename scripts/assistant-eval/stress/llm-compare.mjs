// LLM 중심 경로 비교 실행기(2026-12-02). 같은 평가 스크립트를 규칙 경로(기존 결과)와 LLM 경로(모델별)로 돌려 비교한다.
// 사용: node with-demo-auth.mjs llm-compare.mjs <라벨> <모델...>  예: llm-compare.mjs llmexp-20261202 qwen2.5:1.5b qwen2.5:3b
// 규칙 경로 기준: RULE_BASE(기본 results/fix-compound-20261202)의 회귀 묶음 결과.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const [label = 'llmexp-20261202', ...models] = process.argv.slice(2)
const dir = `results/${label}`
mkdirSync(dir, { recursive: true })
const suites = [['requirement', 'requirement-cases.mjs'], ['negation', 'negation-cases.mjs'], ['holdout', 'holdout-cases.mjs'], ['extra', 'llm-extra-cases.mjs']]
const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
// 문항별 판정(정답/되묻기/오답·확답 여부)
const outcomes = (name, data) => {
  const map = new Map()
  if (!data) return map
  if (name === 'negation' || name === 'holdout') for (const r of data.rows) map.set(r.id, { q: r.q, ok: r.verdict === 'correct', verdict: r.verdict, wrongConfident: r.verdict === 'wrong' && r.verified })
  else for (const r of data.results) map.set(r.id, { q: r.q, ok: r.pass, verdict: r.pass ? 'correct' : 'wrong', wrongConfident: Boolean(r.falseVerified || r.wrongConfident), repaired: (r.repairCodes ?? []).length > 0 })
  return map
}
// 규칙 경로 기준: 같은 날 회귀 묶음 결과(복합 질문 차단·정규식 수정 반영 뒤). RULE_BASE로 바꿀 수 있다.
const ruleBase = process.env.RULE_BASE ?? 'results/fix-compound-20261202'
const ruleData = { requirement: read(`${ruleBase}/requirement.json`), negation: read(`${ruleBase}/negation.json`),
  holdout: read(`${ruleBase}/holdout.json`), extra: read(`${ruleBase}/extra.json`) }
const report = { label, at: new Date().toISOString(), models: {} }
for (const model of models) {
  const tag = model.replace(/[^a-z0-9.]+/giu, '-')
  const log = `${dir}/${tag}-metrics.jsonl`
  if (existsSync(log)) rmSync(log)
  const env = { ...process.env, STRESS_ENGINE: `llm:${model}`, STRESS_ENGINE_LOG: log, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=./engine-preload.mjs`.trim() }
  const m = { suites: {}, better: [], worse: [] }
  for (const [name, script] of suites) {
    const file = `${dir}/${tag}-${name}.json`
    spawnSync(process.execPath, [script, file], { encoding: 'utf8', env, maxBuffer: 1 << 26 })
    const llm = outcomes(name, read(file)), rule = outcomes(name, ruleData[name])
    const items = [...llm.values()]
    m.suites[name] = { correct: items.filter(x => x.ok).length, total: items.length, wrongConfident: items.filter(x => x.wrongConfident).length,
      rule: { correct: [...rule.values()].filter(x => x.ok).length, total: rule.size } }
    for (const [id, x] of llm) {
      const r = rule.get(id)
      if (r && x.ok && !r.ok) m.better.push(`${name} ${id} ${x.q}`)
      if (r && !x.ok && r.ok) m.worse.push(`${name} ${id} ${x.q} (${x.verdict})`)
    }
  }
  const metrics = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const llmRows = metrics.filter(x => String(x.engine ?? '').startsWith('llm-experiment'))
  const ms = llmRows.map(x => x.ms).sort((a, b) => a - b)
  const repairedLlm = suites.slice(0, 1).flatMap(([name]) => [...outcomes(name, read(`${dir}/${tag}-${name}.json`)).values()]).filter(x => x.repaired).length
  m.requests = llmRows.length
  m.llmCallsPerQuestion = llmRows.length ? +(llmRows.reduce((s, x) => s + x.calls, 0) / llmRows.length).toFixed(2) : null
  m.formatErrorRate = llmRows.length ? +(llmRows.filter(x => x.formatErrors > 0).length / llmRows.length).toFixed(3) : null
  m.answerNumberMismatchRate = llmRows.length ? +(llmRows.filter(x => x.numberMismatch > 0).length / llmRows.length).toFixed(3) : null
  m.repairedInRequirement = repairedLlm
  m.latencyMs = { p50: ms[ms.length >> 1] ?? null, max: ms.at(-1) ?? null }
  report.models[model] = m
  writeFileSync(`${dir}/llm-compare.json`, JSON.stringify(report, null, 1))
  console.log(model, JSON.stringify({ suites: m.suites, calls: m.llmCallsPerQuestion, format: m.formatErrorRate, mismatch: m.answerNumberMismatchRate, latency: m.latencyMs, better: m.better.length, worse: m.worse.length }))
}
