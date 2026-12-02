// 엔진 로드맵 회귀 묶음(2026-12-02~). AI_DOCS/10 단계별 평가를 한 번에 실행하고 요약을 남긴다.
// 사용: node with-demo-auth.mjs engine-regression.mjs [라벨]
// 결과: results/<라벨>/{requirement,verifier,context,scope,agent,negation,holdout}.json, engine-regression.json
// 주 지표는 holdout 36문항(문장은 수정 근거로 쓰지 않는다)이다. 부정 20문항을 함께 기록한다.
// 실패 기준: 각 평가의 틀린 결과 검산 표시(falseVerified·wrongVerified) 증가는 summary에 그대로 남긴다(판정은 사람이 기준선과 비교).
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const label = process.argv[2] ?? `engine-${new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)}`
const dir = `results/${label}`
mkdirSync(dir, { recursive: true })
const suites = [
  ['requirement', 'requirement-cases.mjs'], ['verifier', 'verifier-cases.mjs'], ['context', 'context-cases.mjs'], ['scope', 'scope-cases.mjs'],
  ['agent', 'agent-cases.mjs'], ['negation', 'negation-cases.mjs'], ['holdout', 'holdout-cases.mjs'],
]
const summary = { label, at: new Date().toISOString() }
for (const [name, script] of suites) {
  const r = spawnSync(process.execPath, [script, `${dir}/${name}.json`], { encoding: 'utf8', env: process.env, maxBuffer: 1 << 26 })
  const last = String(r.stdout ?? '').trim().split('\n').at(-1)
  try { summary[name] = JSON.parse(last) } catch { summary[name] = { error: `exit ${r.status}`, tail: last?.slice(0, 200) } }
  console.log(name, JSON.stringify(summary[name]).slice(0, 400))
}
writeFileSync(`${dir}/engine-regression.json`, JSON.stringify(summary, null, 1))
