// Offline comparison against a saved BGE-M3 development probe. No DB/RAG calls.
import {readFileSync,writeFileSync} from 'node:fs'
import {classifyIntent,INTENTS} from './assistant-intent-probe.mjs'
const [input,model='qwen2.5:1.5b']=process.argv.slice(2)
if(!input || !['qwen2.5:1.5b','qwen2.5:3b'].includes(model)) throw new Error('Usage: node team/assistant-intent-compare.mjs <embedding-probe.json> [model]')
const source=JSON.parse(readFileSync(input,'utf8'))
const cases=source.results
if(source.model!=='bge-m3'||!Array.isArray(cases)||cases.length!==40||source.total!==40||new Set(cases.map(r=>r.question)).size!==40||cases.filter(r=>r.set==='shared12').length!==12||cases.filter(r=>r.set==='new28').length!==28||cases.some(r=>typeof r.question!=='string'||!r.question.trim()||!INTENTS.includes(r.expected)||!INTENTS.includes(r.top)||!INTENTS.includes(r.selected)||typeof r.accepted!=='boolean'||r.error||!Array.isArray(r.ranked)||r.ranked.length<3||r.ranked[0].label!==r.top||r.ranked.some(x=>!INTENTS.includes(x.label)||!Number.isFinite(x.score))||(r.accepted?r.selected!==r.top||r.selected==='unknown':r.selected!=='unknown')))throw new Error('Expected complete 40-case BGE-M3 probe without errors')
const results=[]
const output=`intent-compare-${model.split(':').at(-1)}-${Date.now()}.json`
const count=(rows,fn)=>rows.filter(fn).length
const summarize=rows=>({total:rows.length,llmCorrect:count(rows,r=>r.llm===r.expected),llmErrors:count(rows,r=>r.error!==null),embeddingTopCorrect:count(rows,r=>r.embeddingTop===r.expected),embeddingSelectedCorrect:count(rows,r=>r.embeddingSelected===r.expected),embeddingAccepted:count(rows,r=>r.embeddingAccepted),embeddingAcceptedCorrect:count(rows,r=>r.embeddingAccepted&&r.embeddingSelected===r.expected),embeddingFirstFallbackCorrect:count(rows,r=>r.embeddingFirstFallback===r.expected),topAgreement:count(rows,r=>r.llm===r.embeddingTop),wrongTopAgreement:count(rows,r=>r.llm===r.embeddingTop&&r.llm!==r.expected),bothTopWrong:count(rows,r=>r.llm!==r.expected&&r.embeddingTop!==r.expected),eitherTopCorrect:count(rows,r=>r.llm===r.expected||r.embeddingTop===r.expected)})
const summary=()=>({all:summarize(results),shared12:summarize(results.filter(r=>r.set==='shared12')),new28:summarize(results.filter(r=>r.set==='new28'))})
const save=()=>writeFileSync(output,JSON.stringify({model,embeddingSource:input,total:cases.length,executed:results.length,note:'Development-only; fallback simulation and eitherTopCorrect are not deployed accuracy. The latter assumes an oracle.',summary:summary(),results},null,2))
for(const [i,c] of cases.entries()){
 console.log(`[${i+1}/${cases.length}] ${c.question}`)
 const start=performance.now();let llm=null,error=null
 try{llm=await classifyIntent(c.question,{model})}catch(e){error=e.message??String(e)}
 const row={question:c.question,expected:c.expected,set:c.set,llm,error,llmMs:Math.round(performance.now()-start),embeddingTop:c.top,embeddingSelected:c.selected,embeddingAccepted:c.accepted,embeddingMargin:c.margin,embeddingRanked:c.ranked,embeddingMs:c.ms,embeddingFirstFallback:c.accepted?c.selected:(llm??'unknown')}
 results.push(row);console.log(JSON.stringify({expected:row.expected,llm,embeddingTop:c.top,embeddingSelected:c.selected,embeddingFirstFallback:row.embeddingFirstFallback,error,ms:row.llmMs}));save()
}
console.log(JSON.stringify(summary(),null,2));console.log(`Saved: ${output}`)
