import {writeFileSync} from 'node:fs'
import {CASES} from './assistant-intent-probe.mjs'
import {buildIndex,classifyEmbedding,EXAMPLES} from './assistant-embedding-intent.mjs'
// Development checks only; these labels and prototypes are not a blind holdout.
const extra=[
 ['금요일에 끝내야 하는 것들 쭉 뽑아줘','work_list'],['내 이름으로 배정된 일들 좀 볼래','work_list'],
 ['아직 손대지 않은 작업이 모두 몇 개지','work_count'],['어제 새로 생긴 일의 수를 알려줘','work_count'],
 ['A사 구축 건 지금 어디까지 왔어','work_summary'],['테스트 자동화 프로젝트 진척을 짧게 설명해줘','work_summary'],
 ['퇴근 전 꼭 처리할 일부터 추천해','work_priority'],['급한 순서대로 뭘 해야 할지 알려줘','work_priority'],
 ['개발팀과 영업팀의 처리율 차이를 알려줘','work_aggregate'],['일을 가장 많이 끝낸 부서는 어디야','work_aggregate'],
 ['저번 수요일에 무슨 안건이 나왔어','meeting'],['다음 달 잡힌 미팅 좀 볼까','meeting'],
 ['영업팀이 올린 주간 실적 보고를 읽고 싶어','report'],['어제 제출한 업무 보고 자료 어디 있니','report'],
 ['개발 파트에 소속된 사람 수가 궁금해','org_count'],['직원이 모두 몇 명 근무하니','org_count'],
 ['영업 부서에 누가 속해 있지','org_list'],['부서 책임자 이름들 알려줘','org_list'],
 ['아직 승인 못 받은 건 있어','approval'],['결재 처리를 기다리는 문서 보여줘','approval'],
 ['아침에 챙겨야 할 회사 주요 현안을 한꺼번에 알려줘','briefing'],['오늘 팀 전반의 주요 일정과 이슈를 훑어줘','briefing'],
 ['고생 많았어 이만 갈게','chat'],['너의 역할을 소개해 줄래','chat'],
 ['납품일이 바뀌게 된 경위를 확인할 원문 찾아줘','document'],['고객의 수정 요청에 관한 자료 검색해줘','document'],
 ['그쪽 거 말이야','unknown'],['그게 뭐였지','unknown'],
]
const cases=[...CASES.map(([q,e])=>[q,e,'shared12']),...extra.map(([q,e])=>[q,e,'new28'])]
if(cases.some(([q])=>Object.values(EXAMPLES).flat().includes(q)))throw new Error('example leakage')
const file=`embedding-intent-probe-${Date.now()}.json`, results=[]
const summarize=rows=>({total:rows.length,topCorrect:rows.filter(r=>r.topPass).length,selectedCorrect:rows.filter(r=>r.pass).length,accepted:rows.filter(r=>r.accepted).length,acceptedCorrect:rows.filter(r=>r.accepted&&r.pass).length,errors:rows.filter(r=>r.error).length})
let initializationMs=null
const save=()=>writeFileSync(file,JSON.stringify({model:'bge-m3',thresholds:{minScore:.45,minMargin:.035},initializationMs,total:cases.length,summary:summarize(results),shared12:summarize(results.filter(r=>r.set==='shared12')),new28:summarize(results.filter(r=>r.set==='new28')),results},null,2))
const start=performance.now(); const index=await buildIndex({onBatch:(i,n,total)=>console.log(`[INDEX ${i+1}-${i+n}/${total}]`)}); initializationMs=Math.round(performance.now()-start);save()
for(const [i,[question,expected,set]] of cases.entries()){
 console.log(`[${i+1}/${cases.length}] ${question}`);const t=performance.now();let row
 try{const r=await classifyEmbedding(question,index);row={question,expected,set,...r,topPass:r.top===expected,pass:r.selected===expected,error:null}}catch(e){row={question,expected,set,top:null,selected:null,accepted:false,topPass:false,pass:false,error:e.message}}
 row.ms=Math.round(performance.now()-t);results.push(row);console.log(JSON.stringify(row));save()
}
console.log(JSON.stringify({summary:summarize(results),shared12:summarize(results.filter(r=>r.set==='shared12')),new28:summarize(results.filter(r=>r.set==='new28')),initializationMs},null,2));console.log(`Saved: ${file}`)
