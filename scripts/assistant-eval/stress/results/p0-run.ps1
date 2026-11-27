param([string]$Label,[int]$EvalPort,[int]$StressPort)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new()
$root = Resolve-Path (Join-Path $PSScriptRoot '../../../..')
$sessionScript = @'
import { database, query } from './db/db.mjs'
import { issueToken, tokenHash } from './team/team-auth.mjs'
if (process.env.SQLSERVER_DATABASE !== 'ttech_rag_eval') throw new Error('Wrong evaluation database')
const db = await database()
try {
  for (const email of ['admin@eval.test', 'd1member@eval.test']) {
    const [account] = await query(db,'SELECT id FROM team_users WHERE email=@email AND is_active=1',{email})
    if (!account) throw new Error('Missing evaluation fixture')
    const token = issueToken()
    await query(db,'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(hour,2,SYSUTCDATETIME()))',{hash:tokenHash(token),id:account.id})
    console.log('ttech_session='+token)
  }
} finally { await db.close() }
'@
$sessions = @($sessionScript | docker exec -i ttech-rag-eval-backend node --input-type=module)
if ($LASTEXITCODE -ne 0 -or $sessions.Count -ne 2) { throw 'Could not prepare isolated evaluation sessions' }
$env:EVAL_ADMIN_COOKIE = $sessions[0]
$env:EVAL_MEMBER_COOKIE = $sessions[1]
$seed = Get-Content -Raw (Join-Path $root 'scripts/seed-demo.mjs')
$env:STRESS_PASSWORD = [regex]::Match($seed, "hashPassword\('([^']+)'\)").Groups[1].Value
if (!$env:STRESS_PASSWORD) { throw 'Missing demo fixture credential' }
$env:EVAL_URL = "http://127.0.0.1:$EvalPort"
$env:STRESS_URL = "http://127.0.0.1:$StressPort"
$env:STRESS_TODAY = '2026-11-26'
Set-Location (Join-Path $root 'scripts/assistant-eval/stress')
node suite.mjs --label $Label
exit $LASTEXITCODE
