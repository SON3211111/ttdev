// Local shadow probe: no SQL, RAG, production API, or database access.
import {writeFileSync} from 'node:fs'
import {analyzeQuestion} from './assistant-nlu.mjs'
import {createLegacyWorkRules} from './assistant-legacy-rules.mjs'
import {createOllamaPlanModel} from './assistant-ollama-plan.mjs'
const modelName=process.argv[2]??'qwen2.5:1.5b'
const today='2026-11-26'
const questions=[
  '회사 전체 오늘 미완료 업무 몇 건이야?',
  '솔개2팀 이번주 지연 업무 알려줘',
  '작년 3월 회의록 보여줘',
  '대표 빼고 전체 인원 몇명이야',
  '출근했어 오늘 회사 돌아가는 거 좀 요약해줘',
  '오늘도 수고했어',
]
const model=createOllamaPlanModel({model:modelName})
const rules=createLegacyWorkRules()
const results=[]
const file=`ollama-plan-probe-${modelName.split(':').at(-1)}-${Date.now()}.json`
for (const [i,question] of questions.entries()) {
  console.log(`[${i+1}/${questions.length}] ${question}`)
  const began=performance.now()
  let modelError=null, modelCandidate=null
  const result=await analyzeQuestion({question,today,rules,timeoutMs:60000,model:async input=>{
    try {modelCandidate=await model(input);return modelCandidate}
    catch(e){modelError=e.message;throw e}
  }})
  const row={question,ms:Math.round(performance.now()-began),modelError,modelCandidate,result}
  results.push(row);console.log(JSON.stringify(row,null,2));writeFileSync(file,JSON.stringify({model:modelName,today,results},null,2))
}
console.log(`Saved: ${file}`)
