import test from 'node:test'
import assert from 'node:assert/strict'
import {validateAxisIntent,routeCandidate,classifyAxisIntent} from './assistant-axis-intent.mjs'
import {CASES,scoreRows} from './assistant-axis-intent-probe.mjs'
const ok=(value)=>({ok:true,json:async()=>({done:true,done_reason:'stop',response:JSON.stringify(value)})})
test('same domain different purposes yield different route candidates',()=>{
 assert.equal(routeCandidate({domain:'meeting',purpose:'count'}),'sql');assert.equal(routeCandidate({domain:'meeting',purpose:'explain'}),'hybrid')
})
test('document, briefing, chat, unknown and mixed routes',()=>{
 for(const [domain,purpose,route] of [['document','search','rag'],['briefing','summary','hybrid'],['chat','conversation','chat'],['unknown','unknown','defer'],['mixed','compound','decompose']])assert.equal(routeCandidate({domain,purpose}),route)
})
test('unknown labels and unsupported domain-purpose combinations rejected',()=>{
 for(const v of [{domain:'org',purpose:'explain'},{domain:'other',purpose:'list'},{domain:'work',purpose:'unknown'},{domain:'unknown',purpose:'list'}])assert.throws(()=>validateAxisIntent(v),/invalid axis/)
})
test('extra keys SQL permissions or filter injection rejected',()=>{
 for(const key of ['sql','permission','filters'])assert.throws(()=>validateAxisIntent({domain:'work',purpose:'list',[key]:true}),/invalid axis/)
})
test('local endpoint and enum schema; only question passed as user input',async()=>{
 const actual=await classifyAxisIntent('질문',{fetchImpl:async(url,req)=>{assert.equal(url,'http://127.0.0.1:11434/api/generate');assert.equal(req.redirect,'error');assert.ok(req.signal);const b=JSON.parse(req.body);assert.equal(b.model,'qwen2.5:1.5b');assert.deepEqual(JSON.parse(b.prompt),{question:'질문'});assert.deepEqual(b.format.required,['domain','purpose']);assert.equal(b.format.additionalProperties,false);return ok({domain:'work',purpose:'count'})}});assert.deepEqual(actual,{domain:'work',purpose:'count'})
})
test('HTTP error rejected',async()=>{await assert.rejects(classifyAxisIntent('질문',{fetchImpl:async()=>({ok:false,status:503})}),/503/)})
test('truncated output rejected',async()=>{await assert.rejects(classifyAxisIntent('질문',{fetchImpl:async()=>({ok:true,json:async()=>({done:true,done_reason:'length',response:'{}'})})}),/incomplete/)})
test('wrong model and invalid question rejected',async()=>{await assert.rejects(classifyAxisIntent('질문',{model:'other'}),/unsupported/);await assert.rejects(classifyAxisIntent(' '),/invalid question/)})
test('actual invalid model output rejected',async()=>{await assert.rejects(classifyAxisIntent('질문',{fetchImpl:async()=>ok({domain:'chat',purpose:'list'})}),/invalid axis/)})
test('challenge cases unique, valid and expected routes consistent with declared policy',()=>{assert.equal(CASES.length,40);assert.equal(new Set(CASES.map(c=>c[0])).size,40);for(const [,domain,purpose,route] of CASES)assert.equal(routeCandidate({domain,purpose}),route)})
test('score keeps wrong routes distinct from pair errors and HTTP errors',()=>{const rows=[{expected:{domain:'work',purpose:'count',route:'sql'},actual:{domain:'work',purpose:'list'},route:'sql',error:null,pairPass:false,routePass:true},{expected:{domain:'work',purpose:'count',route:'sql'},actual:null,route:null,error:'timeout',pairPass:false,routePass:false}];assert.deepEqual(scoreRows(rows),{total:2,domainCorrect:1,purposeCorrect:0,pairCorrect:0,routeCorrect:1,errors:1,wrongRoute:0,deferredKnown:0})})
