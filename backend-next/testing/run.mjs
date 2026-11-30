// 시험 모드 실행기: legacy | trained(D, 고정 BGE 벡터) | fallback(C, 임베딩 없음) | record(벡터 미보유 문장 수집)
// 사용: node testing/run.mjs <mode> [--gate] [node --test 인자...]
// --gate: trained 모드에서 testing/trained-baseline.json(알려진 제품 결함)과 비교해 새 실패가 있으면 실패한다.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const [mode = 'legacy', ...rest] = process.argv.slice(2)
const gate = rest.includes('--gate')
const args = rest.filter(arg => arg !== '--gate')
const modes = {
  legacy: { NLU_ENGINE: 'legacy', NLU_TEST_EMBED: 'off' },
  trained: { NLU_ENGINE: 'trained', NLU_TEST_EMBED: 'fixture', NLU_EMBED_TIMEOUT_MS: '8000' },
  fallback: { NLU_ENGINE: 'trained', NLU_TEST_EMBED: 'off', NLU_EMBED_TIMEOUT_MS: '50' },
  record: { NLU_ENGINE: 'trained', NLU_TEST_EMBED: 'record' },
}
if (!modes[mode]) { console.error('mode: ' + Object.keys(modes).join('|')); process.exit(2) }
const env = { ...process.env, ...modes[mode] }
for (const key of ['ASSISTANT_MEETING_COUNT_V1', 'ASSISTANT_MEETING_LIST_V1', 'ASSISTANT_WORK_PLAN_V1', 'ASSISTANT_QUERY_LOG', 'NLU_TRACE_LOG', 'NLU_LLM_ROLES']) delete env[key]
const cwd = new URL('..', import.meta.url)
const node = extra => spawnSync(process.execPath, ['--import', './testing/setup.mjs', '--test', ...extra, ...args], { env, cwd, ...(gate ? { encoding: 'utf8', maxBuffer: 1 << 28 } : { stdio: 'inherit' }) })
if (!gate) process.exit(node([]).status ?? 1)

const r = node(['--test-reporter=tap'])
const failed = [...r.stdout.matchAll(/^not ok \d+ - (.*)$/gmu)].map(m => m[1].trim())
const totals = Object.fromEntries([...r.stdout.matchAll(/^# (tests|pass|fail|skipped|todo) (\d+)$/gmu)].map(m => [m[1], +m[2]]))
const baseline = mode === 'trained' ? JSON.parse(readFileSync(new URL('./trained-baseline.json', import.meta.url), 'utf8')).failures : []
const unexpected = failed.filter(name => !baseline.includes(name))
const fixed = baseline.filter(name => !failed.includes(name))
console.log(JSON.stringify({ mode, ...totals, baseline: baseline.length, unexpected, fixed }, null, 1))
process.exit(unexpected.length ? 1 : 0)
