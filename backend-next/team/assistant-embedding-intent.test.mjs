import test from 'node:test'
import assert from 'node:assert/strict'
import {embedTexts,buildIndex,rankIntents,classifyEmbedding,EXAMPLES} from './assistant-embedding-intent.mjs'
import {INTENTS,CASES} from './assistant-intent-probe.mjs'
const v=(x=1,y=0)=>[x,y,...Array(1022).fill(0)]
const index=[{label:'work_list',text:'a',vector:v()},{label:'meeting',text:'b',vector:v(0,1)}]
test('existing Ollama embed endpoint, model, normalized vector',async()=>{const result=await embedTexts(['query'],{fetchImpl:async(url,opts)=>{assert.equal(url,'http://127.0.0.1:11434/api/embed');assert.equal(JSON.parse(opts.body).model,'bge-m3');assert.deepEqual(JSON.parse(opts.body).input,['query']);assert.ok(opts.signal);return {ok:true,json:async()=>({embeddings:[v(2)]})}}});assert.equal(result[0][0],1)})
test('rejects HTTP error',async()=>assert.rejects(embedTexts(['q'],{fetchImpl:async()=>({ok:false,status:503})}),/503/))
test('rejects bad dimension, zero and NaN',async()=>{for(const bad of [[1],v(0,0),v(NaN)])await assert.rejects(embedTexts(['q'],{fetchImpl:async()=>({ok:true,json:async()=>({embeddings:[bad]})})}),/vector/)})
test('rejects wrong count',async()=>assert.rejects(embedTexts(['q'],{fetchImpl:async()=>({ok:true,json:async()=>({embeddings:[]})})}),/count/))
test('index covers labels and batches no more than eight',async()=>{const idx=await buildIndex({embed:async rows=>{assert.ok(rows.length<=8);return rows.map(()=>v())}});assert.equal(idx.length,42);assert.equal(new Set(idx.map(r=>r.label)).size,INTENTS.length)})
test('same-label examples do not occupy runner-up position',()=>{const r=rankIntents(v(),[...index,{label:'work_list',text:'c',vector:v(.99,.01)}]);assert.equal(r.selected,'work_list');assert.equal(r.ranked[1].label,'meeting');assert.equal(r.margin,1)})
test('rejects tied labels and low scores',()=>{assert.equal(rankIntents(v(1,1),index).selected,'unknown');assert.equal(rankIntents(v(-1,-1),index).selected,'unknown')})
test('unknown winner remains unknown',()=>{const r=rankIntents(v(),[{label:'unknown',text:'a',vector:v()},index[1]]);assert.equal(r.top,'unknown');assert.equal(r.accepted,false)})
test('classification sends only question, no expected label',async()=>{const r=await classifyEmbedding('질문',index,{embed:async input=>{assert.deepEqual(input,['질문']);return [v()]}});assert.equal(r.selected,'work_list')})
test('no exact shared question among prototype examples',()=>{assert.equal(Object.values(EXAMPLES).flat().length,42);for(const [q] of CASES)assert.ok(!Object.values(EXAMPLES).flat().includes(q))})
