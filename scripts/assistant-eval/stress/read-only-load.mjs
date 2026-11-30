import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { sql } from './sql.mjs'

const output = process.argv[2]
assert.ok(output && process.env.STRESS_PASSWORD, 'Missing output path or demo fixture')
const root = 'http://127.0.0.1:18160/api/team/'
const total = sql("SELECT COUNT(*) AS n FROM team_work w JOIN teams t ON t.id=w.team_id WHERE REPLACE(t.name,' ','')=N'솔루션개발2팀' AND w.personal_owner_id IS NULL AND w.status<>'DONE'")[0].n
assert.ok(total > 0, 'Insufficient demo fixtures')

function post(path, body, cookie) {
  return fetch(root + path, {
    method: 'POST', headers: { Origin: 'http://localhost:15174', 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  })
}

const login = await post('auth/login', { email: 'ceo@example.test', password: process.env.STRESS_PASSWORD })
assert.ok(login.ok, `Login HTTP ${login.status}`)
const cookie = login.headers.get('set-cookie').split(';')[0]
const resourceSamples = []
function sampleResources() {
  const stats = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}', 'dev-backend', 'dev-ai', 'dev-ollama'], { encoding: 'utf8', timeout: 15000 })
  resourceSamples.push(stats.trim().split(/\r?\n/u))
  const available = execFileSync('docker', ['exec', 'dev-backend', 'awk', '/^MemAvailable:/ {print $2}', '/proc/meminfo'], { encoding: 'utf8', timeout: 5000 })
  return Number(available.trim()) >= 512 * 1024
}

const phases = []
for (const [label, count, concurrency] of [['serial', 100, 1], ['concurrent', 12, 2]]) {
  const samples = []
  let stoppedForMemory = false
  for (let i = 0; i < count; i += concurrency) {
    if (i % 10 === 0 && !sampleResources()) { stoppedForMemory = true; break }
    await Promise.all(Array.from({ length: concurrency }, async () => {
      const start = performance.now()
      try {
        const response = await post('assistant', { question: '솔루션개발 2팀 미완료 업무 몇 건이야?' }, cookie)
        const data = await response.json()
        samples.push({ ms: Math.round(performance.now() - start), status: response.status,
          correct: response.ok && data.workSummary?.total === total && Array.isArray(data.sources) && !data.clarification,
          engine: response.headers.get('x-assistant-engine') })
      } catch (error) {
        samples.push({ ms: Math.round(performance.now() - start), error: error.name, correct: false })
      }
    }))
  }
  const latencies = samples.map(s => s.ms).sort((a, b) => a - b)
  const percentile = p => latencies[Math.ceil(latencies.length * p) - 1] ?? null
  phases.push({ label, planned: count, concurrency, stoppedForMemory, executed: samples.length,
    correct: samples.filter(s => s.correct).length, httpOK: samples.filter(s => s.status === 200).length,
    p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), samples })
  if (stoppedForMemory) break
}
sampleResources()
writeFileSync(output, JSON.stringify({ phases, resourceSamples }, null, 2))
console.log(JSON.stringify(phases.map(({ samples, ...summary }) => summary)))
