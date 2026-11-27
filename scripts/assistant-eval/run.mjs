// AI 비서 원문 검색 평가: 격리 평가 서버에 평가 질문을 보내고, 돌아온 원문을 정답과 비교합니다.
// 사용: EVAL_URL=http://127.0.0.1:18170 EVAL_PASSWORD=... node scripts/assistant-eval/run.mjs routes.json [결과.json]
import { readFile, writeFile } from 'node:fs/promises'

const base = process.env.EVAL_URL
if (!base || !/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base)) throw new Error('Use an isolated local evaluation server.')
const [routesFile, outFile] = process.argv.slice(2)
const routes = JSON.parse(await readFile(routesFile, 'utf8'))
const { cases } = JSON.parse(await readFile(new URL('./cases.json', import.meta.url), 'utf8'))
const keyOf = Object.fromEntries(Object.entries(routes).map(([key, route]) => [route, key]))

async function login(email) {
  const response = await fetch(base + '/api/team/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: process.env.EVAL_PASSWORD }),
  })
  if (!response.ok) throw new Error('Login failed ' + email + ' HTTP ' + response.status)
  return response.headers.get('set-cookie').split(';')[0]
}
const cookies = { admin: await login('admin@eval.test'), d1member: await login('d1member@eval.test') }

const results = []
for (const item of cases) {
  const began = performance.now()
  const response = await fetch(base + '/api/team/assistant', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookies[item.viewer ?? 'admin'] },
    body: JSON.stringify({ question: item.question }),
  })
  const data = await response.json()
  const returned = (data.sources ?? []).slice(0, 5).map(source => keyOf[source.route] ?? source.route)
  const relevant = new Set([...item.expected, ...item.acceptable])
  const found = item.expected.filter(key => returned.includes(key))
  const noise = returned.filter(key => !relevant.has(key))
  const clarified = Boolean(data.clarification)
  const abstain = !item.expected.length
  results.push({
    id: item.id, question: item.question, mode: response.headers.get('x-assistant-mode'), outcome: response.headers.get('x-assistant-outcome'), score: response.headers.get('x-assistant-score'),
    ms: Math.round(performance.now() - began), returned, expected: item.expected, noise, clarified,
    hit1: abstain ? null : item.expected.includes(returned[0]),
    recall: abstain ? null : found.length / item.expected.length,
    pass: abstain ? returned.length === 0 : found.length === item.expected.length && noise.length === 0,
  })
}

const answerable = results.filter(result => result.recall != null)
const abstaining = results.filter(result => result.recall == null)
const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
const percent = value => (value * 100).toFixed(1) + '%'
const withSources = results.filter(result => result.returned.length)
const summary = {
  cases: results.length,
  pass: percent(average(results.map(result => Number(result.pass)))),
  hit1: percent(average(answerable.map(result => Number(result.hit1)))),
  recall: percent(average(answerable.map(result => result.recall))),
  noiseRate: percent(withSources.reduce((sum, result) => sum + result.noise.length, 0) / Math.max(1, withSources.reduce((sum, result) => sum + result.returned.length, 0))),
  cleanAbstain: `${abstaining.filter(result => result.pass).length}/${abstaining.length}`,
  medianMs: [...results.map(result => result.ms)].sort((a, b) => a - b)[Math.floor(results.length / 2)],
}
for (const result of results) {
  const mark = result.pass ? 'PASS' : 'FAIL'
  console.log(`${mark} ${result.id.padEnd(24)} ${String(result.mode).padEnd(10)} ${String(result.ms).padStart(5)}ms ${String(result.score ?? '-').padStart(6)}  got=[${result.returned.join(',')}]${result.noise.length ? ' noise=' + result.noise.length : ''}`)
}
console.log(JSON.stringify(summary))
if (outFile) await writeFile(outFile, JSON.stringify({ summary, results }, null, 2))
