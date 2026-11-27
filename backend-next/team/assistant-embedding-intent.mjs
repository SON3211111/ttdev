// Read-only local classification experiment. No SQL, Qdrant, or service writes.
import { INTENTS } from './assistant-intent-probe.mjs'
export const EXAMPLES = Object.freeze({
 work_list: ['밀린 업무 목록을 확인하고 싶어','내 담당 일정과 할 일을 나열해 줘','마감 예정인 작업 리스트를 보여 줘'],
 work_count: ['현재 진행 중인 작업은 총 몇 개야','완료하지 못한 업무 건수를 세어 줘','오늘 등록된 업무가 몇 건인지 알려 줘'],
 work_summary: ['특정 프로젝트의 진행 상황을 간단히 정리해 줘','고객사 업무의 현재 상태를 요약해 줘','이 작업의 진행 경과를 설명해 줘'],
 work_priority: ['어떤 업무부터 처리해야 할까','가장 시급한 작업을 우선 추천해 줘','먼저 챙길 업무의 우선순위를 알려 줘'],
 work_aggregate: ['팀별 완료 건수와 비율을 비교해 줘','부서별 실적 통계를 내 줘','담당자별 업무량 순위를 보고 싶어'],
 meeting: ['지난 회의에서 나온 안건을 찾아 줘','예정된 미팅 일정을 확인해 줘','주간 회의록을 열어 보고 싶어'],
 report: ['제출한 주간 업무 보고 자료를 열어 줘','작성된 보고서를 모아서 보여 줘','이번 달 팀 보고 내용을 확인하고 싶어'],
 org_count: ['우리 부서 직원은 총 몇 명이지','회사에 근무하는 사람 수를 알려 줘','팀별 소속 인원수를 세어 줘'],
 org_list: ['부서에 소속된 직원 이름을 나열해 줘','각 팀의 책임자가 누구인지 알려 줘','조직 구성원 명단을 확인할래'],
 approval: ['승인 대기 중인 문서가 뭐야','아직 결재받지 못한 기록을 확인해 줘','결재 처리 현황을 알려 줘'],
 briefing: ['회사 전반의 주요 일정과 업무 상황을 종합해서 알려 줘','하루를 시작하기 전에 조직의 주요 현황을 브리핑해 줘','팀 전체의 업무와 회의 및 주요 이슈를 한눈에 정리해 줘'],
 chat: ['안녕하세요 잘 부탁합니다','도와줘서 정말 고마워','너는 어떤 일을 할 수 있는 챗봇이니'],
 document: ['납품 조건이 변경된 근거 원문을 찾아 줘','고객 요청과 관련된 기록을 검색해 줘','검수 문제의 원인이 적힌 자료가 어디 있어'],
 unknown: ['그거 있잖아','무슨 말인지 모르겠네 아무거나','저기 그거 어떻게 됐더라'],
})
const DIM=1024
function unit(vector) {
 if (!Array.isArray(vector) || vector.length!==DIM || vector.some(x=>typeof x!=='number'||!Number.isFinite(x))) throw new Error('invalid bge-m3 vector')
 const norm=Math.hypot(...vector)
 if (!Number.isFinite(norm)||norm===0) throw new Error('invalid vector norm')
 return vector.map(x=>x/norm)
}
export async function embedTexts(input,{fetchImpl=globalThis.fetch,timeoutMs=120000}={}) {
 if (!Array.isArray(input)||input.length<1||input.length>8||input.some(s=>typeof s!=='string'||!s.trim()||s.length>2000)) throw new Error('invalid embedding input')
 const response=await fetchImpl('http://127.0.0.1:11434/api/embed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'bge-m3',input,truncate:false,keep_alive:'2m'}),signal:AbortSignal.timeout(timeoutMs),redirect:'error'})
 if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`)
 const {embeddings}=await response.json()
 if (!Array.isArray(embeddings)||embeddings.length!==input.length) throw new Error('unexpected embedding count')
 return embeddings.map(unit)
}
export async function buildIndex({embed=embedTexts,examples=EXAMPLES,onBatch=()=>{}}={}) {
 const entries=INTENTS.flatMap(label=>{
  const rows=examples[label]
  if (!Array.isArray(rows)||!rows.length) throw new Error(`missing examples: ${label}`)
  return rows.map(text=>({label,text}))
 })
 if (new Set(entries.map(e=>e.text)).size!==entries.length) throw new Error('duplicate examples')
 const result=[]
 for(let i=0;i<entries.length;i+=8){
  const batch=entries.slice(i,i+8);onBatch(i,batch.length,entries.length)
  const vectors=await embed(batch.map(x=>x.text))
  if(!Array.isArray(vectors)||vectors.length!==batch.length) throw new Error('unexpected embedding count')
  result.push(...batch.map((e,j)=>({...e,vector:unit(vectors[j])})))
 }
 return result
}
export function rankIntents(vector,index,{minScore=.45,minMargin=.035}={}) {
 if(!Number.isFinite(minScore)||minScore< -1||minScore>1||!Number.isFinite(minMargin)||minMargin<0||minMargin>2) throw new Error('invalid thresholds')
 if(!Array.isArray(index)||!index.length) throw new Error('empty intent index')
 const q=unit(vector), best=new Map()
 for(const row of index){
  if(!INTENTS.includes(row.label)) throw new Error('unknown index label')
  const v=unit(row.vector)
  const score=Math.max(-1,Math.min(1,q.reduce((sum,x,i)=>sum+x*v[i],0)))
  if(!best.has(row.label)||score>best.get(row.label).score) best.set(row.label,{label:row.label,score,example:row.text})
 }
 if(best.size<2) throw new Error('at least two labels required')
 const ranked=[...best.values()].sort((a,b)=>b.score-a.score||a.label.localeCompare(b.label))
 const margin=ranked[0].score-ranked[1].score
 const accepted=ranked[0].label!=='unknown'&&ranked[0].score>=minScore&&margin>=minMargin
 return {top:ranked[0].label,selected:accepted?ranked[0].label:'unknown',margin,accepted,ranked:ranked.slice(0,3)}
}
export async function classifyEmbedding(question,index,{embed=embedTexts,...thresholds}={}) {
 const vectors=await embed([question]);if(!Array.isArray(vectors)||vectors.length!==1)throw new Error('unexpected embedding count')
 return rankIntents(vectors[0],index,thresholds)
}
