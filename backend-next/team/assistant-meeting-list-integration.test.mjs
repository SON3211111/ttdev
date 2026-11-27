import test from 'node:test'
import assert from 'node:assert/strict'
import {assistant} from './team-assistant.mjs'
import {seoulToday} from '../lib/validation.mjs'
const user={id:2,teamId:5,isAdmin:false,name:'테스트'}, admin={...user,isAdmin:true}
process.env.ASSISTANT_QUERY_LOG='false'
const date=seoulToday(), route=`team-reports?kind=daily&date=${date}&team=5`, title=`${date} 일일회의`
const item={teamId:5,teamName:'테스트팀',meetingKind:'daily',meetingDate:date,approvalStatus:'PENDING',route,title}
async function ask(t,question,who,{enabled=true,fail=false,rows=[item]}={}){
 const saved=Object.fromEntries(['ASSISTANT_MEETING_COUNT_V1','ASSISTANT_MEETING_LIST_V1'].map(k=>[k,process.env[k]]))
 process.env.ASSISTANT_MEETING_COUNT_V1='true';process.env.ASSISTANT_MEETING_LIST_V1=enabled?'true':'false'
 t.after(()=>{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v}})
 const calls=[];const db={request(){const params={};return {input(k,_type,v){params[k]=v},async query(sql){calls.push({sql,params});if(fail)throw Error('mock error');return {recordset:sql.includes('COUNT(*) AS total')?[{total:7}]:sql.includes('SELECT TOP (101)')?rows:[]}}}}}
 const fetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected model call')})
 const response=await assistant(db,new Request('http://localhost/api/team/assistant',{method:'POST',body:JSON.stringify({question})}),who)
 assert.equal(fetch.mock.calls.length,0)
 return {response,result:await response.json(),calls}
}
test('list tool uses actual assistant handler and source contract',async t=>{const r=await ask(t,'우리팀 오늘 회의 목록',user);assert.equal(r.response.headers.get('X-Assistant-Intent'),'get_meetings');assert.equal(r.response.headers.get('X-Assistant-Outcome'),'answered');assert.equal(r.result.sources[0].route,route);assert.equal(r.calls[0].params.from,date);assert.equal(r.calls[0].params.viewerTeam,5)})
test('approval list status',async t=>{const r=await ask(t,'우리팀 결재 대기 목록',user);assert.equal(r.response.headers.get('X-Assistant-Intent'),'get_approvals');assert.equal(r.calls[0].params.approval,'PENDING')})
test('company list permission stops SQL',async t=>{const r=await ask(t,'전사 회의 목록',user);assert.equal(r.response.headers.get('X-Assistant-Outcome'),'permission');assert.equal(r.calls.length,0)})
test('count preserved with both flags on',async t=>{const r=await ask(t,'전사 회의 건수',admin);assert.equal(r.response.headers.get('X-Assistant-Intent'),'count_meetings');assert.match(r.result.answer,/총 7건/u)})
test('summary not intercepted',async t=>{const r=await ask(t,'오늘 회의 내용',admin);assert.notEqual(r.response.headers.get('X-Assistant-Intent'),'get_meetings');assert.ok(r.calls.every(c=>!c.sql.includes('TOP (101)')))})
test('list disabled keeps previous route',async t=>{const r=await ask(t,'회의 목록 보여줘',admin,{enabled:false});assert.notEqual(r.response.headers.get('X-Assistant-Intent'),'get_meetings');assert.ok(r.calls.every(c=>!c.sql.includes('TOP (101)')))})
test('selected list failure does not fall back',async t=>{const r=await ask(t,'회의 목록 보여줘',admin,{fail:true});assert.equal(r.response.headers.get('X-Assistant-Outcome'),'unavailable');assert.equal(r.calls.length,1)})
