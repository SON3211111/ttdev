import { createInterface } from 'node:readline'
import { database, query } from './db/db.mjs'
import { issueToken, tokenHash, requireUser } from './team/team-auth.mjs'
import { assistant } from './team/team-assistant.mjs'
const name = process.env.SQLSERVER_DATABASE
if (!['ttech_rag_eval', 'ttech_demo'].includes(name)) throw Error('Incorrect evaluation database')
process.env.SQLSERVER_AUTO_MIGRATE = 'false'
process.env.ASSISTANT_QUERY_LOG = 'false'
const db = await database()
const original = fetch
global.fetch = (input, init) => {
  if (init?.body && new URL(input).pathname === '/generate' && JSON.parse(init.body).evidence_selection) {
    return original('http://ttech-rag-eval-ai:8001/generate', init)
  }
  return original(input, init)
}
for await (const line of createInterface({ input: process.stdin })) {
  let response
  try {
    const { path, body, headers, stage } = JSON.parse(line)
    const url = 'http://127.0.0.1:8080' + path
    if (path.endsWith('/auth/login') && name === 'ttech_rag_eval') {
      const { email } = JSON.parse(body)
      if (!['admin@eval.test', 'd1member@eval.test'].includes(email)) throw Error('Incorrect fixture account')
      const [account] = await query(db, 'SELECT id FROM team_users WHERE email=@email AND is_active=1', { email })
      const token = issueToken()
      await query(db, 'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(hour,3,SYSUTCDATETIME()))', { hash: tokenHash(token), id: account.id })
      response = Response.json({}, { headers: { 'set-cookie': 'ttech_session=' + token } })
    } else if (stage === 'after') {
      const request = new Request(url, { method: 'POST', body, headers })
      response = await assistant(db, request, await requireUser(db, request))
    } else {
      response = await original(url, { method: 'POST', body, headers })
    }
  } catch (error) {
    console.error('Evaluation request error', error.code ?? error.name, error.number ?? '')
    response = Response.json({ code: 'EVAL_ERROR' }, { status: 500 })
  }
  process.stdout.write(JSON.stringify({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() }) + '\n')
}
await db.close()
