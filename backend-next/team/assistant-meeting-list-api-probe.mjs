// Host-only: real demo Next API via 18160, independent SELECT oracle via existing container.
// Login/logout create/delete temporary demo sessions; no business data writes.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
const base='http://127.0.0.1:18160'
const container='ttech-demo-backend'
const sessions=[]; const results=[]
const abort = msg => { throw new Error(msg) }
function docker(args, input) {
  const r=spawnSync('docker',args,{input,encoding:'utf8',timeout:45000,maxBuffer:8*1024*1024,windowsHide:true})
  if(r.error || r.status!==0) abort('Docker/oracle failed (details suppressed to protect credentials)')
  return r.stdout.trim()
}
const worker=String.raw`
const e=process.env
if(e.SQLSERVER_HOST!=='sqlserver'||e.SQLSERVER_DATABASE!=='ttech_demo'||e.SQLSERVER_AUTO_MIGRATE!=='false'||e.ASSISTANT_QUERY_LOG!=='false'||e.ASSISTANT_MEETING_COUNT_V1!=='true'||e.ASSISTANT_MEETING_LIST_V1!=='true'||e.TEAM_SECURE_COOKIE==='true')process.exit(2)
const {default:sql}=await import('mssql');let pool
try{
 pool=await new sql.ConnectionPool({server:'sqlserver',database:'ttech_demo',user:e.SQLSERVER_USER,password:e.SQLSERVER_PASSWORD,port:Number(e.SQLSERVER_PORT??1433),options:{encrypt:true,trustServerCertificate:e.SQLSERVER_TRUST_CERTIFICATE==='true'},connectionTimeout:10000,requestTimeout:15000}).connect()
 const get=async q=>(await pool.request().query(q)).recordset
 if((await get('SELECT DB_NAME() AS name'))[0].name!=='ttech_demo')process.exit(3)
 const users=await get('SELECT id,email,is_admin AS isAdmin,COALESCE(managed_team_id,team_id) AS teamId FROM team_users WHERE is_active=1 ORDER BY id')
 const teams=await get('SELECT id,name FROM teams ORDER BY id')
 const rows=await get('SELECT team_id AS teamId,kind AS kind,CONVERT(char(10),meeting_date,23) AS day,approval_status AS status FROM team_meetings ORDER BY team_id,meeting_date,kind,approval_status')
 console.log(JSON.stringify({users,teams,rows}))
}catch{process.exitCode=4}finally{if(pool)await pool.close()}
`
const snapshot=()=>JSON.parse(docker(['exec','-i','-w','/app',container,'node','--input-type=module'],worker))
async function request(path,{cookie,body,timeout=30000}={}){
 const headers={};if(cookie)headers.cookie=cookie;if(body!==undefined)headers['content-type']='application/json'
 return fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(timeout)})
}
async function login(account,password){
 const res=await request('/api/team/auth/login',{body:{email:account.email,password}})
 if(res.status!==200)abort('Demo login failed: HTTP '+res.status+' (check seed password/account)')
 const cookie=res.headers.get('set-cookie')?.match(/(?:^|,\s*)(ttech_session=[a-f0-9]{64})(?:;|$)/i)?.[1]
 if(!cookie)abort('Missing session cookie')
 sessions.push(cookie)
 const {user}=await res.json();if(user?.id!==account.id||!!user.isAdmin!==!!account.isAdmin||(user.teamId??null)!==(account.teamId??null))abort('Login identity mismatch')
 const check=await request('/api/team/auth/session',{cookie});if(!check.ok||(await check.json()).user?.id!==account.id)abort('Session verification failed')
 return cookie
}
const date=d=>d.toISOString().slice(0,10)
const shift=(s,n)=>date(new Date(Date.parse(s+'T00:00:00Z')+n*86400000))
const today=()=>date(new Date(Date.now()+9*3600000))
const month=(y,m)=>[date(new Date(Date.UTC(y,m,1))),date(new Date(Date.UTC(y,m+1,0)))]
const nearest=(arr,p)=>arr.slice().sort((a,b)=>a-b)[Math.ceil(arr.length*p)-1]
let cleanupOk=true,stable=false,unauthOk=false
try{
 if(docker(['inspect','--format','{{.Config.Image}}',container])!=='ttech-demo-backend:p1-a4')abort('Expected p1-a4 demo image')
 const health=await request('/api/health');if(!health.ok||(await health.json()).status!=='ok')abort('Demo health failed')
 const {users,teams,rows}=snapshot()
 if(!rows.length||!teams.length)abort('Demo fixture empty')
 const accounts=new Set(readFileSync(new URL('../../docs/DEMO_ACCOUNTS.md',import.meta.url),'utf8').match(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g)?.map(x=>x.toLowerCase())??[])
 const eligible=users.filter(u=>accounts.has(u.email.toLowerCase()))
 const support=teams.find(t=>t.name.replace(/\s/g,'')==='경영지원팀')
 const admin=eligible.find(u=>u.isAdmin)
 const member=eligible.find(u=>!u.isAdmin&&u.teamId!=null&&u.teamId!==support?.id)
 if(!support||!admin||!member)abort('Required documented demo accounts/teams missing')
 const seed=readFileSync(new URL('../../scripts/seed-demo.mjs',import.meta.url),'utf8')
 const password=seed.match(/hashPassword\('([^']+)'\)/)?.[1]
 if(!password)abort('Demo seed password pattern not found; do not print credentials')
 const t=today(), dt=new Date(t+'T00:00:00Z'),y=dt.getUTCFullYear(),m=dt.getUTCMonth(),mon=shift(t,-((dt.getUTCDay()+6)%7))
 const thisMonth=month(y,m),lastMonth=month(y,m-1),week=[mon,shift(mon,6)],lastMarch=month(y-1,2)
 const zero='2099-01-01'
 if(rows.some(r=>r.day===zero))abort('Zero fixture is occupied')
 console.log(`DATABASE: ttech_demo | meetings=${rows.length} teams=${teams.length} | today=${t}`)
 const unauth=await request('/api/team/assistant',{body:{question:'전사 회의 건수'}});unauthOk=unauth.status===401;if(!unauthOk)abort('Unauthenticated access not denied')
 const a=await login(admin,password), b=await login(member,password)
 console.log('AUTH: admin/member sessions verified; unauthenticated 401')
 const cases=[]
 const add=(who,q,f={})=>cases.push({who,q,f,type:'count'})
 const special=(who,q,type,intent)=>cases.push({who,q,type,intent})
 add('admin','전사 회의 건수',{scope:'company'})
 add('admin','회의 몇건있어')
 add('admin','이번 달 회의 건수',{range:thisMonth})
 add('admin','작년 3월 회의 몇 건',{range:lastMarch})
 add('admin','오늘 일일회의 몇 건',{range:[t,t],kind:'daily'})
 add('admin','이번 주 승인 완료 회의 몇 건',{range:week,status:'APPROVED'})
 add('admin','전사 승인 완료 건수',{scope:'company',status:'APPROVED'})
 add('admin','결재 대기 몇 건',{status:'PENDING'})
 add('admin','초안 결재 건수',{status:'DRAFT'})
 add('admin','경영지원팀 회의 건수',{team:support.id,teamLabel:'경영지원팀'})
 add('admin','경영지원팀 결재 대기 건수',{team:support.id,teamLabel:'경영지원팀',status:'PENDING'})
 add('admin','지난 달 주간회의 건수 알려줘',{range:lastMonth,kind:'weekly'})
 add('admin',`${t} 회의 몇 건`,{range:[t,t]})
 add('admin',`${zero} 회의 몇 건`,{range:[zero,zero]})
 add('member','회의 건수')
 add('member','이번 달 우리 팀 회의 몇 건이야?',{team:member.teamId,teamLabel:'우리팀',range:thisMonth})
 add('member','우리팀 초안 결재 건수',{team:member.teamId,teamLabel:'우리팀',status:'DRAFT'})
 add('member','결재 대기 중인 회의록 몇 건',{status:'PENDING'})
 add('member','우리팀 승인 완료 건수',{team:member.teamId,teamLabel:'우리팀',status:'APPROVED'})
 add('member','어제 회의 건수',{range:[shift(t,-1),shift(t,-1)]})
 special('member','전사 회의 건수','permission','count_meetings')
 special('member','경영지원팀 회의 건수','permission','count_meetings')
 special('member','전사 승인 완료 건수','permission','count_approvals')
 special('admin','결재 건수','clarify','approval_count_clarify')
 special('admin','13월 회의 몇 건','clarify','meeting_count_clarify')
 special('admin','2026년 2월 30일 회의 몇 건','clarify','meeting_count_clarify')
 special('admin','오늘 회의 내용','legacy')
 const list=(who,q,f={})=>cases.push({who,q,f,type:'list'})
 list('admin','전사 회의 목록',{scope:'company'})
 list('admin','회의록 보여줘')
 list('admin','이번 달 회의 목록',{range:thisMonth})
 list('admin','작년 3월 회의록 보여줘',{range:lastMarch})
 list('admin','오늘 일일회의 목록',{range:[t,t],kind:'daily'})
 list('admin','이번 주 승인 완료 회의록 목록',{range:week,status:'APPROVED'})
 list('admin','전사 승인 완료 목록',{scope:'company',status:'APPROVED'})
 list('admin','결재 대기 목록',{status:'PENDING'})
 list('admin','회의록 초안 목록',{status:'DRAFT'})
 list('admin','경영지원팀 회의록 보여줘',{team:support.id,teamLabel:'경영지원팀'})
 list('admin','경영지원팀 결재 대기 목록',{team:support.id,teamLabel:'경영지원팀',status:'PENDING'})
 list('admin','지난 달 주간회의 목록',{range:lastMonth,kind:'weekly'})
 list('admin',`${zero} 회의 목록`,{range:[zero,zero]})
 list('member','회의 목록 보여줘')
 list('member','이번 달 우리 팀 회의 목록',{team:member.teamId,teamLabel:'우리팀',range:thisMonth})
 list('member','우리팀 초안 결재 목록',{team:member.teamId,teamLabel:'우리팀',status:'DRAFT'})
 list('member','결재 대기 중인 회의록 목록',{status:'PENDING'})
 list('member','우리팀 승인 완료 목록',{team:member.teamId,teamLabel:'우리팀',status:'APPROVED'})
 special('member','전사 회의 목록','permission','get_meetings')
 special('member','경영지원팀 회의 목록','permission','get_meetings')
 special('member','전사 승인 완료 목록','permission','get_approvals')
 special('admin','결재 목록','clarify','approval_list_clarify')
 special('admin','13월 회의 목록','clarify','meeting_list_clarify')
 special('admin','2026년 2월 30일 회의록 보여줘','clarify','meeting_list_clarify')
 for(const [i,c] of cases.entries()){
  const start=performance.now();let status=null,intent=null,outcome=null,actual=null,expected=null,criteria=null,pass=false,reason=null,serverTiming=null
  const viewer=c.who==='admin'?admin:member
  try{
   const r=await request('/api/team/assistant',{cookie:c.who==='admin'?a:b,body:{question:c.q}})
   status=r.status;intent=r.headers.get('x-assistant-intent');outcome=r.headers.get('x-assistant-outcome');serverTiming=r.headers.get('server-timing')
   const d=await r.json();const answer=typeof d.answer==='string'?d.answer:'';criteria=Array.isArray(d.criteria)?d.criteria:null
   assert.equal(status,200,'HTTP status');assert.ok(answer,'empty answer')
   if(c.type==='count'){
    const f=c.f;expected=rows.filter(x=>(viewer.isAdmin||x.teamId===viewer.teamId)&&(!f.team||x.teamId===f.team)&&(!f.kind||x.kind===f.kind)&&(!f.status||x.status===f.status)&&(!f.range||(x.day>=f.range[0]&&x.day<=f.range[1]))).length
    const match=answer.match(/총 (\d+)건/u);actual=match?Number(match[1]):null
    const scope=f.scope==='company'?'전사':f.teamLabel??'현재 계정의 열람 가능 범위'
    const range=f.range?(f.range[0]===f.range[1]?f.range[0]:f.range.join(' ~ ')):'전체 기록 기간'
    const subject=(f.status?({DRAFT:'초안',PENDING:'결재 대기',APPROVED:'승인 완료'}[f.status]+' 상태의 '):'')+({daily:'일일회의록',weekly:'주간회의록'}[f.kind]??'회의록')
    assert.equal(intent,f.status?'count_approvals':'count_meetings','new tool not selected');assert.equal(outcome,'answered','outcome');assert.equal(actual,expected,'DB count mismatch');assert.equal(d.unavailable,false,'unavailable');assert.deepEqual(criteria,[scope,`회의일: ${range}`,subject],'criteria mismatch')
    assert.equal(answer,`${scope} · ${range} 기준 ${subject}은 총 ${expected}건입니다.`,'answer conditions/count mismatch')
    assert.match(serverTiming??'',/meeting_count;dur=/,'new timing missing')
   }else if(c.type==='list'){
    const f=c.f
    const matched=rows.filter(x=>(viewer.isAdmin||x.teamId===viewer.teamId)&&(!f.team||x.teamId===f.team)&&(!f.kind||x.kind===f.kind)&&(!f.status||x.status===f.status)&&(!f.range||(x.day>=f.range[0]&&x.day<=f.range[1])))
    matched.sort((a,b)=>b.day.localeCompare(a.day)||a.teamId-b.teamId||a.kind.localeCompare(b.kind))
    expected=matched.length;actual=Array.isArray(d.sources)?d.sources.length:null
    const shown=matched.slice(0,100)
    const labels={DRAFT:'초안',PENDING:'결재 대기',APPROVED:'승인 완료'}
    const scope=f.scope==='company'?'전사':f.teamLabel??'현재 계정의 열람 가능 범위'
    const range=f.range?(f.range[0]===f.range[1]?f.range[0]:f.range.join(' ~ ')):'전체 기록 기간'
    const subject=(f.status?(labels[f.status]+' 상태의 '):'')+({daily:'일일회의록',weekly:'주간회의록'}[f.kind]??'회의록')
    const sources=shown.map(x=>({route:`team-reports?kind=${x.kind}&date=${x.day}&team=${x.teamId}`,title:`${x.day} ${x.kind==='daily'?'일일회의':'주간회의'}`,context:teams.find(t=>t.id===x.teamId).name,date:x.day,excerpt:'',approvalStatus:x.status}))
    assert.equal(intent,f.status?'get_approvals':'get_meetings','list tool not selected');assert.equal(outcome,'answered','outcome');assert.equal(d.unavailable,false,'unavailable');assert.deepEqual(criteria,[scope,`회의일: ${range}`,subject,'회의일 최신순'],'list criteria');assert.deepEqual(d.sources,sources,'DB rows/source/order mismatch')
    const head=`${scope} · ${range} 기준 ${subject}`
    const summary=expected>100?`${head}이 100건을 초과하여 최신 100건만 표시합니다. 전체 건수는 별도로 조회할 수 있습니다.`:`${head}은 ${expected}건입니다.`
    assert.equal(answer,[summary,...sources.map(x=>`· ${x.title} (${x.context}, ${labels[x.approvalStatus]})`)].join('\n'),'answer list mismatch');assert.match(serverTiming??'',/meeting_list;dur=/,'list timing missing')
   }else if(c.type==='legacy'){
    assert.doesNotMatch(intent??'',/^(?:count_meetings|count_approvals|meeting_count_clarify|approval_count_clarify|get_meetings|get_approvals|meeting_list_clarify|approval_list_clarify)$/,'legacy intercepted')
   }else{
    assert.equal(intent,c.intent,'intent mismatch');assert.equal(outcome,c.type,'outcome mismatch');assert.doesNotMatch(answer,/\d+건/u,'unexpected count disclosure');assert.deepEqual(d.sources,[],'unexpected sources')
    assert.match(answer,c.type==='permission'?/권한/:['approval_count_clarify','approval_list_clarify'].includes(c.intent)?/초안.*결재 대기.*승인 완료/:/날짜/,'expected guidance missing')
   }
   pass=true
  }catch(e){reason=e.code==='ERR_ASSERTION'?String(e.message).split('\n')[0]:e.name}
  const ms=Math.round((performance.now()-start)*10)/10
  results.push({id:i+1,question:c.q,who:c.who,type:c.type,pass,status,intent,outcome,expected,actual,criteria,ms,serverTiming,reason})
  console.log(`${pass?'PASS':'FAIL'} ${i+1} [${c.who}/${c.type}] ${c.q} | ${expected===null?'':`expected=${expected} actual=${actual} | `}${intent??'-'} ${outcome??'-'} ${ms}ms${reason?' | '+reason:''}`)
 }
 const after=snapshot();stable=JSON.stringify(rows)===JSON.stringify(after.rows)&&JSON.stringify(teams)===JSON.stringify(after.teams)&&today()===t
 if(!stable)console.error('INVALID RUN: fixture/date changed during testing')
}catch(e){console.error('STOP: '+(e.code==='ERR_ASSERTION'?'assertion failed':e.message?.startsWith('Demo')||e.message?.startsWith('Expected')||e.message?.startsWith('Docker')||e.message?.startsWith('Required')||e.message?.startsWith('Missing')||e.message?.startsWith('Login')||e.message?.startsWith('Session')||e.message?.startsWith('Unauthenticated')||e.message?.startsWith('Zero')?e.message:e.name));process.exitCode=1}
finally{
 for(const cookie of sessions){try{const r=await request('/api/team/auth/logout',{cookie,body:{}});if(r.status!==204)cleanupOk=false}catch{cleanupOk=false}}
 const counts=results.filter(x=>x.type==='count'),latencies=counts.map(x=>x.ms)
 const lists=results.filter(x=>x.type==='list')
 const summary={listPass:lists.filter(x=>x.pass).length,listTotal:lists.length,total:results.length,pass:results.filter(x=>x.pass).length,fail:results.filter(x=>!x.pass).length,countPass:counts.filter(x=>x.pass).length,countTotal:counts.length,legacyChecks:results.filter(x=>x.type==='legacy').length,unauthOk,fixtureStable:stable,logoutOk:cleanupOk,p50Ms:latencies.length?nearest(latencies,.5):null,p95Ms:latencies.length?nearest(latencies,.95):null}
 console.log(JSON.stringify(summary,null,2))
 const dir=new URL('../../scripts/assistant-eval/results/',import.meta.url);mkdirSync(dir,{recursive:true})
 const dest=new URL('meeting-list-api-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',dir);writeFileSync(dest,JSON.stringify({summary,results},null,2),{flag:'wx'})
 console.log('RESULT: '+dest.pathname)
 if(results.length!==51||summary.fail||!stable||!cleanupOk||!unauthOk)process.exitCode=1
}
