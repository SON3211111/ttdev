// Offline development comparison. No SQL execution, RAG retrieval or Ollama calls.
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { INTENTS } from './assistant-intent-probe.mjs'
import { smallTalkKind } from './assistant-smalltalk.mjs'
import { orgQuestion, approvalQuestion, meetingQuestion, helpQuestion } from './assistant-insights.mjs'
import { decisionHistoryQuestion } from './assistant-decision-history.mjs'
import { workQuestion, assigneeWorkQuestion, expandAliases, urgentWords, asksWhichTeam } from './assistant-work-query.mjs'
import { classifyIntent, expressionSlots } from './assistant-slots.mjs'

// Snapshot of private predicates from the supplied team-assistant.mjs (not new rules).
// Only the offline benchmark uses these copies; production must not maintain a duplicate router.
const weeklyReportQuestion = /주간\s*(?:업무\s*)?보고/u
const allReportsQuestion = question => /보고서/u.test(question) && !/회의|결재|승인|작성|왜|변경|경위|요약|비교|누구/u.test(question)


const headcountWord = /인원|팀\s*원|구성\s*원|임?\s*직원|사원|사람|몇\s*명|총\s*원|머릿\s*수/u
const notHeadcount = /업무|회의|일정|프로젝트|담당|맡|진행|완료|참석|누구|이름|명단|TSK-\d/iu
const ownDepartment = /^(?:우리|내|저희)(?:\s*(?:부서|팀))?$/u
const allDepartments = /^(?:우리\s*)?(?:(?:회사|전사|전체|모든|각)\s*)*(?:부서|팀|조직)?(?:\s*별(?:로)?)?$/u
const companyWide = /총|전체|회사|전사|직원|사원/u
const subjectTail = /\s*(?:의|에는|에|은|는|총|전체|모두|합계|합쳐서)\s*$/u
const departmentName = /(?:팀(?:\s*\([^)]{1,20}\))?|연구소|본부|센터|지사|실)$/u

// 인원 단어 앞부분을 대상 부서로 읽는다. 어미는 보지 않고, 업무·회의·명단 질문은 제외한다.
// 반환: { all: true }(조회 가능한 전체) | { name } | null(인원수 질문 아님)
function headcountTarget(question) {
  const trimmed = question.replace(/\s*[?!.？！。]+$/u, '').trim()
  const word = trimmed.match(headcountWord)
  if (!word || trimmed.length > 60 || notHeadcount.test(trimmed)) return null
  const before = trimmed.slice(0, word.index)
  let subject = before.replace(/^(?:현재|지금)\s*/u, '').trim()
  while (subjectTail.test(subject)) subject = subject.replace(subjectTail, '').trim()
  if (/^팀/u.test(word[0]) && subject && !/\s$/u.test(before)) subject += '팀'
  if (!subject) return companyWide.test(trimmed) ? { all: true } : null
  if (ownDepartment.test(subject)) return { name: '우리팀' }
  if (allDepartments.test(subject)) return { all: true }
  subject = subject.replace(/(\S)\s*부서$/u, '$1')
  return departmentName.test(subject) ? { name: subject.replace(/\s/gu, '') } : null
}


const draftMinutes = /회의록?.{0,12}(?:초안|작성\s*중|임시\s*저장)|(?:초안|작성\s*중)인?\s*회의록?/u
const aggregateAsk = /팀\s*별|부서\s*별|담당자\s*별|팀원\s*별|사람\s*별|인원\s*별|누구\s*(?:거|꺼|것)|누가\s*(?:제일|가장)?\s*많|누구한테|(?:가장|제일)\s*(?:\S+\s*)?많|어느\s*팀|완료율|달성률|진척률|퍼센트|비율/u

const headcountRanking = question => /인원|구성원\s*수|사람\s*수|몇\s*명|직원\s*수/u.test(question) && !/업무|일정|회의|마감/u.test(question)
  && (/(?:가장|제일)\s*(?:많|적)/u.test(question) || expressionSlots(question).sort)
  ? /(?:가장|제일)\s*적|적은\s*순/u.test(question) ? 'least' : 'most' : null

