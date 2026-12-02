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
  ['agent', 'agent-cases.mjs'], ['negation', 'negation-cases.mjs'], ['holdout', 'holdout-cases.mjs'], ['role', 'role-cases.mjs'],
  // 업무+회의 복합(H01 유형)·생략형 후속(2026-12-02 추가). ‘틀린 확답 0’은 이 문항까지 포함해 보고한다.
  ['extra', 'llm-extra-cases.mjs'],
  // 로드맵 2단계 마무리: 직접 작성한 같은 구조 문장(불필요한 확인·업체·범위·형식)
  ['stage2', 'stage2-cases.mjs'],
  // 로드맵 3단계: 결과 집합 서버 보관(같은 집합 대조·확인 질문 뒤·파생 답·로그아웃·24시간·권한 변경·10턴·대화 종료)
  ['store', 'result-store-cases.mjs'],
  // 로드맵 4단계: 하위 요청 명세(독립·순차·조건부·실행+조회)
  ['stage4', 'stage4-cases.mjs'],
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

// ── 이전 대비 바뀐 문항 목록(2026-12-02): 합계가 같아도 구성이 바뀔 수 있다(h02 사례). ──
// 비교 대상: 인자 --prev <라벨>, 없으면 results/ 아래 engine-regression.json이 있는 다른 라벨 중 가장 최근 것.
import { readdirSync, statSync } from 'node:fs'
const prevArg = process.argv.indexOf('--prev')
const prevLabel = prevArg > 0 ? process.argv[prevArg + 1] : readdirSync('results').filter(name => name !== label)
  .filter(name => { try { return statSync(`results/${name}/engine-regression.json`).isFile() } catch { return false } })
  .sort((a, b) => statSync(`results/${b}/engine-regression.json`).mtimeMs - statSync(`results/${a}/engine-regression.json`).mtimeMs)[0]
// 문항별 판정: 정답(correct)·되묻기/솔직(honest)·오답(wrong)·확답 오답(wrongVerified) 등 평가마다 쓰는 값을 한 줄 상태로 만든다.
const outcomes = (name, base) => {
  let data
  try { data = JSON.parse(readFileSync(`results/${base}/${name}.json`, 'utf8')) } catch { return new Map() }
  const map = new Map()
  if (name === 'negation' || name === 'holdout') for (const r of data.rows ?? []) map.set(r.id, r.verdict + (r.verdict === 'wrong' && r.verified ? '(확답)' : ''))
  else if (name === 'verifier') for (const r of data.results ?? []) map.set(r.id, `정상:${r.normal?.outcome}/결함:${r.faulted?.outcome}`)
  else if (name === 'context') for (const s of data.results ?? []) (s.turns ?? []).forEach((t, i) => map.set(`${s.id}#${i + 1}`, t.pass ? 'pass' : `fail(${(t.fails ?? []).join('; ').slice(0, 60)})`))
  else for (const r of data.results ?? []) map.set(r.id, r.pass ? 'pass' : `fail(${(r.fails ?? []).join('; ').slice(0, 60)})`)
  return map
}
const changes = []
if (prevLabel) for (const [name] of suites) {
  const before = outcomes(name, prevLabel), after = outcomes(name, label)
  for (const id of new Set([...before.keys(), ...after.keys()])) if (before.get(id) !== after.get(id)) changes.push({ suite: name, id, before: before.get(id) ?? '(없음)', after: after.get(id) ?? '(없음)' })
}
summary.changes = { prev: prevLabel ?? null, list: changes }
writeFileSync(`${dir}/engine-regression.json`, JSON.stringify(summary, null, 1))
console.log(`changes vs ${prevLabel ?? '-'}: ${changes.length}건`)
for (const c of changes) console.log(`  ${c.suite} ${c.id}: ${c.before} → ${c.after}`)
