import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMeetingList, answerMeetingList } from './assistant-meeting-count.mjs'
import { createMeetingTools } from './assistant-meeting-tools.mjs'
const today='2026-11-26'
const admin={id:1,teamId:5,isAdmin:true}, member={id:2,teamId:5,isAdmin:false}
const cases=[
 ['전사 회의 목록','meeting','company',null,null,null,null],
 ['회의목록 보여줘','meeting','authorized',null,null,null,null],
 ['기술영업1팀 지난주 회의록 보여줘','meeting','team','기술영업1팀',['2026-11-16','2026-11-22'],null,null],
 ['작년 3월 회의록 보여줘','meeting','authorized',null,['2025-03-01','2025-03-31'],null,null],
 ['우리팀 오늘 일일회의 목록','meeting','team','우리팀',[today,today],'daily',null],
 ['이번 달 주간회의 리스트','meeting','authorized',null,['2026-11-01','2026-11-30'],'weekly',null],
 ['전사 승인 완료 목록','approval','company',null,null,null,'approved'],
 ['결재 대기 목록','approval','authorized',null,null,null,'pending'],
 ['회의록 초안 목록','approval','authorized',null,null,null,'draft'],
 ['승인 완료 회의록 보여줘','approval','authorized',null,null,null,'approved'],
 ['우리팀 이번 주 결재 대기 중인 회의록 목록','approval','team','우리팀',['2026-11-23','2026-11-29'],null,'pending'],
 ['11/26 회의 목록','meeting','authorized',null,[today,today],null,null],
]
for(const [q,domain,scope,team,period,meetingKind,approvalStatus] of cases) test(`list plan: ${q}`,()=>{
 const {plan,tool}=parseMeetingList(q,today);assert.equal(plan.domain,domain);assert.equal(plan.intent,'list');assert.equal(plan.scope,scope);assert.equal(plan.filters.team,team);assert.equal(plan.filters.meetingKind,meetingKind);assert.equal(plan.filters.approvalStatus,approvalStatus);assert.deepEqual(plan.filters.period,period?{start:period[0],end:period[1],field:'meeting'}:null);assert.equal(tool,domain==='meeting'?'get_meetings':'get_approvals')
})
for(const q of ['회의 건수','회의 내용 보여줘','회의 요약','오늘 회의 결정사항','삼성전자 회의록 보여줘','그중 회의록 보여줘','회의록 보여줘 그리고 업무 목록','회의 목록 말고 업무','내가 참석한 회의 목록','회의 목록에서 결정 알려줘','회의 목록; DROP TABLE teams','이번 주 지난 주 회의 목록','전사 우리팀 회의 목록','승인 완료 빼고 회의록 목록','결재 대기 승인 완료 목록','회의록 목록과 업무 목록','회의 목록 오래된 순으로','회의 승인일 기준 목록']) test(`not intercepted: ${q}`,()=>assert.equal(parseMeetingList(q,today),null))
for(const q of ['결재 목록','13월 회의 목록','2026년 2월 30일 회의록 보여줘','2026-13-05 회의 목록']) test(`clarify without SQL: ${q}`,async()=>{
 const r=await answerMeetingList({db:{},user:admin,question:q,today,execute:()=>assert.fail('unexpected SQL')});assert.equal(r.outcome,'clarify');assert.deepEqual(r.result.sources,[])
})
const row=(teamId=5,day=today,status='APPROVED',kind='daily')=>({teamId,teamName:`팀 ${teamId}`,meetingDate:day,approvalStatus:status,meetingKind:kind,route:`team-reports?kind=${kind}&date=${day}&team=${teamId}`,title:`${day} ${kind==='daily'?'일일회의':'주간회의'}`})
function fixture(rows,{fail=false}={}){
 const calls=[];const execute=createMeetingTools({canViewAll:u=>u.isAdmin,query:async(_db,sql,params)=>{calls.push({sql,params});if(fail)throw Error('secret SQL failure');if(sql.startsWith('SELECT t.id'))return params.allTeams?[{id:7}]:[];return rows}});return {calls,execute}
}
async function ask(question,user,rows,options){const {calls,execute}=fixture(rows,options);const r=await answerMeetingList({db:{},user,question,today,execute});return {...r,calls}}
test('actual source mapping, filters, state and order',async()=>{const item=row(5,today,'PENDING');const r=await ask('우리팀 오늘 결재 대기 목록',member,[item]);assert.equal(r.outcome,'answered');assert.equal(r.tool,'get_approvals');assert.deepEqual(r.result.sources,[{route:item.route,title:item.title,context:item.teamName,date:today,excerpt:'',approvalStatus:'PENDING'}]);assert.match(r.result.answer,/1건.*\n.*결재 대기/u);assert.deepEqual(r.calls[0].params,{allTeams:0,viewerTeam:5,selectedTeam:5,approval:'PENDING',from:today,to:today});assert.match(r.calls[0].sql,/SELECT TOP \(101\).*ORDER BY m.meeting_date DESC/su)})
test('truncation is explicit; source cap and no false total',async()=>{const rows=Array.from({length:101},(_,i)=>row(i+1));const r=await ask('전사 회의 목록',admin,rows);assert.equal(r.outcome,'answered');assert.equal(r.result.sources.length,100);assert.match(r.result.answer,/100건을 초과.*최신 100건만/u);assert.doesNotMatch(r.result.answer,/총 100건/u)})
test('empty list is true zero',async()=>{const r=await ask('작년 3월 회의록 보여줘',admin,[]);assert.equal(r.outcome,'answered');assert.match(r.result.answer,/2025-03-01 ~ 2025-03-31.*0건/u);assert.deepEqual(r.result.sources,[])})
for(const q of ['전사 회의 목록','경영지원팀 결재 대기 목록'])test(`permission: ${q}`,async()=>{const r=await ask(q,member,[row(7)]);assert.equal(r.outcome,'permission');assert.deepEqual(r.result.sources,[]);assert.ok(r.calls.every(c=>!c.sql.includes('SELECT TOP')))})
for(const [name,rows,options] of [['SQL failure',[],{fail:true}],['wrong scope',[row(7)],{}],['wrong status',[row(5,today,'DRAFT')],{}],['duplicate',[row(5,today,'PENDING'),row(5,today,'PENDING')],{}]])test(`no fallback: ${name}`,async()=>{const r=await ask('우리팀 결재 대기 목록',member,rows,options);assert.equal(r.outcome,'unavailable');assert.equal(r.result.unavailable,true);assert.deepEqual(r.result.sources,[]);assert.doesNotMatch(r.result.answer,/0건|secret SQL failure/u)})
