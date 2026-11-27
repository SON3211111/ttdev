import test from 'node:test'
import assert from 'node:assert/strict'
import {createOllamaPlanModel} from './assistant-ollama-plan.mjs'
import {analyzeQuestion} from './assistant-nlu.mjs'
const plan={version:1,domain:'work',intent:'count',scope:'company',filters:{status:'open'}}
const input={question:'전사 미완료 업무 몇 건?',today:'2026-11-26',signal:new AbortController().signal}
const mock=(value,extra={})=>async()=>({ok:true,json:async()=>({done:true,response:JSON.stringify(value),...extra})})
test('로컬 Ollama에 모델과 JSON 요청 및 취소 신호 전달',async()=>{
  const model=createOllamaPlanModel({fetchImpl:async(url,opts)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/generate'); assert.equal(opts.signal,input.signal)
    const body=JSON.parse(opts.body); assert.equal(body.model,'qwen2.5:1.5b'); assert.equal(body.format,'json'); assert.equal(body.stream,false); assert.equal(JSON.parse(body.prompt).question,input.question)
    return mock({outcome:'planned',plans:[plan]})()
  }})
  assert.equal((await model(input)).plans[0].filters.status,'open')
})
test('잘못된 모델 또는 외부 주소 거부',()=>{assert.throws(()=>createOllamaPlanModel({model:'other'}));assert.throws(()=>createOllamaPlanModel({baseUrl:'http://example.com'}))})
test('HTTP 오류 거부',async()=>assert.rejects(createOllamaPlanModel({fetchImpl:async()=>({ok:false,status:503})})(input),/503/))
test('잘린 생성 결과 거부',async()=>assert.rejects(createOllamaPlanModel({fetchImpl:mock({outcome:'unknown'},{done_reason:'length'})})(input),/incomplete/))
test('잘못된 JSON 거부',async()=>assert.rejects(createOllamaPlanModel({fetchImpl:mock({}, {response:'not json'})})(input)))
test('SQL 및 권한 필드 거부',async()=>{for(const key of ['sql','permission'])await assert.rejects(createOllamaPlanModel({fetchImpl:mock({outcome:'planned',plans:[{...plan,[key]:true}]})})(input))})
test('알 수 없는 응답 및 되묻기 필드 거부',async()=>{for(const value of [{outcome:'planned',plans:[plan],answer:'fake'},{outcome:'clarify',field:'password'}])await assert.rejects(createOllamaPlanModel({fetchImpl:mock(value)})(input))})
test('정상 되묻기와 unknown 보존',async()=>{for(const value of [{outcome:'unknown'},{outcome:'clarify',field:'team'}])assert.deepEqual(await createOllamaPlanModel({fetchImpl:mock(value)})(input),value)})
test('실제 NLU 모듈과 검증된 후보 연결',async()=>{const r=await analyzeQuestion({...input,model:createOllamaPlanModel({fetchImpl:mock({outcome:'planned',plans:[plan]})})});assert.equal(r.outcome,'planned');assert.equal(r.source,'model')})
test('NLU의 명시 조건 충돌 검증 유지',async()=>{const r=await analyzeQuestion({...input,rules:()=>({outcome:'planned',plans:[plan],complete:false,locks:[{index:0,path:'filters.status'}]}),model:createOllamaPlanModel({fetchImpl:mock({outcome:'planned',plans:[{...plan,filters:{status:'done'}}]})})});assert.equal(r.outcome,'unresolved')})
