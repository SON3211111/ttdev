import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [baseline, candidate, out] = process.argv.slice(2)
if (!baseline || !candidate || !out) throw new Error('Usage: compare-p1.mjs BASELINE_DIR CANDIDATE_DIR REPORT')
const read = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
const pct = (count, total) => `${count}/${total} (${(100 * count / total).toFixed(1)}%)`
const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
const failed = (row, dimension) => row.checks.some(check => check.dimension === dimension && !check.ok)

function evaluation(dir) {
  const regression = read(dir, 'after-38.json')
  const { results, summary } = read(dir, 'after-110.json')
  const failures = read(dir, 'after-failures.json')
  if (regression.results.length !== 38 || results.length !== 110) throw new Error('Incomplete evaluations')
  const count = predicate => results.filter(predicate).length
  const severity = pattern => failures.severities.filter(item => pattern.test(item.name)).reduce((sum, item) => sum + item.count, 0)
  return {
    results, regression: regression.results, failures,
    existing: pct(regression.results.filter(row => row.pass).length, 38), pass: pct(count(row => row.pass), 110),
    facts: severity(/^사실/u), zero: severity(/실제 있는 데이터를/u),
    hallucination: count(row => failed(row, 'hallucination')), permission: count(row => failed(row, 'permission')),
    clarify: count(row => row.checks.some(check => !check.ok && check.dimension === 'clarify' && check.detail.startsWith('unnecessary'))),
    apiErrors: count(row => row.response.status !== 200),
    median: summary.latencyMs.p50, p95: p95(results.map(row => row.response.ms)),
    existingMedian: regression.summary.medianMs, existingP95: p95(regression.results.map(row => row.ms)),
  }
}

const before = evaluation(baseline)
const after = evaluation(candidate)
const matching = (a, b) => a.every((row, i) => row.id === b[i].id && row.question === b[i].question)
if (!matching(before.results, after.results) || !matching(before.regression, after.regression)) throw new Error('Question sets differ')
const ms = value => `${value.toLocaleString('en-US')} ms`
const rows = [
  ['기존 38문항 정답률', 'existing'], ['신규 110문항 자동 정답률', 'pass'],
  ['사실 오류', 'facts'], ['잘못된 0건', 'zero'], ['환각', 'hallucination'], ['권한 위반', 'permission'],
  ['불필요한 되묻기', 'clarify'], ['API 오류', 'apiErrors'],
  ['신규 응답시간 중앙값', 'median', ms], ['신규 응답시간 p95', 'p95', ms],
  ['기존 응답시간 중앙값', 'existingMedian', ms], ['기존 응답시간 p95', 'existingP95', ms],
]
const table = rows.map(([label, key, format = String]) => `| ${label} | ${format(before[key])} | ${format(after[key])} |`)
const layerCount = (run, name) => run.failures.layers.find(row => row.name === name)?.count ?? 0
const layers = [...new Set([...after.failures.layers, ...before.failures.layers].map(row => row.name))]
  .map(name => `| ${name} | ${layerCount(before, name)} | ${layerCount(after, name)} |`)
const compact = value => String(value ?? '').replace(/[\r\n]+/gu, ' ').slice(0, 145)
const paired = after.results.map((row, i) => ({ row, prior: before.results[i] }))
const show = ({ row, prior }) => `- ${row.id} “${row.question}”\n  - P0 “${compact(prior.response.answer)}”\n  - P1-1 “${compact(row.response.answer)}”`
const failuresByLayer = new Map()
for (const item of after.failures.groups.flatMap(group => group.cases)) {
  if (!failuresByLayer.has(item.layer)) failuresByLayer.set(item.layer, item.id)
}
const examples = [
  ...paired.filter(({ row, prior }) => row.pass && !prior.pass).slice(0, 2),
  ...paired.filter(({ row, prior }) => !row.pass && prior.pass).slice(0, 2),
  ...[...failuresByLayer.values()].slice(0, 3).map(id => paired.find(({ row }) => row.id === id)),
]

const report = [
  '# AI 비서 P1-1 평가', '', '평가 기준일 2026-11-26 (Asia/Seoul)', '',
  'P0 완료 시점의 공개 평가 결과와 P1-1 결과를 같은 질문 ID와 문장으로 대조했다. 각 평가셋은 이전과 같은 격리 DB, 모델, 평가 스크립트와 채점 기준을 사용했다.', '',
  '| 지표 | P0 | P1-1 |', '|---|---:|---:|', ...table, '',
  '사실 오류와 잘못된 0건은 기존 분석기의 자동 실패 심각도 기준이다. 나머지 오류도 기존 채점기 결과를 사용한다. 별도 전수 의미 채점은 포함하지 않았다.', '',
  '## 실패 유형', '', '| 주원인 | P0 | P1-1 |', '|---|---:|---:|', ...layers, '',
  '## 대표 응답', '', ...examples.map(show), '',
  '## 남은 구조 문제', '',
  '- 명사 어미를 보호하는 현재 규칙이 접속 조사 과도 차단한다. 날짜 안의 슬래시도 복합 연결어 후보가 된다. 두 사례를 단위 테스트의 TODO로 기록했다.',
  '- 팀별 업무 순위의 집계는 내림차순으로 고정되어 있다. 복합 조회의 일부가 권한 거절이나 검증 실패로 빈 결과가 되면 비교 헤더가 그 부분을 0건으로 표시할 수 있다. 이번 검증에서 이 경로를 변경하지 않았다.', '',
  '## 검증과 로그', '',
  '- 백엔드 단위 테스트는 기존 63개와 신규 5개가 통과했다. TODO 2개는 통과 건수에서 제외했다.',
  '- 기존 격리 컨테이너에서 최신 백엔드 및 AI 모듈 해시를 대조했다. 인증을 거쳐 두 기간 비교, 복합 날짜·상태 조회, 타 팀 접근 차단을 실제 SQL로 확인했다.',
  '- 전체 로그와 결과는 scripts/assistant-eval/stress/results/p1-1/에 보관했다. 새 이미지·컨테이너, 홀드아웃, 모델 변경, P1-2·P1-3, 원격 푸시·병합·배포는 진행하지 않았다.', '',
].join('\n')
writeFileSync(out, report)
console.log(JSON.stringify({ before: Object.fromEntries(rows.map(([, key]) => [key, before[key]])),
  after: Object.fromEntries(rows.map(([, key]) => [key, after[key]])) }))
