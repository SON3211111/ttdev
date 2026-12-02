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

// 보정(검증기가 조건을 고친 경우) 발생 건수와 종류: 해석기 품질 지표. 정상 경로(결함 주입 없음)만 센다.
import { readFileSync } from 'node:fs'
const rowsOf = name => { try { const d = JSON.parse(readFileSync(`${dir}/${name}.json`, 'utf8')); return d.rows ?? d.results ?? [] } catch { return [] } }
const repairTally = {}
for (const name of ['requirement', 'verifier', 'negation', 'holdout']) {
  const rows = rowsOf(name).map(row => row.normal ?? row)
  const codes = rows.flatMap(row => row.repairCodes ?? [])
  const repaired = rows.filter(row => (row.repairCodes ?? []).length).length
  repairTally[name] = { questions: rows.length, repaired, rate: rows.length ? +(repaired / rows.length).toFixed(3) : null,
    codes: Object.fromEntries([...new Set(codes)].map(code => [code, codes.filter(c => c === code).length])) }
}
summary.repairs = repairTally
writeFileSync(`${dir}/engine-regression.json`, JSON.stringify(summary, null, 1))
console.log('repairs', JSON.stringify(repairTally))

// 확인 표시 분포(정상 경로): 확답(verified·repaired) / 수치 대조만(counted) / 기타. 판독 실패 표시 도입 뒤 확답 비율 변화를 본다.
const labelTally = {}
for (const name of ['requirement', 'verifier', 'negation', 'holdout']) {
  const rows = rowsOf(name).map(row => row.normal ?? row)
  const label = row => row.verification ?? row.vstatus ?? null
  const answered = rows.filter(row => label(row))
  const count = test => answered.filter(row => test(label(row))).length
  labelTally[name] = { questions: rows.length, labelled: answered.length, confident: count(s => ['verified', 'repaired'].includes(s)), counted: count(s => s === 'counted'), other: count(s => !['verified', 'repaired', 'counted'].includes(s)) }
}
summary.labels = labelTally
writeFileSync(`${dir}/engine-regression.json`, JSON.stringify(summary, null, 1))
console.log('labels', JSON.stringify(labelTally))

// 불필요한 보정(2026-12-02): 검증기가 조건을 바꿨는데 보정 전 해석기 계획(verifier:off)도 이미 기대와 맞았던 문항 수. 목표 0.
summary.unnecessaryRepair = Object.fromEntries(['requirement', 'verifier', 'negation', 'holdout'].map(name => [name, summary[name]?.unnecessaryRepair ?? null]))
writeFileSync(`${dir}/engine-regression.json`, JSON.stringify(summary, null, 1))
console.log('unnecessaryRepair', JSON.stringify(summary.unnecessaryRepair))
