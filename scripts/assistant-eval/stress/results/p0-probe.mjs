import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { verifiedCitations, conflictingDecisions } from '../../../../backend-next/team/assistant-evidence.mjs'

const base = new URL('./p0-comparison/', import.meta.url)
const results = JSON.parse(readFileSync(new URL('before-110.json', base), 'utf8')).results
const samples = results.filter(({ response: { sources, mode } }) => mode === 'rag' && sources.length >= 2
  && sources.every(source => source.route.startsWith('team-reports')))
const probes = (samples.length ? samples : results.filter(r => r.response.sources.some(s => s.route.startsWith('team-reports')))).slice(0, 3)
const checked = []
for (const item of probes) {
  const routes = item.response.sources.filter(source => source.route.startsWith('team-reports')).slice(0, 3).map(source => source.route)
  const dbRead = `
import { database, query } from './p0-eval/db/db.mjs'
import { assistantSourceRows } from './p0-eval/team/team-assistant.mjs'
if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw Error('Wrong evaluation DB')
process.env.SQLSERVER_AUTO_MIGRATE='false'
const db = await database()
try {
  const rows = await query(db, 'SELECT v.route,v.title,v.context,v.[date],v.excerpt,v.approvalStatus FROM ' +
    assistantSourceRows + ' v WHERE v.workId IS NULL AND v.route IN (SELECT value FROM OPENJSON(@routes))', { routes: process.argv[1] })
  console.log(JSON.stringify(rows))
} finally { await db.close() }
`
  const rows = JSON.parse(execFileSync('docker', ['exec', '-i', 'ttech-rag-demo-backend', 'node',
    '--input-type=module', '-e', dbRead, JSON.stringify(routes)], { encoding: 'utf8', timeout: 15000 }))
  const sources = routes.map(route => rows.find(row => row.route === route)).filter(Boolean)
  const supplied = sources.map(source => ({ ...source, excerpt: source.excerpt.slice(0, 600) }))
  const start = Date.now()
  let output
  try {
    const command = "import sys,urllib.request; r=urllib.request.Request('http://127.0.0.1:8001/generate',data=sys.stdin.buffer.read(),headers={'Content-Type':'application/json'}); sys.stdout.write(urllib.request.urlopen(r,timeout=45).read().decode())"
    output = JSON.parse(execFileSync('docker', ['exec', '-i', 'ttech-rag-eval-ai', 'python', '-c', command], {
      input: JSON.stringify({ evidence_selection: true, prompt: JSON.stringify({ question: item.question,
        environment: { date: '2026-11-26', timeZone: 'Asia/Seoul' }, sources: supplied }) }), encoding: 'utf8', timeout: 50000,
    }))
  } catch (error) { output = { error: error.code ?? error.name } }
  const citations = verifiedCitations(output.response, supplied, sources)
  checked.push({ id: item.id, question: item.question, model: output.model, ms: Date.now() - start,
    citationsValid: Boolean(citations), conflicting: conflictingDecisions(sources), sources, output })
  writeFileSync(new URL('ollama-probe.json', base), JSON.stringify(checked, null, 2))
}
console.log(JSON.stringify(checked.map(({ id, model, ms, citationsValid, conflicting, output }) => ({
  id, model, ms, citationsValid, conflicting, error: output.error,
}))))
