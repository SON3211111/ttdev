// Runs a stress script with the demo password read in-process (never printed).
// Usage: node with-demo-auth.mjs <script.mjs> [args...]
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const seed = readFileSync(new URL('../../../scripts/seed-demo.mjs', import.meta.url), 'utf8')
const password = seed.match(/await hashPassword\(['"]([^'"]+)['"]\)/u)?.[1]
if (!password) { console.error('demo password not found'); process.exit(2) }
const [script, ...args] = process.argv.slice(2)
const r = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: { ...process.env, STRESS_PASSWORD: password } })
process.exit(r.status ?? 1)
