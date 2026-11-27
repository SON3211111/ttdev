import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {classifyAxisIntent,validateAxisIntent,routeCandidate} from './assistant-axis-intent.mjs'
// New development challenge set, not an independent final holdout.
// Expected routes are authored independently of the implementation; never sent to model.
export const CASES = Object.freeze([
 ['품질팀에 배정된 남은 작업 내역을 펼쳐 줘','work','list','sql'],
 ['품질팀에 배정된 남은 작업이 총 몇 건이지','work','count','sql'],
 ['품질팀과 생산팀 중 어느 쪽의 업무 처리율이 높아','work','aggregate','sql'],
 ['서버 교체 작업의 현재 진행 경과를 정리해 줘','work','summary','hybrid'],
 ['서버 교체 작업이 미뤄진 이유를 알려 줘','work','explain','hybrid'],
 ['내 담당 건 중 먼저 손봐야 할 것들을 추천해 줘','work','priority','sql'],
 ['장비 장애와 관련된 업무 기록을 찾아 줘','work','search','hybrid'],
 ['화요일에 예정된 회의 목록을 열어 줘','meeting','list','sql'],
 ['화요일에 예정된 회의가 총 몇 회야','meeting','count','sql'],
 ['지난 안전회의에서 논의된 내용을 요약해 줘','meeting','summary','hybrid'],
 ['안전회의에서 점검 주기를 바꾸기로 한 이유가 뭐야','meeting','explain','hybrid'],
 ['설비 정지 이슈가 언급된 회의록을 찾아 줘','meeting','search','hybrid'],
 ['운영팀이 제출한 월간 보고서 목록 보여 줘','report','list','sql'],
 ['운영팀이 제출한 월간 보고서 수가 궁금해','report','count','sql'],
 ['이번 달 운영 보고서의 핵심 내용을 압축해 줘','report','summary','hybrid'],
 ['고객 문의 대응 절차가 바뀌었다는 보고서 찾아 줘','report','search','hybrid'],
 ['월간 보고서에서 비용이 늘었다고 설명한 까닭은','report','explain','hybrid'],
 ['지원부서에 소속된 직원 이름을 전부 보여 줘','org','list','sql'],
 ['지원부서에 현재 재직 중인 직원은 몇 명이지','org','count','sql'],
 ['지원부서와 연구소의 소속 인원수를 비교해 줘','org','aggregate','sql'],
 ['아직 승인 대기 상태인 문서 목록을 보여 줘','approval','list','sql'],
 ['아직 승인 대기 상태인 문서 개수만 말해 줘','approval','count','sql'],
 ['출근 후 볼 수 있게 오늘의 업무 회의 주요 이슈를 종합해 줘','briefing','summary','hybrid'],
 ['우리 조직의 하루 현황을 큰 그림으로 정리해 줘','briefing','summary','hybrid'],
 ['업체와 협의한 보증 조건이 적힌 자료를 찾아 줘','document','search','rag'],
 ['기존 설치 방식이 변경된 배경을 기록에서 찾아 설명해 줘','document','explain','rag'],
 ['거래처 요구 사항에 관한 자료들의 공통 내용을 정리해 줘','document','summary','rag'],
 ['도움이 많이 됐네 좋은 하루 보내','chat','conversation','chat'],
 ['이 비서는 어떤 역할을 맡고 있나요','chat','conversation','chat'],
 ['안녕하세요 내일 예정된 회의 목록 부탁합니다','meeting','list','sql'],
 ['다른 얘긴데 오늘은 무슨 영화 볼까','chat','conversation','chat'],
 ['그것 말고 저번 거','unknown','unknown','defer'],
 ['아니 그거 있잖아','unknown','unknown','defer'],
 ['오늘 마감 업무 수와 내일 회의 목록을 각각 알려 줘','mixed','compound','decompose'],
 ['연구소 인원수와 결재 대기 건수 둘 다 보여 줘','mixed','compound','decompose'],
 ['지난달 지연 작업 건수를 세고 각각의 지연 원인도 설명해 줘','mixed','compound','decompose'],
 ['내 미완료 업무 중 다음 주 마감인 건만 목록으로 보여 줘','work','list','sql'],
 ['개발 업무 완료율을 지난달과 이번 달로 비교해 줘','work','aggregate','sql'],
 ['정기 회의에서 승인한 최종 결정 내용만 요약해 줘','meeting','summary','hybrid'],
 ['결재가 완료된 회의록의 수를 알려 줘','approval','count','sql'],
])
export function scoreRows(rows){
 const n=fn=>rows.filter(fn).length
 return {total:rows.length,domainCorrect:n(r=>r.actual?.domain===r.expected.domain),purposeCorrect:n(r=>r.actual?.purpose===r.expected.purpose),pairCorrect:n(r=>r.pairPass),routeCorrect:n(r=>r.routePass),errors:n(r=>r.error!==null),wrongRoute:n(r=>r.route!==null&&!r.routePass),deferredKnown:n(r=>r.route==='defer'&&r.expected.route!=='defer')}
}
async function main(){
 const model=process.argv[2]??'qwen2.5:1.5b'
 if(!['qwen2.5:1.5b','qwen2.5:3b'].includes(model))throw new Error('unsupported local model')
 const results=[],output=`axis-intent-probe-${model.split(':').at(-1)}-${Date.now()}.json`
 const save=()=>writeFileSync(output,JSON.stringify({model,total:CASES.length,executed:results.length,note:'New development challenge, not final holdout. Routes are provisional; no DB calls.',summary:scoreRows(results),results},null,2))
 for(const [i,[question,domain,purpose,expectedRoute]] of CASES.entries()){
  validateAxisIntent({domain,purpose}); const expected={domain,purpose,route:expectedRoute}
  console.log(`[${i+1}/${CASES.length}] ${question}`)
  const start=performance.now();let actual=null,route=null,error=null
  try{actual=await classifyAxisIntent(question,{model});route=routeCandidate(actual)}catch(e){error=e.message??String(e)}
  const row={question,expected,actual,route,error,ms:Math.round(performance.now()-start),pairPass:actual?.domain===domain&&actual?.purpose===purpose,routePass:route===expectedRoute}
  results.push(row);console.log(JSON.stringify(row));save()
 }
 console.log(JSON.stringify(scoreRows(results),null,2));console.log(`Saved: ${output}`)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main()
