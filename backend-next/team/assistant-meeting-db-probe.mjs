// Run on host from backend-next: node team/assistant-meeting-db-probe.mjs
// No files copied to Docker, no application DB initialization, no writes.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const asModule = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64')
const plan = asModule(readFileSync(new URL('./assistant-query-plan.mjs', import.meta.url), 'utf8'))
const source = readFileSync(new URL('./assistant-meeting-tools.mjs', import.meta.url), 'utf8')
const dependency = "'./assistant-query-plan.mjs'"
if (source.split(dependency).length !== 2) throw new Error('Unexpected meeting tool dependency; review before running')
const tool = asModule(source.replace(dependency, JSON.stringify(plan)))
const worker = `const TOOL_URL = ${JSON.stringify(tool)};\n` + String.raw`
const env = process.env
if (env.SQLSERVER_DATABASE !== 'ttech_demo' || env.SQLSERVER_HOST !== 'sqlserver' || env.SQLSERVER_AUTO_MIGRATE !== 'false') {
  console.error('STOP: expected demo DB, sqlserver host and AUTO_MIGRATE=false'); process.exit(1)
}
if (!env.SQLSERVER_USER || !env.SQLSERVER_PASSWORD) { console.error('STOP: missing SQL configuration'); process.exit(1) }
const { default: sql } = await import('mssql').catch(() => { console.error('STOP: mssql driver unavailable in demo container /app'); process.exit(1) })
const { createMeetingTools } = await import(TOOL_URL)
const { default: assert } = await import('node:assert/strict')
let pool
const results = []
// Match the existing db/db.mjs query parameter types, without importing its initializer.
const query = async (source, statement, params = {}) => {
  if (!/^\s*SELECT\b/iu.test(statement) || /;|\b(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|EXEC|TRUNCATE|INTO)\b/iu.test(statement)) throw new Error('Non-read-only statement blocked')
  const request = source.request()
  for (const [name,value] of Object.entries(params)) {
    const type = Buffer.isBuffer(value) ? sql.VarBinary(sql.MAX) : typeof value === 'number' ? sql.BigInt : sql.NVarChar(sql.MAX)
    request.input(name,type,value)
  }
  return (await request.query(statement)).recordset
}
const execute = createMeetingTools({ query, canViewAll: user => !!user.isAdmin })
const run = async (name, fn) => {
  try { await fn(); results.push({name,pass:true}); console.log('PASS '+name) }
  catch(error) { results.push({name,pass:false,code:error.code??error.name}); console.log('FAIL '+name+' ['+(error.code??error.name)+']') }
}
try {
  pool = await new sql.ConnectionPool({server:'sqlserver',database:'ttech_demo',user:env.SQLSERVER_USER,password:env.SQLSERVER_PASSWORD,
    port:1433,options:{encrypt:true,trustServerCertificate:env.SQLSERVER_TRUST_CERTIFICATE==='true'},connectionTimeout:10000,requestTimeout:15000,pool:{max:2,min:0}}).connect()
  const [identity] = await query(pool,'SELECT DB_NAME() AS dbName')
  assert.equal(identity.dbName,'ttech_demo','wrong database')
  console.log('DATABASE: ttech_demo (SELECT only)')
  // Actual active accounts, no session creation, no names or credentials printed.
  const users = await query(pool,'SELECT id,is_admin AS isAdmin,COALESCE(managed_team_id,team_id) AS teamId FROM team_users WHERE is_active=1 ORDER BY id')
  const teams = await query(pool,'SELECT id,name FROM teams ORDER BY id')
  const teamById = new Map(teams.map(t=>[t.id,t]))
  const admin = users.find(u=>!!u.isAdmin)
  const member = users.find(u=>!u.isAdmin && teamById.has(u.teamId) && teams.some(t=>t.id!==u.teamId))
  assert.ok(admin && member,'Required active admin/member fixtures missing')
  const own = teamById.get(member.teamId), other = teams.find(t=>t.id!==own.id)
  // Independent oracle: raw data, all filtering/counting in JS; do not reuse tool SQL.
  const raw = await query(pool,'SELECT team_id AS teamId,kind AS meetingKind,CONVERT(char(10),meeting_date,23) AS meetingDate,approval_status AS approvalStatus FROM team_meetings')
  assert.ok(raw.length,'Demo meeting fixture is empty')
  assert.ok(raw.every(r=>teamById.has(r.teamId)),'Orphan meeting team')
  const period = {start:'2026-11-01',end:'2026-11-30',field:'meeting'}
  const status = {draft:'DRAFT',pending:'PENDING',approved:'APPROVED'}
  const makePlan = (domain,intent,scope='authorized',filters={},sort=null)=>({version:1,domain,intent,scope,filters,sort})
  const expected = (viewer,scope,f={})=>raw.filter(r=>(viewer.isAdmin || r.teamId===viewer.teamId) && (scope!=='team' || r.teamId===(f.team==='우리팀'?viewer.teamId:teams.find(t=>t.name===f.team)?.id)) && (!f.meetingKind || r.meetingKind===f.meetingKind) && (!f.approvalStatus || r.approvalStatus===status[f.approvalStatus]) && (!f.period?.start || r.meetingDate>=f.period.start) && (!f.period?.end || r.meetingDate<=f.period.end))
  const count = async(name,viewer,domain,scope,filters={})=>run(name,async()=>{
    const out=await execute(pool,viewer,domain==='approval'?'count_approvals':'count_meetings',makePlan(domain,'count',scope,filters))
    assert.equal(out.total,expected(viewer,scope,filters).length)
  })
  const list = async(name,viewer,domain,scope,filters={},direction='desc')=>run(name,async()=>{
    const out=await execute(pool,viewer,domain==='approval'?'get_approvals':'get_meetings',makePlan(domain,'list',scope,filters,{field:'meeting',direction}))
    const exp=expected(viewer,scope,filters).sort((a,b)=>(a.meetingDate<b.meetingDate?-1:a.meetingDate>b.meetingDate?1:0)*(direction==='asc'?1:-1)||a.teamId-b.teamId||(a.meetingKind<b.meetingKind?-1:a.meetingKind>b.meetingKind?1:0))
    const pick=r=>({teamId:r.teamId,meetingKind:r.meetingKind,meetingDate:r.meetingDate,approvalStatus:r.approvalStatus})
    assert.deepEqual(out.items.map(pick),exp.slice(0,100).map(pick))
    assert.equal(out.returned,Math.min(exp.length,100));assert.equal(out.truncated,exp.length>100)
  })
  console.log('Fixture: meetings='+raw.length+', teams='+teams.length)
  await count('admin company count',admin,'meeting','company')
  await count('member authorized count',member,'meeting','authorized')
  await count('member own-team count',member,'meeting','team',{team:'우리팀'})
  await count('admin specific team count',admin,'meeting','team',{team:other.name})
  await count('November inclusive count',admin,'meeting','company',{period})
  await count('daily meeting count',admin,'meeting','company',{meetingKind:'daily'})
  for (const approvalStatus of Object.keys(status)) await count(approvalStatus+' approval count',admin,'approval','company',{approvalStatus})
  await count('member pending approvals',member,'approval','authorized',{approvalStatus:'pending'})
  await list('admin list cap and order',admin,'meeting','company')
  await list('member own-team list ascending',member,'meeting','team',{team:'우리팀'},'asc')
  await list('member pending list',member,'approval','authorized',{approvalStatus:'pending'})
  const occupied=new Set(raw.map(r=>r.meetingDate));let zero='2099-01-01';
  if(occupied.has(zero)) throw new Error('Zero-fixture date occupied; review before rerun')
  await count('empty result',admin,'meeting','company',{period:{start:zero,end:zero,field:'meeting'}})
  await run('member company denied',()=>assert.rejects(execute(pool,member,'count_meetings',makePlan('meeting','count','company')),e=>e.code==='FORBIDDEN_SCOPE'))
  await run('member other team denied',()=>assert.rejects(execute(pool,member,'get_meetings',makePlan('meeting','list','team',{team:other.name})),e=>['TEAM_UNRESOLVED','FORBIDDEN_SCOPE'].includes(e.code)))
  await run('approval missing status denied',()=>assert.rejects(execute(pool,admin,'count_approvals',makePlan('approval','count','company')),e=>e.code==='REQUIRED_STATUS'))
  await run('untrusted SQL filter rejected',()=>assert.rejects(execute(pool,admin,'count_meetings',makePlan('meeting','count','company',{sql:'SELECT 1'})),e=>e.name==='QueryPlanError'))
  console.log(JSON.stringify({total:results.length,pass:results.filter(r=>r.pass).length,fail:results.filter(r=>!r.pass).length,results},null,2))
  if(results.some(r=>!r.pass)) process.exitCode=1
} catch(error) { console.error('PROBE STOP: '+(error.code??error.name)+' (check demo config, schema, fixtures or driver; credentials not printed)');process.exitCode=1 }
finally { if(pool) await pool.close() }
`
const result=spawnSync('docker',['exec','-i','-w','/app','ttech-demo-backend','node','--input-type=module'],{input:worker,encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024,windowsHide:true})
if(result.stdout) process.stdout.write(result.stdout)
// Do not print unfiltered driver errors, which may contain connection details.
if(result.stderr) for(const line of result.stderr.split(/\r?\n/)) if(/^(STOP:|PROBE STOP:)/.test(line)) console.error(line)
if(result.error || result.status!==0){console.error('Demo probe did not complete successfully. Docker exit:',result.status??result.error?.code??'unknown');process.exitCode=1}
