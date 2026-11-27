import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeQuestion } from './assistant-nlu.mjs'
const p = (filters = {}, extra = {}) => ({ version: 1, domain: 'work', intent: 'list', scope: 'authorized', filters, ...extra })
const planned = (...plans) => ({ outcome: 'planned', plans })
const rules = (plan, complete = true, locks = []) => () => ({ ...planned(plan), complete, locks })
const base = { question: '이번주 업무', today: '2026-11-26' }
const period = {start:'2026-11-23',end:'2026-11-29',field:'due'}

test('완전한 규칙 계획은 모델을 부르지 않는다', async () => {
  let called = false
  const r = await analyzeQuestion({...base, rules:rules(p()), model:()=>{called=true}})
  assert.equal(r.source,'rules'); assert.equal(called,false)
})
test('미완성 규칙 계획은 모델로 보완한다', async () => {
  const r = await analyzeQuestion({...base, rules:rules(p({period}),false,[{index:0,path:'filters.period'}]), model:({hints})=>{assert.deepEqual(hints[0].filters.period,period); return planned(p({period,status:'open'}))}})
  assert.equal(r.source,'model'); assert.equal(r.plans[0].filters.status,'open')
})
test('명시적인 기간을 바꾸는 모델 계획 거부', async()=>{
  const r=await analyzeQuestion({...base,rules:rules(p({period}),false,[{index:0,path:'filters.period'}]),model:()=>planned(p())})
  assert.equal(r.outcome,'unresolved'); assert.equal(r.reason,'explicit condition conflict')
})
test('명시적인 팀과 상태 조건을 보존', async()=>{
  const plan=p({team:'솔루션개발 2팀',status:'overdue'},{scope:'team'})
  const r=await analyzeQuestion({...base,rules:rules(plan,false,[{index:0,path:'filters.team'},{index:0,path:'filters.status'}]),model:()=>planned(p({team:'솔루션개발 1팀',status:'all'},{scope:'team'}))})
  assert.equal(r.diagnostics.length,2); assert.equal(r.plans.length,0)
})
test('복합 계획 수가 달라지면 명시 조건의 대응 관계를 추측하지 않음',async()=>{
  const r=await analyzeQuestion({...base,rules:rules(p({period}),false,[{index:0,path:'filters.period'}]),model:()=>planned(p({period}),p())})
  assert.equal(r.reason,'explicit condition conflict')
})
test('규칙 결과가 없어도 검증된 모델 후보를 반환',async()=>{
  const r=await analyzeQuestion({...base,rules:()=>({outcome:'unknown'}),model:()=>planned(p())}); assert.equal(r.source,'model')
})
test('모델이 임의로 권한 또는 SQL을 추가하면 거부',async()=>{
  for(const field of ['allTeams','sql']) {const r=await analyzeQuestion({...base,model:()=>planned({...p(),[field]:'unsafe'})}); assert.equal(r.outcome,'unresolved')}
})
test('유효하지 않은 날짜 모델 계획 거부',async()=>{
  const r=await analyzeQuestion({...base,model:()=>planned(p({period:{...period,start:'2026-02-30'}}))}); assert.equal(r.outcome,'unresolved')
})
test('복합 계획 하나라도 잘못되면 전체 거부',async()=>{
  const r=await analyzeQuestion({...base,model:()=>planned(p(),p({status:'bad'}))}); assert.equal(r.plans.length,0)
})
test('모델 연결이 없을 때 불완전한 규칙 계획을 실행 후보로 반환하지 않음',async()=>{
  const r=await analyzeQuestion({...base,rules:rules(p(),false)}); assert.equal(r.reason,'model adapter unavailable')
})
test('모델 타임아웃은 무한 대기하지 않음',async()=>{
  let captured; const r=await analyzeQuestion({...base,timeoutMs:10,model:({signal})=>{captured=signal;return new Promise(()=>{})}}); assert.equal(r.outcome,'unresolved'); assert.equal(r.diagnostics[0].reason,'model timeout'); assert.equal(captured.aborted,true)
})
test('모델 오류는 미해결 상태로 반환',async()=>{
  const r=await analyzeQuestion({...base,model:()=>{throw new Error('secret')}}); assert.equal(r.outcome,'unresolved'); assert.ok(!JSON.stringify(r).includes('secret'))
})
test('허용된 되묻기 필드만 반환',async()=>{
  const r=await analyzeQuestion({...base,model:()=>({outcome:'clarify',field:'team'})}); assert.equal(r.field,'team'); assert.equal(r.plans.length,0)
  const bad=await analyzeQuestion({...base,model:()=>({outcome:'clarify',field:'password'})}); assert.equal(bad.outcome,'unresolved')
})
test('규칙의 명시적 되묻기는 모델 호출 없이 반환',async()=>{
  const r=await analyzeQuestion({...base,rules:()=>({outcome:'clarify',field:'subject'}),model:()=>{throw new Error('not called')}}); assert.equal(r.source,'rules')
})
test('모델이 모른다고 응답하면 광범위 조회로 바꾸지 않음',async()=>{
  const r=await analyzeQuestion({...base,model:()=>({outcome:'unknown'})}); assert.equal(r.outcome,'unresolved'); assert.equal(r.plans.length,0)
})
test('입력 날짜와 질문을 검증',async()=>{
  for(const input of [{question:' '},{today:'2026-02-30'}]){const r=await analyzeQuestion({...base,...input,model:()=>planned(p())}); assert.equal(r.outcome,'unresolved')}
})
test('모델의 힌트 변경이 원래 명시 조건을 변경하지 않음',async()=>{
  const r=await analyzeQuestion({...base,rules:rules(p({status:'overdue'}),false,[{index:0,path:'filters.status'}]),model:({hints})=>{hints[0].filters.status='all';return planned(hints[0])}}); assert.equal(r.reason,'explicit condition conflict')
})
test('이미 취소된 요청은 분석하지 않음',async()=>{
  const c=new AbortController();c.abort();const r=await analyzeQuestion({...base,signal:c.signal,rules:rules(p())});assert.equal(r.reason,'aborted')
})