// Map existing route signals into the experimental single-label taxonomy.
// This is a partial proxy for the real router: no DB entity resolution, context,
// compound execution, result-dependent fallback or full production routing.
export function ruleCandidate(question, today) {
  const q = expandAliases(question)
  const hit = (label, reason) => ({label, reason})
  const kind = smallTalkKind(q)
  if (kind || helpQuestion(q)) return hit('chat', kind ?? 'help')
  if (weeklyReportQuestion.test(q) || allReportsQuestion(q)) return hit('report', 'report predicate')
  if (headcountTarget(q) || headcountRanking(q)) return hit('org_count', 'headcount predicate')
  const intents = classifyIntent(q, {
    assignee: Boolean(assigneeWorkQuestion(q, null, null, today)),
    org: Boolean(orgQuestion(q)), meeting: Boolean(meetingQuestion(q)),
    approval: approvalQuestion(q) || draftMinutes.test(q),
    aggregate: aggregateAsk.test(q.replace(asksWhichTeam, ' ')),
  })
  const labels = {org:'org_list', approval:'approval', aggregate:'work_aggregate', meeting:'meeting', assignee:'work_list'}
  for (const {name} of intents) if (labels[name]) return hit(labels[name], `legacy signal:${name}`)
  if (urgentWords.test(q)) return hit('work_priority','urgent predicate')
  if (workQuestion(q, null, null, today)) return hit(expressionSlots(q).count ? 'work_count' : 'work_list','work parser')
  if (decisionHistoryQuestion(q)) return hit('document','decision history predicate (coarse mapping)')
  return hit(null, 'no explicit legacy candidate')
}

export function compareRows(rows, today) {
  return rows.map(row => {
    const rule = ruleCandidate(row.question, today)
    // Evaluate simple precedence, not a deployment policy. Never use expected to select.
    const ruleThenEmbedding = rule.label ?? row.embeddingTop
    const ruleThenFallback = rule.label ?? row.embeddingFirstFallback
    // An explicit unknown top candidate is preserved, unlike unconditional fallback.
    const preserveUnknown = rule.label ?? (row.embeddingTop === 'unknown' ? 'unknown' : row.embeddingFirstFallback)
    return {...row,rule,ruleThenEmbedding,ruleThenFallback,preserveUnknown}
  })
}
const count = (rows, fn) => rows.filter(fn).length
export function summarize(rows) {
  return {total:rows.length, ruleCovered:count(rows,r=>r.rule.label!==null),ruleCorrect:count(rows,r=>r.rule.label===r.expected),
    ruleWrong:count(rows,r=>r.rule.label!==null&&r.rule.label!==r.expected),
    llmCorrect:count(rows,r=>r.llm===r.expected),embeddingTopCorrect:count(rows,r=>r.embeddingTop===r.expected),
    existingFallbackCorrect:count(rows,r=>r.embeddingFirstFallback===r.expected),
    ruleThenEmbeddingCorrect:count(rows,r=>r.ruleThenEmbedding===r.expected),
    ruleThenFallbackCorrect:count(rows,r=>r.ruleThenFallback===r.expected),
    preserveUnknownCorrect:count(rows,r=>r.preserveUnknown===r.expected),
    allThreeOracleCorrect:count(rows,r=>[r.rule.label,r.llm,r.embeddingTop].includes(r.expected)),
    ruleRescuedBothWrong:count(rows,r=>r.rule.label===r.expected&&r.llm!==r.expected&&r.embeddingTop!==r.expected),
    ruleOverridesCorrectEmbedding:count(rows,r=>r.rule.label!==null&&r.rule.label!==r.expected&&r.embeddingTop===r.expected)}
}
function main(){
  const [input,today='2026-11-26']=process.argv.slice(2)
  if(!input||!/^\d{4}-\d{2}-\d{2}$/.test(today)||!Number.isFinite(Date.parse(today))||new Date(today).toISOString().slice(0,10)!==today) throw new Error('Usage: node team/assistant-rule-intent-compare.mjs <intent-compare.json> [YYYY-MM-DD]')
  const src=JSON.parse(readFileSync(input,'utf8')), rows=src.results
  if(!Array.isArray(rows)||src.total!==40||src.executed!==40||rows.length!==40||new Set(rows.map(r=>r.question)).size!==40||rows.some(r=>typeof r.question!=='string'||!r.question.trim()||r.error!==null||![r.expected,r.llm,r.embeddingTop,r.embeddingSelected,r.embeddingFirstFallback].every(v=>INTENTS.includes(v))))throw new Error('Expected complete successful 40-case intent comparison')
  const results=compareRows(rows,today)
  for(const [i,r] of results.entries()) console.log(`[${i+1}/${results.length}] ${r.question}\n${JSON.stringify({expected:r.expected,rule:r.rule,llm:r.llm,embedding:r.embeddingTop,ruleThenEmbedding:r.ruleThenEmbedding,ruleThenFallback:r.ruleThenFallback,preserveUnknown:r.preserveUnknown})}`)
  const summary={all:summarize(results),shared12:summarize(results.filter(r=>r.set==='shared12')),new28:summarize(results.filter(r=>r.set==='new28'))}
  const output=`rule-intent-compare-${Date.now()}.json`
  writeFileSync(output,JSON.stringify({source:input,today,note:'Development-only partial rule proxy, not live API accuracy. Oracle is not achievable accuracy. No SQL/RAG/model calls.',summary,results},null,2))
  console.log(JSON.stringify(summary,null,2));console.log(`Saved: ${output}`)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main()
