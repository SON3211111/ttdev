import test from 'node:test'
import assert from 'node:assert/strict'
import {classifyIntent,CASES,INTENTS} from './assistant-intent-probe.mjs'
const mock = value => async()=>({ok:true,json:async()=>({done:true,response:JSON.stringify(value)})})
test('valid intent with schema and local endpoint',async()=>{
 const result=await classifyIntent('인원 몇명?',{fetchImpl:async(url,opts)=>{
 assert.equal(url,'http://127.0.0.1:11434/api/generate');const body=JSON.parse(opts.body)
 assert.deepEqual(body.format.properties.intent.enum,INTENTS);assert.equal(body.format.additionalProperties,false);assert.ok(opts.signal)
 return mock({intent:'org_count'})()
 }});assert.equal(result,'org_count')
})
test('rejects extra field',async()=>assert.rejects(classifyIntent('질문',{fetchImpl:mock({intent:'chat',sql:'SELECT 1'})}),/invalid intent/))
test('rejects unrecognized intent',async()=>assert.rejects(classifyIntent('질문',{fetchImpl:mock({intent:'other'})}),/invalid intent/))
test('rejects HTTP error',async()=>assert.rejects(classifyIntent('질문',{fetchImpl:async()=>({ok:false,status:500})}),/HTTP 500/))
test('rejects truncated generation',async()=>assert.rejects(classifyIntent('질문',{fetchImpl:async()=>({ok:true,json:async()=>({done:true,done_reason:'length',response:'{}'})})}),/incomplete/))
test('rejects unknown model',async()=>assert.rejects(classifyIntent('질문',{model:'other'}),/unsupported/))
test('all fixed labels are valid',()=>assert.ok(CASES.every(([,label])=>INTENTS.includes(label))))
