// 재사용 품질 검증: 기존 평가셋 회귀 + 신규 평가셋(+ 선택: 비공개 검증셋)을 40개 단위로 실행하고 실패를 묶어 요약합니다.
// 사용: STRESS_URL=http://127.0.0.1:18171 STRESS_PASSWORD=... EVAL_URL=http://127.0.0.1:18170 EVAL_PASSWORD=... \
//       node suite.mjs [--holdout] [--label 이름]
// 결과: results/<label>/{regression-existing,new,holdout}.json, failures.json. 이미 있는 결과 파일은 이어서 실행합니다.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : new Date().toISOString().slice(0, 10)
const dir = `results/${label}`
mkdirSync(dir, { recursive: true })
const node = (script, ...rest) => execFileSync(process.execPath, [script, ...rest], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
const lastLine = text => text.trim().split('\n').at(-1)

if (process.env.EVAL_URL) {
  console.log('기존 평가셋:', lastLine(node('../run.mjs', 'results/eval-routes.json', `${dir}/regression-existing.json`)))
}
// 비공개 검증셋은 저장소 밖(HOLDOUT_SET, 기본 D:/dev-qa-holdout)에 두고 결과도 그 폴더에만 씁니다. 개선 세션에서는 --holdout을 쓰지 않습니다.
const holdoutSet = process.env.HOLDOUT_SET ?? 'D:/dev-qa-holdout/sets/holdout.json'
const holdoutDir = (process.env.HOLDOUT_RESULTS ?? 'D:/dev-qa-holdout/results') + '/' + label
const sets = [['sets/new.json', 'new', dir], ...(args.includes('--holdout') ? [[holdoutSet, 'holdout', holdoutDir]] : [])]
for (const [set, name, outDir] of sets) {
  mkdirSync(outDir, { recursive: true })
  const total = JSON.parse(readFileSync(set, 'utf8')).cases.length
  const out = `${outDir}/${name}.json`
  const doneCount = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).results.length : 0
  for (let start = doneCount; start < total; start += 40) node('run.mjs', set, out, String(start), '40')
  console.log(`${name}:`, JSON.stringify(JSON.parse(readFileSync(out, 'utf8')).summary))
}
// 저장소에는 신규 평가셋 분석만 남기고, 비공개 검증셋 분석은 저장소 밖에 씁니다.
console.log(node('analyze.mjs', `${dir}/new.json`, '--out', `${dir}/failures.json`))
if (args.includes('--holdout')) console.log(node('analyze.mjs', `${holdoutDir}/holdout.json`, '--out', `${holdoutDir}/failures.json`))
