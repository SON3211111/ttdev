import { createHash } from 'node:crypto'
import { query } from '../db/db.mjs'
import { ApiError, body, date, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'
import { canViewAll, canViewMeetings, canViewReports, requireUser } from './team-auth.mjs'
import { fuseRankings, mergeAssistantSources, rerankScores, sourceFingerprint, vectorHits } from './assistant-vector.mjs'
import { asksWhichTeam, assigneeWorkQuestion, expandAliases, companyWorkScope, dateFields, defaultScope, extractConditions, incompleteWorkConditions, normalizeQuestion, periodLabel, statuses, urgentWords, validateWorkContext, workPeriod, workQuestion, workStatusLabel } from './assistant-work-query.mjs'
import { workStatusMembers } from './assistant-query-plan.mjs'
import { approvalQuestion, helpQuestion, helpText, meetingQuestion, orgQuestion, readApprovals, readMeetings, readOrg } from './assistant-insights.mjs'
import { unassignedActiveCount, visibleTeamCounts, visibleTeamGroup } from './team-org.mjs'
import { decisionHistoryQuestion, readDecisionHistory } from './assistant-decision-history.mjs'
import { publishedTeamReport } from './team-reports.mjs'
import { clarificationReply, continueQuestion, interpretQuestion, validateClarification } from './assistant-dialogue.mjs'
import { smallTalkKind, smallTalkReply } from './assistant-smalltalk.mjs'
import { resolveTeam, resolveWorkSubject } from './assistant-entities.mjs'
import { conflictingDecisions, validCount, validEvidenceRow, verifiedCitations } from './assistant-evidence.mjs'
import { approvalTodo, classifyIntent, deadlineVerb, dueWords, expressionSlots, historyAsk, impliedOverdue, splitCompound, statusSlot, stripExpressions, workStatusSet } from './assistant-slots.mjs'
import { createMeetingTools } from './assistant-meeting-tools.mjs'
import { applyEvalFaults, evalFaults } from './assistant-eval-faults.mjs'
import { LlmRequestError, actionRequest, answerProblems, conditionsFromContext, followsUp, forecastRequest, legacyOnlyRequest, llmEngineOf, llmPlanRequests, llmWriteAnswer, meetingPlanFromRequest, planDoubts, samePlan, statusNotes, workPlanFromRequest } from './assistant-llm-path.mjs'
import { companyKey as companyNameKey } from './assistant-work-definitions.mjs'
import { llmV2Answer, llmV2Enabled } from './assistant-llm-v2-answer.mjs'
import { archEnabled } from './assistant-canonical.mjs'
import { requirementCoverage, requirementSpec } from './assistant-requirements.mjs'
import { collectPart, collectResults, collectedParts, endConversation, previousResult, recordTurn, validConversation } from './assistant-result-store.mjs'
import { analyzeWorkRequests, checkCandidate, verifyWorkRequests } from './assistant-request-analysis.mjs'
import { answerMeetingCount, answerMeetingList, parseMeetingDigestRequest } from './assistant-meeting-count.mjs'
import { filtersFromWorkPlan, independentWorkQuestion, isWorkCorrection, normalizeWorkText, pendingNotes, planWorkQuestion, workPlanFromFilters } from './assistant-work-plan.mjs'
import { QueryPlanError, validateQueryPlan } from './assistant-query-plan.mjs'
import { applyPlanEdits, periodKeys, planFields, planView, validatePlanEdits } from './assistant-plan-edit.mjs'
import { assignCandidates, briefing, delayRisk, generatedReport, meetingDigest, monthRange, plannerSkill, reviewWorkRecords, weekRange, weekSchedule, workload, workPlan } from './assistant-planner.mjs'
import { analyzeText } from '../nlu/runtime/analyze.mjs'
import { clarificationTurn, companyScopeChange, contentWord, exclusionMentioned, exclusionStatusGuard, exclusionTargets, withoutExcludedTargets,unregisteredCompanies, describeStatus, stateLock, effectiveStatus, interpretation, mergeFollowup, nluEngine, previousResultReference, overrideText, relatedTarget, removalOps, renumberTeam, resolveWorkScope, searchTarget, statusKeyOf, stripCorrection, thresholds, unexplainedWords, validateOverride, wholeAssigneeScope, workFiltersFromFrame, workTitleModifier } from './assistant-frame.mjs'
import { composeOrder, extractExclusions, isClarificationAnswer, judgeableTools, judgeTool, llmRoles, selectCandidate, warmLlm } from './assistant-llm-roles.mjs'
import { accessDecision, mentionsPersonalRecord, personalWorkOwner } from './assistant-access.mjs'
import { logTrace, mask, newTraceId, recordFeedback, traceChain } from './assistant-nlu-log.mjs'
import { nearestVerified } from './assistant-verified.mjs'
import { enforceContract } from './assistant-contract.mjs'
import { applyCoverage, asksAssignee, evaluativeAnswer, executedTool as coverageTool, personRanking } from './assistant-coverage.mjs'
import { kindsOfTool, phraseCoverage } from './assistant-phrase-coverage.mjs'
import { requestSpec } from './assistant-request-spec.mjs'
import { polarityGuard } from './assistant-polarity.mjs'
import { AGENT_LIMITS, agentTools, cueTools, decideToolJudgment, exclusionClauses, mentionedCompanies, nluToolCandidates, onboardingQuestion, planQuestion, recordReviewChoices, recordReviewIntent, statusOnlyReply, summaryFacts, resolvePendingReply, stripJosa, subjectJosa, unsupportedWorkInference, validateAgentState, workLead } from './assistant-agent.mjs'

// 업무 Plan 경로(PHASE 1). ASSISTANT_WORK_PLAN_V1=false로 기존 workQuestion 경로로 되돌린다.
const workPlanEnabled = () => process.env.ASSISTANT_WORK_PLAN_V1 !== 'false'

const executeMeetingCount = createMeetingTools({ query, canViewAll: canViewMeetings })

const weeklyReportQuestion = /주간\s*(?:업무\s*)?보고/u
const allReportsQuestion = question => /보고서/u.test(question) && !/회의|결재|승인|작성|왜|변경|경위|요약|비교|누구/u.test(question)

async function readWeeklyReport(db, user, question, today) {
  const { team, period } = extractConditions(question, { today })
  const beforeReport = question.split(weeklyReportQuestion, 1)[0]
  const department = extractConditions(beforeReport, { today }).words.join('')
  const selected = team?.replace(/\s/gu, '') || department || (user.teamId ? '우리팀' : null)
  const reply = (answer, sources = []) => ({ kind: 'weeklyReport', answer, sources, unavailable: false })
  if (!selected) return reply('어느 팀의 주간 업무보고를 보시겠어요?')
  if (period?.endsWith('Month') || /^\d{4}-\d{2}$/u.test(period ?? '')) return reply('주간 업무보고를 확인할 주차나 날짜를 알려주세요.')
  const [day] = workPeriod(period ?? 'thisWeek', today)
  const [week, end] = workPeriod('thisWeek', day)
  const [target] = await visibleTeamCounts(db, user, selected, { can: canViewReports })
  if (!target) return reply('열람 가능한 팀에서 요청하신 팀을 찾지 못했습니다.')
  const title = `${target.name} 주간 업무보고`
  const report = await publishedTeamReport(db, week, target.id)
  if (!report) return reply(`${week} ~ ${end} 주차에 게시된 ${title}가 없습니다.`)
  const lines = [['금주', report.accomplishments], ['차주', report.nextPlan]]
    .filter(([, content]) => content?.trim()).map(([label, content]) => `${label} — ${content}`)
  return reply([`${title} (${week} ~ ${end})`, ...lines].join('\n'), [{
    route: `team-reports?kind=personal&date=${week}&team=${target.id}`,
    title, context: target.name, date: week, excerpt: lines.join('\n'),
  }])
}

const factQuestion = /몇\s*(?:건|개|명|퍼센트|번)|비율|퍼센트|완료율|평균|합계|총합|통계|순위|누가|누구|팀장|명단|결재|승인\s*대기|실적/u
const commonWords = new Set(['일정', '업무', '회의', '언제', '언제였지', '어떻게', '알려줘', '찾아줘', '있어', '뭐야', '정리해줘', '진행', '지금', '내용'])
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
  // 직책 제외("대표 빼고 전체 인원"): 제외할 직책은 조건으로 따로 두고 대상 부서 해석에서는 뺀다.
  const roleExclusion = trimmed.match(/(?<role>대표|본부장|팀장|임원)\s*(?:님)?\s*(?:은|는|을|를)?\s*(?:빼고|제외(?:하고|한)?)/u)
  const excludeTitles = roleExclusion ? [roleExclusion.groups.role] : []
  const before = trimmed.slice(0, word.index).replace(roleExclusion?.[0] ?? '\u0000', ' ')
  let subject = before.replace(/^(?:현재|지금)\s*/u, '').trim()
  while (subjectTail.test(subject)) subject = subject.replace(subjectTail, '').trim()
  if (/^팀/u.test(word[0]) && subject && !/\s$/u.test(before)) subject += '팀'
  const withRoles = target => target && excludeTitles.length ? { ...target, excludeTitles } : target
  if (!subject) return withRoles(companyWide.test(trimmed) ? { all: true } : null)
  if (ownDepartment.test(subject)) return withRoles({ name: '우리팀' })
  if (allDepartments.test(subject)) return withRoles({ all: true })
  subject = subject.replace(/(\S)\s*부서$/u, '$1')
  return withRoles(departmentName.test(subject) ? { name: subject.replace(/\s/gu, '') } : null)
}

export const assistantSourceRows = `(
      SELECT CASE WHEN w.personal_owner_id IS NULL THEN CONCAT('work/',w.id,'?team=',w.team_id)
                  ELSE CONCAT('personal-work/',w.id) END AS route,
        w.id AS workId, w.personal_owner_id AS owner, w.team_id AS team,
        a.name AS assigneeName, w.status AS workStatus, w.start_date AS starts, w.completed_date AS completed, NULL AS approvalStatus,w.company,
        w.title, COALESCE(t.name,N'개인 캘린더') AS context, CONVERT(char(10),w.due_date,23) AS [date],
        CONCAT_WS(N' · ', NULLIF(w.company,N''), CONCAT(N'담당자 ',a.name),
          CONCAT(N'기간 ',CONVERT(char(10),w.start_date,23),N' ~ ',CONVERT(char(10),w.due_date,23)),
          CASE w.status WHEN 'DONE' THEN N'완료' WHEN 'IN_PROGRESS' THEN N'진행 중' ELSE N'대기' END,
          NULLIF(w.notes,N'')) AS excerpt,
        CONCAT_WS(N' · ', NULLIF(w.company,N''), NULLIF(w.notes,N'')) AS body,w.assignee_id AS assigneeId
      FROM team_work w JOIN team_users a ON a.id=w.assignee_id LEFT JOIN teams t ON t.id=w.team_id
      WHERE w.deleted_at IS NULL AND (w.team_id IS NOT NULL OR w.personal_owner_id IS NOT NULL)
      UNION ALL
      SELECT CONCAT('team-reports?kind=',m.kind,'&date=',CONVERT(char(10),m.meeting_date,23),'&team=',m.team_id),
        NULL,NULL,m.team_id,NULL,NULL,NULL,NULL,m.approval_status,NULL,
        CONCAT(CONVERT(char(10),m.meeting_date,23),CASE m.kind WHEN 'daily' THEN N' 일일회의' ELSE N' 주간회의' END),
        t.name, CONVERT(char(10),m.meeting_date,23),
        CONCAT_WS(NCHAR(10), CASE WHEN m.agenda<>N'' THEN CONCAT(N'안건: ',CONVERT(nvarchar(max),m.agenda)) END,
          CASE WHEN m.decisions<>N'' THEN CONCAT(N'결정: ',m.decisions) END,
          CASE WHEN m.followups<>N'' THEN CONCAT(N'후속 조치: ',m.followups) END),
        NULL,NULL
      FROM team_meetings m JOIN teams t ON t.id=m.team_id
    )`

// 업무 줄(workId 있음)과 회의록 줄은 다른 팀을 볼 권한이 따로다(2026-12-30).
const visibleTo = '(v.owner=@owner OR (v.owner IS NULL AND ((v.team IS NOT NULL AND ((v.workId IS NOT NULL AND @allTeams=1) OR (v.workId IS NULL AND @allMeetings=1))) OR v.team=@team)))'
const viewerScope = user => ({ owner: user.id, team: user.teamId, allTeams: canViewAll(user) ? 1 : 0, allMeetings: canViewMeetings(user) ? 1 : 0 })
const sourceFields = 'v.route,v.title,v.context,v.[date],v.excerpt,v.approvalStatus'
const referencePrefix = /^(?:그거|그건|그\s*(?:업무|일정|회의|건))(?:는|은|이|가|의)?(?=\s|[?!.]|$)/u
const sourceRoute = /^(?:work\/\d+\?team=\d+|personal-work\/\d+|team-reports\?kind=(?:daily|weekly|personal)&date=\d{4}-\d{2}-\d{2}&team=\d+)$/u

function referencesOf(value) {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 5 || value.some(route => typeof route !== 'string' || route.length > 100 || !sourceRoute.test(route))) {
    validate('references')
  }
  return [...new Set(value)]
}

async function linkedSource(db, user, route, teamName = null) {
  const [source] = await query(db, `SELECT ${sourceFields} FROM ${assistantSourceRows} v
    WHERE ${visibleTo} AND ${teamMatch} AND v.route=@route`,
  { ...viewerScope(user), route, teamKey: teamName?.replace(/\s/gu, '') ?? null })
  return source
}

function relevantExcerpt(excerpt, terms) {
  if (excerpt.length <= 1200) return excerpt
  const normalized = excerpt.toLocaleLowerCase('ko-KR')
  const position = terms.map(term => normalized.indexOf(term.toLocaleLowerCase('ko-KR'))).find(index => index >= 0) ?? 0
  const start = Math.max(0, position - 240)
  return excerpt.slice(start, start + 1200)
}

const approvalLabels = { APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' }

function evidenceFor(question, sources, terms) {
  const decisionQuestion = /확정|결정|승인|변경|바뀌|바뀐/u.test(question) && !/초안|처음\s*제안/u.test(question)
  const ordered = decisionQuestion
    ? [...sources].sort((first, second) => Number(second.approvalStatus === 'APPROVED') - Number(first.approvalStatus === 'APPROVED'))
    : sources
  return ordered.slice(0, 3).map(({ route, title, context, date, excerpt, approvalStatus }) => ({
    route, title, context, date, approvalStatus, recordState: approvalLabels[approvalStatus], excerpt: relevantExcerpt(excerpt, terms).slice(0, 600),
  }))
}

const isWorkSource = source => /^(?:work|personal-work)\//u.test(source.route)

// 업무 원문 발췌는 원문 뷰가 만든 고정 형식입니다: [업체 · ]담당자 이름 · 기간 시작 ~ 마감 · 상태[ · 메모]
const workExcerpt = /^(?:(?<company>[^·\n]+?) · )?담당자 (?<owner>[^·\n]+?) · 기간 (?<start>\d{4}-\d{2}-\d{2}) ~ (?<due>\d{4}-\d{2}-\d{2}) · (?<status>완료|진행 중|대기)(?: · (?<notes>[\s\S]*))?$/u
const workPageSize = 10
const staleWorkPage = () => Response.json({ message: '업무 목록이 변경됐습니다. 질문을 다시 보내 주세요.' }, { status: 409 })

// all: 전체 결과를 한 번에 보낸다(v2 경로). 화면이 10건씩 펼치므로 더 보기에 서버를 다시 부르지 않는다(2026-12-07).
function workPage(result, cursor, countOnly, { all = false } = {}) {
  // 전체 결과(페이지로 자르기 전)를 이번 턴의 결과 집합으로 모은다(더 보기 요청은 보관하지 않는다).
  if (!cursor) collectPart(result, result.plan)
  const { workList: _workList, sources, ...answer } = result
  const byStatus = { done: 0, progress: 0, waiting: 0 }
  const hash = createHash('sha256')
  let personal = false
  for (const source of sources) {
    const state = workExcerpt.exec(source.excerpt)?.groups.status
    const key = { 완료: 'done', '진행 중': 'progress', 대기: 'waiting' }[state]
    if (key) byStatus[key]++
    personal ||= source.route.startsWith('personal-work/')
    hash.update(JSON.stringify([source.route, source.date, state]))
  }
  const snapshot = hash.digest('hex')
  const offset = cursor?.offset ?? 0
  if (cursor && (countOnly || cursor.snapshot !== snapshot || offset >= sources.length)) return staleWorkPage()
  // 건수 질문도 건수 밑에 앞 10건을 보인다(2026-12-07 사용자 요청: ‘대기 6건’이면 그 6건을 바로 아래에). 더 보기는 목록 질문에서만.
  const page = all ? sources : sources.slice(offset, offset + workPageSize)
  const next = offset + page.length
  return Response.json({ ...answer, ...(countOnly && { presentation: 'count' }), sources: page, workSummary: {
    total: sources.length, byStatus, displayed: page.length, nextCursor: !all && !countOnly && next < sources.length ? { offset: next, snapshot } : null,
    ...(countOnly && { referenceRoutes: sources.slice(0, 5).map(source => source.route) }),
  } }, { headers: personal ? { 'X-Assistant-Private-Work': '1' } : undefined })
}
const shortDate = date => `${+date.slice(5, 7)}월 ${+date.slice(8, 10)}일`

// 찾은 원문을 문장으로 요약합니다. 원문에 적힌 값(담당자·마감일·상태·결정)만 쓰고 모델은 부르지 않습니다.
export function recordEvidence(sources, today = seoulToday(), question = '') {
  const items = sources.slice(0, 5).map(source => ({ source, work: isWorkSource(source) ? source.excerpt.match(workExcerpt)?.groups : null }))
  const describe = ({ source, work }) => {
    if (!work) {
      const decision = source.excerpt.split('\n').find(line => line.startsWith('결정:')) ?? source.excerpt.split('\n')[0] ?? ''
      const state = approvalLabels[source.approvalStatus]
      return `‘${source.title}’(${source.context}${state ? ', ' + state : ''}) — ${decision.length > 300 ? decision.slice(0, 300) + '…' : decision}`
    }
    if (work.due !== source.date) {
      return `‘${source.title}’(${source.context}) — 조회 결과와 원문에 표시된 마감일이 서로 다릅니다.`
    }
    const when = work.status === '완료' ? `${shortDate(work.due)} 마감, 완료` : `${shortDate(work.due)} 마감(${dueText(work.due, today)}), ${work.status}`
    return `‘${source.title}’(${source.context}, ${work.owner} 담당) — ${when}`
  }
  const top = items[0]
  const completed = /(?:^|\s)완료|끝낸|끝난/u.test(question) && !/미\s*완료|완료\s*포함/u.test(question)
  const historical = /어제|지난|과거/u.test(question)
  const repeats = items.filter(item => item.work && top.work && item.source.title === top.source.title
    && item.source.context === top.source.context && item.work.company === top.work.company
    && item.work.due === item.source.date)
  const distance = item => daysBetween(today, item.source.date)
  const priority = item => completed ? Number(item.work.status !== '완료')
    : historical ? Number(distance(item) > 0) : Number(item.work.status === '완료')
  const lead = repeats.sort((a, b) => priority(a) - priority(b) || Math.abs(distance(a)) - Math.abs(distance(b))
    || b.source.date.localeCompare(a.source.date))[0] ?? top
  const works = items.filter(item => item.work)
  const counts = ['진행 중', '대기', '완료'].map(status => [status, works.filter(item => item.work.status === status).length]).filter(([, n]) => n)
  const head = items.length === 1 ? '관련 기록 1건을 찾았습니다.' : `관련 기록 ${items.length}건을 찾았습니다${works.length > 1 ? `(업무 ${counts.map(([s, n]) => `${s} ${n}건`).join(', ')})` : ''}.`
  const note = lead.work?.notes && lead.work.due === lead.source.date ? ` 내용: ${lead.work.notes.slice(0, 120)}` : ''
  const lines = items.filter(item => item !== lead).map(item => '· ' + describe(item))
  if (conflictingDecisions(sources)) return [
    '관련 기록의 결정 내용에 차이가 있어 하나의 결론으로 확인하기 어렵습니다. 기록별 내용은 다음과 같습니다.',
    ...items.map(item => '· ' + describe(item)),
  ].join('\n')
  return [head, `가장 관련 높은 기록은 ${describe(lead)}입니다.${note}`, ...(lines.length ? ['그 밖의 기록:', ...lines] : [])].join('\n')
}

const inconsistentSql = (kind, criteria, sources = []) => ({ kind, criteria, sources, unavailable: false,
  answer: '조회 결과 일부를 검증하지 못해 전체 건수나 상태를 확정할 수 없습니다.' })

function workEvidenceMatches(row, status, range, dateField, today) {
  if (!validEvidenceRow(row)) return false
  const work = row.excerpt.match(workExcerpt)?.groups
  if (!work) return true
  if (work.due !== row.date || (status === 'open' && work.status === statuses.done)
    || (status === 'overdue' && (work.status === statuses.done || row.date >= today))
    || (typeof status === 'object' && !workStatusMembers(status).some(state => statuses[state] === work.status))
    || (['done', 'waiting', 'progress'].includes(status) && work.status !== statuses[status])) return false
  if (!range || dateField === 'completed') return true
  const [from, to] = range
  if (dateField === 'overlap') return (!to || work.start <= to) && (!from || work.due >= from)
  const target = dateField === 'start' ? work.start : work.due
  return (!from || target >= from) && (!to || target <= to)
}

function diagnostics() {
  const start = performance.now()
  const spans = []
  return {
    async measure(name, operation) {
      const began = performance.now()
      try { return await operation() } finally { spans.push(`${name};dur=${(performance.now() - began).toFixed(1)}`) }
    },
    finish(response, mode, outcome = 'answered') {
      response.headers.set('X-Assistant-Mode', mode)
      response.headers.set('X-Assistant-Outcome', outcome)
      response.headers.set('Server-Timing', [...spans, `total;dur=${(performance.now() - start).toFixed(1)}`].join(', '))
      if (Number.isFinite(this.score)) response.headers.set('X-Assistant-Score', this.score.toFixed(4))
      if (this.intent) response.headers.set('X-Assistant-Intent', this.intent)
      return response
    },
  }
}

// 생성 한도에 걸려 문장 중간에서 끊긴 답은 마지막으로 끝난 문장까지만 쓴다. 답 전체를 감싼 따옴표도 벗긴다.
export function completeSentences(raw) {
  let answer = raw.trim().slice(0, 2500).replace(/^["“](.*)["”]$/su, '$1').trim()
  // 작은 모델이 지시를 어기고 붙이는 인사말·자기소개 문장을 앞에서 걷어낸다.
  const preamble = /^(?:안녕하세요[^.!?\n]*[.!?]?|[^.!?\n]{0,40}(?:비서|담당자|팀)입니다[.!?]|저는[^.!?\n]{0,60}(?:있습니다|입니다)[.!?]|당신의 질문에 대한 답변은 다음과 같습니다\s*[:.]?)\s*/u
  for (let i = 0; i < 3 && preamble.test(answer); i++) answer = answer.replace(preamble, '').trim()
  if (answer && !/[.!?。)]$/u.test(answer)) {
    const end = Math.max(...['.', '!', '?', '。'].map(mark => answer.lastIndexOf(mark)))
    if (end > 0) answer = answer.slice(0, end + 1)
  }
  return answer || null
}

// 팀 이름은 공백을 무시하고 비교한다. '우리팀'은 질문자 팀, 정확히 같은 팀이 없는 'OO팀'은 이름 앞부분이 같은 팀 묶음이다.
const teamMatch = `(@teamKey IS NULL OR (v.owner IS NULL AND (
  REPLACE(v.context,N' ',N'')=@teamKey
  OR (@teamKey=N'우리팀' AND v.team=@team)
  OR (RIGHT(@teamKey,1)=N'팀' AND LEN(@teamKey)>2 AND NOT EXISTS (SELECT 1 FROM teams x WHERE REPLACE(x.name,N' ',N'')=@teamKey)
    AND LEFT(REPLACE(v.context,N' ',N''),LEN(@teamKey)-1)=LEFT(@teamKey,LEN(@teamKey)-1)))))`

// v2 부서 근거용: 등록 부서 id·이름
const knownTeams = db => query(db, 'SELECT id, name FROM teams')

async function knownTeam(db, teamName) {
  const [row] = await query(db, `SELECT TOP (1) 1 AS found FROM teams x WHERE REPLACE(x.name,N' ',N'')=@teamKey
    OR (RIGHT(@teamKey,1)=N'팀' AND LEN(@teamKey)>2 AND LEFT(REPLACE(x.name,N' ',N''),LEN(@teamKey)-1)=LEFT(@teamKey,LEN(@teamKey)-1))`,
  { teamKey: teamName.replace(/\s/gu, '') })
  return Boolean(row)
}

// 조직에 등록된 이름을 기준으로 '솔루션 개발2팀'처럼 중간에 끼어든 공백을 제거한다.
async function normalizeMentionedTeam(db, question) {
  const teams = await query(db, 'SELECT name FROM teams ORDER BY LEN(name) DESC,id')
  for (const { name } of teams) {
    const key = name.replace(/\s/gu, '')
    const letters = [...key].map(char => RegExp.escape(char)).join('\\s*')
    const mention = new RegExp(`(^|\\s)${letters}(?:에서는|에서|에는|의|에|은|는|이|가)?(?=$|[\\s?!.,？！。]|오늘|내일|어제|이번|다음|지난|미완료|완료|진행|대기|예정|업무)`, 'u')
    if (mention.test(question)) return question.replace(mention, (_match, prefix) => prefix + key + ' ')
  }
  // 등록 이름의 고유한 끝부분만 말한 경우("연구소" → 기업부설연구소). 다른 팀과 겹치지 않는 3자 이상 한글 끝부분만 인정한다.
  const keys = teams.map(({ name }) => name.replace(/\s/gu, ''))
  for (const key of keys) {
    for (let i = 1; i <= key.length - 3; i++) {
      const tail = key.slice(i)
      if (!/^[가-힣]+$/u.test(tail) || keys.filter(other => other.endsWith(tail)).length !== 1) continue
      const mention = new RegExp(`(^|\\s)${tail}(?:에서는|에서|에는|의|에|은|는|이|가)?(?=$|[\\s?!.,？！。])`, 'u')
      if (mention.test(question)) return question.replace(mention, (_match, prefix) => prefix + key + ' ')
    }
  }
  return question
}
// 데모처럼 'OOO (팀명)' 형식으로 저장된 이름도 같은 사람으로 본다.
const assigneeMatch = "(@name IS NULL OR v.assigneeName=@name OR v.assigneeName LIKE @name+N' (%')"

// 업무 조회 조건을 SQL로 바꾼다. 목록·집계·완료율이 같은 조건을 쓴다.
function workFilter(user, filters, today, { ignoreStatus = false, dateFieldOverride = null, entities = {}, periodBounds = null, exact = false } = {}) {
  const { name, team: teamName, keyword, exclude, status } = filters
  const company = teamName === companyWorkScope
  const { period } = filters
  const range = periodBounds ?? workPeriod(period, today)
  const dateField = dateFieldOverride ?? (!periodBounds && filters.dateField === 'overlap' && status === 'done' ? 'completed' : filters.dateField)
  const statusSql = { open: "v.workStatus<>'DONE'", done: "v.workStatus='DONE'",
    waiting: "v.workStatus='WAITING'", progress: "v.workStatus='IN_PROGRESS'", overdue: "v.workStatus<>'DONE' AND v.[date]<@today", all: '1=1' }
  const workStates = typeof status === 'object'
    ? JSON.stringify(workStatusMembers(status).map(state => ({ done: 'DONE', waiting: 'WAITING', progress: 'IN_PROGRESS' })[state]))
    : null
  // 기한 초과는 상태와 독립 조건이다(예: 대기 + 기한 초과).
  const stateClause = (workStates ? 'v.workStatus IN (SELECT value FROM OPENJSON(@workStates))' : statusSql[status]) + (filters.overdue && status !== 'overdue' ? " AND v.workStatus<>'DONE' AND v.[date]<@today" : '')
    + (filters.notOverdue && !filters.overdue && status !== 'overdue' ? " AND v.workStatus<>'DONE' AND v.[date]>=@today" : '')
  const [from, to] = range ?? []
  const column = { due: 'v.[date]', start: 'v.starts', completed: 'v.completed' }[dateField]
  const dateSql = dateField === 'overlap'
    ? [to && 'v.starts<=@to', from && 'v.[date]>=@from'].filter(Boolean).join(' AND ')
    : from && to ? `${column} BETWEEN @from AND @to` : from ? `${column}>=@from` : `${column}<=@to`
  // 확정 경로(v3): 확정 계획의 검색어 그대로 하나의 본문 검색어로 쓴다(답의 ‘포함’ 표시와 같은 조건, Codex A5 검토)
  const keywords = keyword ? (exact ? [keyword] : keyword.split(' ').slice(0, 2)) : []
  const containsKeywords = keywords.map((_, i) => `(CHARINDEX(@kw${i},v.title)>0 OR CHARINDEX(@kw${i},v.excerpt)>0)`).join(' AND ')
  // 열람 가능한 업무에 등록된 정확한 업체명이면 업체 필드로 보고, 메모에 그 이름이 언급된 다른 업체는 제외한다.
  const explicitCompanies = filters.companies?.length || filters.excludeCompanies?.length
  const matchKeyword = exact || explicitCompanies ? (keyword ? `AND ${containsKeywords}` : '')
    : entities.company ? "AND REPLACE(v.company,N' ',N'')=@companyKey" : keyword ? `AND (REPLACE(v.company,N' ',N'')=@companyKey OR (
    NOT EXISTS (SELECT 1 FROM team_work c WHERE c.deleted_at IS NULL AND REPLACE(c.company,N' ',N'')=@companyKey
      AND (c.personal_owner_id=@owner OR (c.personal_owner_id IS NULL AND ((@allTeams=1 AND c.team_id IS NOT NULL) OR c.team_id=@team))))
    AND ${containsKeywords}))` : ''
  const assignee = entities.person ? 'v.assigneeId=@assigneeId' : assigneeMatch
  const team = entities.team ? 'v.team=@resolvedTeam AND v.owner IS NULL'
    : entities.teamIds ? "v.team IN (SELECT id FROM OPENJSON(@resolvedTeams) WITH (id int '$')) AND v.owner IS NULL"
      : company ? 'v.owner IS NULL' : teamMatch
  const sql = `${visibleTo} AND v.workId IS NOT NULL AND ${assignee} AND ${team}
    ${filters.companies?.length ? 'AND v.company IN (SELECT value FROM OPENJSON(@companies))' : ''}
    ${filters.excludeCompanies?.length ? "AND REPLACE(COALESCE(v.company,N''),N' ',N'') NOT IN (SELECT value FROM OPENJSON(@excludedCompanies))" : ''}
    ${filters.personal === 'only' ? 'AND v.owner=@owner' : ''}
    ${matchKeyword}
    ${exclude ? 'AND CHARINDEX(@exclude,v.title)=0 AND CHARINDEX(@exclude,v.excerpt)=0' : ''}
    AND ${ignoreStatus ? '1=1' : stateClause}${range ? ' AND ' + dateSql : ''}`
  const params = { ...viewerScope(user), name, teamKey: company ? null : teamName?.replace(/\s/gu, '') ?? null, today, exclude,
    ...(filters.companies?.length && { companies: JSON.stringify(filters.companies) }),
    ...(filters.excludeCompanies?.length && { excludedCompanies: JSON.stringify(filters.excludeCompanies.map(name => name.replace(/\s/gu, ''))) }),
    ...(workStates && !ignoreStatus ? { workStates } : {}),
    ...(entities.person ? { assigneeId: entities.person.id } : {}), ...(entities.team ? { resolvedTeam: entities.team.id } : {}),
    ...(entities.teamIds ? { resolvedTeams: JSON.stringify(entities.teamIds) } : {}),
    ...(keyword ? { companyKey: keyword.replace(/\s/gu, '') } : {}),
    ...Object.fromEntries(keywords.map((word, i) => ['kw' + i, word])), ...(from && { from }), ...(to && { to }) }
  const dates = from && to ? from === to ? from : `${from} ~ ${to}` : from ? `${from}부터` : `${to}까지`
  const rangeLabel = range && `${periodLabel(period)} ${dateFields[dateField]} (${dates})`
  const criteria = [name, teamName, filters.personal === 'only' && '개인 업무', filters.companies?.join(' 또는 '), filters.excludeCompanies?.length && `업체 ‘${filters.excludeCompanies.join(', ')}’ 제외`, keyword && `‘${keyword}’ 포함`, exclude && `‘${exclude}’ 제외`, rangeLabel,
    !ignoreStatus && workStatusLabel(status), !ignoreStatus && filters.overdue && status !== 'overdue' && '기한 초과', !ignoreStatus && filters.notOverdue && !filters.overdue && '마감일 오늘 이후(기한 미도래)'].filter(Boolean)
  return { sql, params, range, criteria, period, dateField }
}

// 기간·상태 밖에서도 검색어가 같은 열람 범위의 업무와 일치하는지 확인한다.
async function recognizedWorkKeyword(db, user, filters, today, entities) {
  if (entities.company) return true
  const { sql, params } = workFilter(user, { ...filters, period: null, status: 'all' }, today, { entities })
  const [match] = await query(db, `SELECT TOP (1) 1 AS matched FROM ${assistantSourceRows} v WHERE ${sql}`, params)
  return Boolean(match)
}

// exact(v3 확정 실행 계획): 계획을 그대로 실행한다. 팀 열람 권한·담당자 확인은 그대로 하고, 질문 원문으로 업체 여부·‘내’·검색어의 뜻을 다시 정하지 않는다.
async function prepareWork(db, user, filters, question, companyOnlyOverride = null, { exact = false } = {}) {
  const scoped = filters.team && !['우리팀', companyWorkScope].includes(filters.team)
    ? await resolveTeam(db, user, filters.team) : {}
  if (scoped.denied) return { reply: { kind: 'assignment', sources: [], unavailable: false,
    answer: '열람 권한이 없는 팀입니다. 소속 팀과 본인 개인 업무만 볼 수 있습니다.' } }
  if (scoped.issue) return { reply: clarificationReply(question, 'team', scoped.issue === 'ambiguous'
    ? '여러 부서가 일치합니다. 번호를 포함한 부서 이름을 알려주세요.' : '열람 범위에서 그 이름과 일치하는 부서를 확인하지 못했습니다. 부서 이름을 확인해 주세요.') }
  const companyOnly = exact ? false : companyOnlyOverride ?? (/업체|고객사|거래처/u.test(question) && !!filters.keyword && !filters.name)
  const selectedTeam = filters.team === '우리팀' ? user.teamId : scoped.team?.id
  const teamIds = selectedTeam ? [selectedTeam] : scoped.teamIds
  const self = exact ? filters.name === user.name : filters.name && extractConditions(question, { viewerName: user.name }).self
  const subject = self ? { person: { id: user.id } }
    : await resolveWorkSubject(db, user, { ...filters, teamIds, ...((exact || filters.companies?.length || filters.excludeCompanies?.length) && { keyword: null }) }, { companyOnly })
  if (subject.issue) {
    const message = {
      'ambiguous-person': '같은 이름의 담당자가 여러 명입니다. 어느 팀 소속인지 알려주세요.',
      'missing-person': '열람 범위에서 그 이름과 일치하는 담당자를 확인하지 못했습니다. 이름이나 소속 팀을 알려주세요.',
      'ambiguous-company': '일치하는 업체가 여러 곳입니다. 업체의 전체 이름을 알려주세요.',
      'missing-company': '열람 범위의 업무에서 해당 업체명을 확인하지 못했습니다. 업체 이름을 확인해 주세요.',
    }[subject.issue]
    return { reply: clarificationReply(question, subject.issue === 'ambiguous-person' ? 'team' : 'subject', message) }
  }
  return {
    filters: { ...filters, team: scoped.team?.name ?? filters.team, name: subject.person ? filters.name ?? filters.keyword : filters.name,
      keyword: subject.person && !filters.name ? null : subject.company ?? filters.keyword },
    entities: { ...scoped, ...subject },
  }
}

function unclearWork(question, words, criteria) {
  return { ...clarificationReply(question, 'subject',
    `조회 조건에서 ‘${words}’가 어떤 업무나 업체를 가리키는지 확인하지 못했습니다. 업체명이나 업무 제목을 한 번 더 알려주세요.`),
    criteria }
}

const daysBetween = (from, to) => Math.round((new Date(to + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000)
const dueText = (date, today) => {
  const days = daysBetween(today, date)
  return days < 0 ? `${-days}일 지남` : days === 0 ? '오늘 마감' : `${days}일 남음`
}

// 사용자가 쓴 팀 표기('우리팀', '솔루션개발2팀')를 조직의 실제 팀 이름으로 바꿔 보여준다.
async function teamLabel(db, user, teamName) {
  if (!teamName) return null
  if (teamName === companyWorkScope) return canViewAll(user) ? companyWorkScope : '열람 가능한 소속 팀'
  const rows = await query(db, "SELECT name FROM teams WHERE REPLACE(name,N' ',N'')=@key OR (@key=N'우리팀' AND id=@team)",
    { key: teamName.replace(/\s/gu, ''), team: user.teamId })
  return rows.length === 1 ? rows[0].name : teamName
}

// 비관리자가 다른 팀을 물어 0건이면 권한 때문인지 알려 준다.
async function otherTeamOnly(db, user, teamName) {
  if (!teamName || canViewAll(user) || teamName === '우리팀' || teamName === companyWorkScope) return false
  const key = teamName.replace(/\s/gu, '')
  const rows = await query(db, `SELECT TOP (1) id FROM teams WHERE id<>ISNULL(@team,0) AND (REPLACE(name,N' ',N'')=@key
    OR (RIGHT(@key,1)=N'팀' AND LEFT(REPLACE(name,N' ',N''),LEN(@key)-1)=LEFT(@key,LEN(@key)-1)))`, { key, team: user.teamId })
  return rows.length > 0
}

const topic = word => { const code = word.charCodeAt(word.length - 1) - 0xAC00; return code >= 0 && code <= 11171 && code % 28 ? '은' : '는' }

async function assignedWork(db, user, filters, { urgent = false, assignees = false, question = null, today = seoulToday(), countOnly = false, companyOnly = null, freeText = false, resolved = null, exact = false } = {}) {
  const prepared = resolved ?? (question || exact ? await prepareWork(db, user, filters, question ?? '', companyOnly, { exact }) : { filters, entities: {} })
  if (prepared.reply) return prepared.reply
  const { entities } = prepared
  const { periodBounds, ...context } = prepared.filters
  filters = context
  const { name, keyword, status } = filters
  const { sql, params, range, criteria: rawCriteria, period, dateField } = workFilter(user, filters, today, { entities, periodBounds, exact })
  const teamName = entities.team?.name ?? await teamLabel(db, user, filters.team)
  const criteria = rawCriteria.map(item => item === filters.team ? teamName : item)
  const rows = await query(db, `SELECT v.route,v.title,v.context,v.[date],v.excerpt,v.assigneeName
    FROM ${assistantSourceRows} v WHERE ${sql} ORDER BY v.[date],v.workId`, params)
  const sources = rows.map(({ assigneeName, ...source }) => source)
  // 답에 나온 담당자: 다음 질문의 “그 담당자/그 사람”을 이 목록에서만 해석한다(추측하지 않는다).
  const shownPeople = [...new Set(rows.map(row => row.assigneeName).filter(Boolean))]
  if (shownPeople.length && shownPeople.length <= 5) filters = { ...filters, referents: shownPeople }
  const validSources = sources.filter(source => workEvidenceMatches(source, status, range, dateField, today))
  const uniqueSources = [...new Map(validSources.map(source => [source.route, source])).values()]
  if (uniqueSources.length !== rows.length) return inconsistentSql('assignment', criteria, uniqueSources)
  if (!sources.length) {
    const denied = await otherTeamOnly(db, user, filters.team)
    if (question && !denied && keyword && !await recognizedWorkKeyword(db, user, filters, today, entities)) {
      // 자유 검색어(학습 NLU 경로): 읽기 전용 검색이므로 확인 질문 대신 "찾지 못함"으로 답한다.
      if (freeText) return { kind: 'assignment', sources, criteria, context: filters, ...(exact && { teamName }), unavailable: false, workList: true,
        answer: `‘${keyword}’와 일치하는 업무를 열람 범위의 업체·제목·내용에서 찾지 못했습니다(0건).` }
      return unclearWork(question, keyword, criteria)
    }
    return { kind: 'assignment', sources, criteria, context: filters, ...(exact && { teamName }), unavailable: false, workList: !denied,
      answer: denied ? `${teamName}${topic(teamName)} 열람 권한이 없는 팀입니다. 소속 팀과 본인 개인 업무만 볼 수 있습니다.` : '선택한 조건에 맞는 업무를 열람 범위에서 찾지 못했습니다.' }
  }
  const resolvedName = entities.person?.name ?? name
  // 첫 줄은 실제 실행 조건(업체 목록·개인 기록·기한 초과 포함)을 그대로 밝힌다.
  const subject = filters.companies?.length ? `‘${filters.companies.join('·')}’ 관련 ` : keyword ? `‘${keyword}’ 관련 ` : ''
  const stateText = status === 'overdue' && !range ? '현재 기한 초과' : `${filters.overdue && status !== 'overdue' ? '기한 초과 ' : filters.notOverdue ? '마감이 지나지 않은 ' : ''}${workStatusLabel(status)}`
  const head = `${resolvedName ? resolvedName + '님의 ' : ''}${teamName ? teamName + ' ' : ''}${subject}${range ? periodLabel(period) + ' ' : ''}${filters.personal === 'only' ? '개인 ' : ''}${stateText} 업무 ${sources.length}건을 찾았습니다.`
  // 상태가 둘 이상 섞인 결과(미완료 = 진행 중+대기 등)는 상태별 건수를 둘째 줄에 보인다(2026-12-07 시연 점검: ‘미완료 22건’만으로는 대기 포함 여부를 알 수 없었다).
  const stateCounts = [statuses.progress, statuses.waiting, statuses.done]
    .map(state => [state, sources.filter(source => workExcerpt.exec(source.excerpt ?? '')?.groups?.status === state).length]).filter(([, n]) => n)
  const stateLine = stateCounts.length > 1 ? [`· 상태별: ${stateCounts.map(([state, n]) => `${state} ${n}건`).join(' · ')}`] : []
  if (countOnly) return { kind: 'assignment', sources, criteria, context: filters, ...(exact && { teamName }), unavailable: false, answer: [head, ...stateLine].join('\n'), workList: true }
  if (assignees) {
    const groups = Object.groupBy(rows, row => `${row.context} · ${row.assigneeName || '담당자 미지정'}`)
    if (assignees === 'leaders') {
      const named = Object.entries(groups).filter(([, items]) => items[0].assigneeName)
      const max = Math.max(0, ...named.map(([, items]) => items.length))
      const leaders = named.filter(([, items]) => items.length === max)
      return { kind: 'assignment', unavailable: false, criteria, context: filters,
        answer: leaders.length ? [`기한 초과 업무가 가장 많은 담당자는 ${leaders.map(([, items]) => items[0].assigneeName).join(', ')}입니다(각 ${max}건).`,
          ...leaders.flatMap(([owner, items]) => [owner, ...items.map(item => `· ${item.title} (마감 ${item.date})`)])].join('\n')
          : '담당자가 지정된 기한 초과 업무가 없습니다.',
        sources: leaders.flatMap(([, items]) => items.map(({ assigneeName, ...source }) => source)) }
    }
    const lines = Object.entries(groups).map(([owner, items]) => `· ${owner} (${items.length}건): ${items.slice(0, 3).map(item => item.title).join(', ')}`)
    return { kind: 'assignment', sources, criteria, context: filters, ...(exact && { teamName }), unavailable: false, answer: [head, ...lines].join('\n'), workList: true }
  }
  const pending = sources.filter(source => {
    const state = source.excerpt.match(workExcerpt)?.groups.status
    return state === statuses.waiting || state === statuses.progress
  })
  const earliest = pending[0]
  const lines = urgent
    ? earliest
      ? [`가장 급한 업무는 ${earliest.title}(${earliest.context}, 마감 ${earliest.date}, ${dueText(earliest.date, today)})입니다.`,
        ...pending.slice(1, 10).map((item, i) => `${i + 2}. ${item.title} (마감 ${item.date}, ${dueText(item.date, today)})`),
        '기준: 마감일이 빠른 순입니다.',
        ...(pending.length > 10 ? [`앞 10건을 표시했습니다. 나머지 ${pending.length - 10}건은 관련 원문에서 이어서 볼 수 있습니다.`] : [])]
      : []
    : [...(() => {
      const teams = Object.entries(Object.groupBy(sources, item => item.context)).map(([team, items]) => `${team} ${items.length}건`)
      return teams.length > 1 ? [`· 팀별: ${teams.join(' · ')}`] : []
    })(), ...stateLine, ...(earliest ? [`· 가장 이른 마감: ${earliest.title} (${earliest.date}, ${dueText(earliest.date, today)})`] : [])]
  return { kind: 'assignment', sources, criteria, context: filters, ...(exact && { teamName }), unavailable: false, answer: [head, ...lines].join('\n'), workList: true }
}

// ── 복수 의도 분해와 비교 ──
const draftMinutes = /회의록?.{0,12}(?:초안|작성\s*중|임시\s*저장)|(?:초안|작성\s*중)인?\s*회의록?/u
const compareSplit = /\s*(?:대비|보다|에\s*비해|vs\.?)\s*/u
const workCue = /업무|일정|할\s*일|작업|마감|기한|건|일들?(?=\s|$)|거|것/u
const subjectOf = filters => [filters.team, filters.name, filters.keyword].join('|')
const describeFilters = filters => [filters.team, filters.name && `${filters.name}님`, filters.keyword && `‘${filters.keyword}’`,
  filters.period && periodLabel(filters.period), filters.dateField === 'due' && filters.period ? '마감' : null, workStatusLabel(filters.status)].filter(Boolean).join(' ')

// 질문을 부분 조회 계획으로 나눈다. 한 부분이라도 구조화 조회로 해석되지 않으면 null(기존 경로)로 둔다.
function decomposeQuestion(db, user, question, today) {
  if (meetingQuestion(question) || approvalQuestion(question) || /회의|보고서|결재|왜|이유|경위|변경|권한/u.test(question)) return null
  const comparing = expressionSlots(question).compare
  const ask = text => workQuestion(workCue.test(text) ? text : `${text} 업무`, null, user.name, today, comparing ? 'all' : undefined)
  const conditions = text => extractConditions(text, { viewerName: user.name, today })
  const compare = comparing && question.match(compareSplit)
  const followupParts = question.split(/[?？]\s*그\s*중(?:에서|에)?\s*/u)
  const pieces = followupParts.length === 2 ? followupParts : splitCompound(question)
  if (compare) {
    // "지난달 대비 이번달 완료 건수": 오른쪽 조건을 기준으로 왼쪽의 기간이나 팀만 바꿔 두 번 센다.
    const left = question.slice(0, compare.index), right = question.slice(compare.index + compare[0].length)
    const base = ask(stripExpressions(right).trim())
    const l = conditions(left), r = conditions(right)
    if (base && !l.words.length && l.period && r.period && l.period !== r.period) {
      return { compare: true, parts: [{ filters: { ...base, period: l.period }, question: `${left} ${right}` }, { filters: base, question: right }] }
    }
    if (base && !l.words.length && l.team && r.team && l.team !== r.team) {
      return { compare: true, parts: [{ filters: { ...base, team: l.team }, question: `${left} ${right}` }, { filters: base, question: right }] }
    }
  }
  if (comparing && pieces?.length === 2) {
    const [left, right] = pieces
    const l = conditions(left), r = conditions(right)
    const base = ask(stripExpressions(right).trim())
    if (base && !l.team && !l.person && !l.words.length && l.period && r.period && l.period !== r.period && !statusSlot(left)) {
      return { compare: true, parts: [{ filters: { ...base, period: l.period }, question: left }, { filters: base, question: right }] }
    }
  }
  if (!pieces || pieces.length > 4) return null
  const last = pieces.at(-1)
  const lastFilters = ask(last)
  const sharedTeam = [...new Set(pieces.map(text => conditions(text).team).filter(Boolean))]
  const parts = []
  for (const text of pieces) {
    const head = headcountTarget(text)
    if (head) { parts.push({ head, question: text }); continue }
    const filters = ask(text)
    if (!filters) return null
    const own = conditions(text)
    // 대상만 다른 부분("LG화학이랑 SK하이닉스 업무 각각")은 마지막 부분의 기간·상태·날짜 기준을 함께 쓴다.
    const subjectOnly = text !== last && lastFilters && !own.period && !statusSlot(text) && !dueWords.test(text)
    const merged = subjectOnly ? { ...lastFilters, team: filters.team ?? lastFilters.team, name: filters.name, keyword: filters.keyword, exclude: filters.exclude ?? lastFilters.exclude } : filters
    if (!merged.team && sharedTeam.length === 1) merged.team = sharedTeam[0]
    parts.push({ filters: merged, question: text })
  }
  const work = parts.filter(part => part.filters)
  if (parts.length < 2 || new Set(work.map(part => JSON.stringify(part.filters))).size < work.length) return null
  return { compare: expressionSlots(question).compare, count: expressionSlots(question).count || expressionSlots(question).each, parts }
}

async function answerParts(db, user, plan, timing, countOnly) {
  const results = []
  for (const part of plan.parts) {
    const result = part.head ? await headcountResult(db, user, part.head, timing)
      : await assignedWork(db, user, part.filters, { question: part.question, countOnly })
    // 부분 하나라도 조건 확인이 필요하면 그 확인을 그대로 묻는다(다른 부분 결과로 대신하지 않는다).
    if (result.clarification) return result
    results.push({ part, result })
  }
  const work = results.filter(({ part }) => part.filters)
  const sameSubject = new Set(work.map(({ part }) => subjectOf(part.filters))).size === 1
  const label = ({ part, result }) => (sameSubject ? describeFilters(part.filters) : [result.context?.team ?? part.filters.team, result.context?.name ?? part.filters.name,
    part.filters.keyword && `‘${part.filters.keyword}’`].filter(Boolean).join(' ') || describeFilters(part.filters))
  const summary = work.length >= 2 && (plan.compare || plan.count)
    ? [`요청하신 ${work.length}가지 조건의 건수입니다.`, ...work.map(item => `· ${label(item)}: ${item.result.sources.length}건`),
      ...(plan.compare && work.length === 2 ? [`· 차이: ${work[1].result.sources.length - work[0].result.sources.length >= 0 ? '+' : ''}${work[1].result.sources.length - work[0].result.sources.length}건 (${label(work[0])} 대비 ${label(work[1])})`] : [])].join('\n')
    : null
  const sources = [...new Map(results.flatMap(({ result }) => result.sources ?? []).map(source => [source.route, source])).values()]
  return { kind: work.length ? 'assignment' : 'headcount', unavailable: false, sources, workList: work.some(({ result }) => result.workList),
    criteria: [...new Set(results.flatMap(({ result }) => result.criteria ?? []))],
    context: work.at(-1)?.result.context ?? undefined,
    answer: [summary, ...results.map(({ result }) => result.answer)].filter(Boolean).join('\n\n') }
}

// ── 하위 요청 명세 실행(로드맵 4단계) ──
// 명세(assistant-request-spec)의 하위 요청마다 기존 해석·실행·검산 경로를 그대로 거치고, 하위 요청별 처리 상태(성공·일부·미지원)를 남긴다.
// 전체 확인 표시는 가장 약한 하위 요청을 따르고, 구절 대응 검사(assistant-phrase-coverage, 검증 쪽)에서 대응 없는 구절이 있으면 확답하지 않는다.
const subRequests = new WeakSet()
const partState = payload => !payload || payload.unavailable || payload.kind === 'clarification' || payload.clarification || ['help', 'chat'].includes(payload.kind)
  ? 'unsupported' : payload.verification?.status === 'partial' || payload.coverage?.status === 'unmet' ? 'partial' : 'success'
const stateLabel = { success: '처리함', partial: '일부만 확인', unsupported: '처리 못 함' }
const confidentOf = payload => ['verified', 'repaired'].includes(payload?.verification?.status)
const evidenceOf = payload => [...(payload?.criteria ?? []), String(payload?.answer ?? '').split('\n')[0], ...(Array.isArray(payload?.conditions?.items) ? payload.conditions.items : []).map(item => `${item.label} ${item.text}`)].join(' ')
const workIdOf = route => Number(String(route).match(/^work\/(\d+)/u)?.[1])

async function runSubRequest(db, request, user, text) {
  const headers = new Headers(request.headers)
  headers.delete('content-length')
  const sub = new Request(request.url, { method: 'POST', headers, body: JSON.stringify({ question: text, references: [] }), signal: request.signal })
  subRequests.add(sub)
  const response = await withCoverage(await assistantRoute(db, sub, user), text)
  return response.json().catch(() => null)
}

function specVerification(question, executed, today, extraNote = null) {
  const states = executed.map(item => item.state)
  const handled = executed.flatMap(item => (kindsOfTool(item.tool) ?? []).map(kind => ({ kind, ok: item.state !== 'unsupported', evidence: item.evidence })))
  const phrases = phraseCoverage(question, handled, { today, strict: true })
  const allSuccess = states.every(state => state === 'success')
  const status = !allSuccess || phrases.uncovered.length ? 'partial' : executed.every(item => item.confident) ? 'verified' : 'counted'
  const note = [phrases.uncovered.length ? `대응하는 처리가 확인되지 않은 구절: ${phrases.uncovered.map(p => `‘${p}’`).join(', ')}` : null,
    !allSuccess ? '일부 하위 요청을 처리하지 못했습니다. 처리한 부분의 수치만 독립 조회와 대조했습니다.' : null, extraNote].filter(Boolean).join(' ') || null
  return { status, ...(status === 'verified' && { conditions: 'sub-requests' }), ...(note && { note }),
    checks: executed.map(item => ({ label: `하위 요청 ${item.id}: ${item.title}`, ok: item.state === 'success' })), uncoveredPhrases: phrases.uncovered }
}

async function answerRequestSpec(db, request, user, spec, question, today) {
  const timing = diagnostics()
  const summaryOf = (item, index) => `${index + 1}) ${item.title} — ${stateLabel[item.state]}\n${String(item.payload?.answer ?? item.answer ?? '').trim()}`
  const tag = (payload, tool) => payload?.agent?.tool ?? payload?.run?.feature ?? tool ?? (payload?.workSummary || payload?.kind === 'assignment' ? 'work' : payload?.kind === 'stats' ? 'stats' : payload?.kind === 'meeting' ? 'meetings' : null)
  const run = async (part, title) => {
    // 하위 요청 하나가 실패해도 전체를 오류로 만들지 않고 그 하위 요청만 ‘처리 못 함’으로 둔다.
    const payload = await runSubRequest(db, request, user, part.text)
      .catch(error => { console.warn('assistant sub-request', error?.name, error?.message, String(error?.stack ?? '').split('\n')[1]?.trim()); return null })
    return { id: part.id, title, text: part.text, payload, state: partState(payload), tool: tag(payload), confident: confidentOf(payload), evidence: `${part.text} ${evidenceOf(payload)}` }
  }
  const respond = (body, outcome = 'answered') => {
    const response = timing.finish(Response.json(body), 'structured', outcome)
    response.headers.set('X-Assistant-Spec', spec.relation)
    return response
  }
  const meta = executed => ({ relation: spec.relation, parts: executed.map(item => ({ id: item.id, title: item.title, text: item.text, state: item.state, owns: spec.parts.find(p => p.id === item.id)?.owns ?? null })) })
  const sourcesOf = executed => [...new Map(executed.flatMap(item => item.payload?.sources ?? []).map(source => [source.route, source])).values()]

  if (spec.relation === 'independent') {
    const executed = []
    for (const part of spec.parts) executed.push(await run(part, part.target === 'meeting' ? '회의록' : '업무'))
    const verification = specVerification(question, executed, today)
    return respond({ kind: 'assignment', unavailable: false, sources: sourcesOf(executed), agent: { status: 'EXECUTE', tool: 'multi', toolTitle: '여러 요청' },
      answer: [`요청을 ${executed.length}가지로 나눠 각각 조회했습니다.`, ...executed.map(summaryOf)].join('\n\n'),
      criteria: executed.flatMap(item => item.payload?.criteria ?? []), verification, requestSpec: meta(executed) })
  }

  if (spec.relation === 'action') {
    const [part] = spec.parts
    const item = await run(part, '조회')
    const notice = `AI 비서는 업무를 조회만 하고 바꾸지 않습니다. 요청하신 ‘${spec.action.verb}’는 실행하지 않았습니다. 업무 화면에서 직접 처리해 주세요.`
    const verification = specVerification(part.text, [item], today)
    const payload = item.payload ?? {}
    return respond({ ...payload, answer: `${notice}\n${String(payload.answer ?? '조회 결과를 만들지 못했습니다.')}`, verification, actionNotice: notice,
      agent: { ...(payload.agent ?? {}), tool: item.tool ?? payload.agent?.tool }, requestSpec: { ...meta([item]), checkedQuestion: part.text } })
  }

  if (spec.relation === 'conditional') {
    const [ratePart, thenPart, elsePart] = spec.parts
    const team = ratePart.owns.team
    const base = { ...defaultScope, team, status: 'all' }
    const den = await countWork(db, user, base, ratePart.text, today)
    if (den.reply) return respond(den.reply, 'clarify')
    const num = await countWork(db, user, { ...base, status: 'done' }, ratePart.text, today)
    if (num.reply) return respond(num.reply, 'clarify')
    // 독립 재계산(검산): 같은 범위의 원본 표를 따로 센다. 맞지 않으면 분기를 고르지 않는다.
    const recount = await Promise.all(['all', 'done'].map(status => independentWorkCount(db, user, { scope: team ? 'team' : 'authorized', filters: { team, status } }, today)))
    const checked = recount.every(n => n != null) && recount[0] === den.n && recount[1] === num.n
    const { op, threshold, otherOp, otherThreshold } = spec.condition
    // 반올림하기 전 값으로 비교한다: done/total ? t/100 → done*100*s ? (t*s)*total (s = 기준값 소수 자릿수만큼의 10의 거듭제곱, 정수 비교)
    const meets = (o, t) => {
      const scale = 10 ** (String(t).split('.')[1]?.length ?? 0)
      const left = num.n * 100 * scale, right = Math.round(t * scale) * den.n
      return { '<': left < right, '<=': left <= right, '>=': left >= right, '>': left > right }[o]
    }
    const holds = meets(op, threshold), holdsOther = meets(otherOp, otherThreshold)
    const rateText = den.n ? `${pct(num.n, den.n)}% (${num.n}/${den.n}건, 반올림 전 값 ${(num.n / den.n * 100).toFixed(6)}%로 비교)` : '대상 업무 0건'
    // 분기를 정할 수 없는 경우: 0건, 독립 재계산 불일치, 두 조건이 모두 맞거나 모두 안 맞음(조건이 겹치거나 빈틈이 있을 때)
    const reason = !den.n ? '대상 업무가 0건이라 완료율을 계산할 수 없습니다.'
      : !checked ? '완료율을 독립 조회로 다시 확인하지 못했습니다.'
        : holds === holdsOther ? `${holds ? '두 조건에 모두 해당해' : '두 조건 어디에도 해당하지 않아'} 어느 쪽을 조회할지 정할 수 없습니다.` : null
    const rateItem = { id: ratePart.id, title: '완료율', text: ratePart.text, state: den.n && checked ? 'success' : 'unsupported', tool: 'stats', confident: checked,
      evidence: `${ratePart.text} 완료율 ${rateText}`, answer: `${(await teamLabel(db, user, team)) ?? '열람 가능한 범위'} 완료율 ${rateText}` }
    if (reason) {
      const verification = { status: 'partial', note: `분기를 고르지 않았습니다: ${reason}`, checks: [{ label: '완료율 독립 재계산', ok: checked }] }
      return respond({ kind: 'stats', unavailable: false, sources: [], answer: [`${rateItem.answer}`, `${reason} 두 조건 중 어느 쪽도 조회하지 않았습니다.`].join('\n'),
        verification, requestSpec: { ...meta([rateItem]), branch: null, checkedQuestion: ratePart.text } })
    }
    const chosen = holds ? thenPart : elsePart
    const branchItem = await run(chosen, chosen.text.replace(/\s*(?:알려|보여|정리해|조회해)\s*(?:줘|주세요|줄래)[.?？!]*$/u, ''))
    const condText = `완료율 ${spec.condition.threshold}% ${{ '<': '미만', '<=': '이하', '>=': '이상', '>': '초과' }[op]}`
    const head = `${rateItem.answer} → ‘${condText}’ 조건이 ${holds ? '맞아' : '맞지 않아'} ‘${branchItem.title}’를 조회했습니다.`
    const verification = specVerification(`${ratePart.text}, ${chosen.text}`, [rateItem, branchItem], today)
    const payload = branchItem.payload ?? {}
    return respond({ ...payload, answer: `${head}\n${String(payload.answer ?? '')}`, verification,
      criteria: [`완료율 기준: ${condText}(반올림 전 비교)`, ...(payload.criteria ?? [])],
      agent: { ...(payload.agent ?? {}), tool: branchItem.tool ?? payload.agent?.tool }, requestSpec: { ...meta([rateItem, branchItem]), branch: holds ? 'then' : 'else', checkedQuestion: `${ratePart.text}, ${chosen.text}` } })
  }

  // 순차: ① 범위 안에서 마감이 가장 오래 지난 미완료 업무 → ② 그 담당자의 다른 업무(①의 업무 제외)
  const [first, second] = spec.parts
  const team = first.owns.team
  if (!team) return respond(clarificationReply(question, 'team', '어느 팀에서 가장 오래 지연된 업무를 찾을까요?'), 'clarify')
  const prepared = await prepareWork(db, user, { ...defaultScope, team, status: 'overdue', dateField: 'due' }, first.text)
  if (prepared.reply) return respond(prepared.reply, prepared.reply.kind === 'clarification' ? 'clarify' : 'answered')
  const scope = workFilter(user, prepared.filters, today, { entities: prepared.entities })
  const overdue = await query(db, `SELECT TOP (50) v.route,v.title,v.[date],v.assigneeId,v.assigneeName FROM ${assistantSourceRows} v WHERE ${scope.sql} ORDER BY v.[date],v.workId`, scope.params)
  const teamName = prepared.entities.team?.name ?? await teamLabel(db, user, team)
  const teamId = prepared.entities.team?.id ?? (team === '우리팀' ? user.teamId : null)
  if (!overdue.length) {
    return respond({ kind: 'assignment', unavailable: false, sources: [], answer: `${teamName}에는 기한이 지난 미완료 업무가 없어 이어서 조회할 담당자가 없습니다.`,
      verification: { status: 'counted', checks: [] }, requestSpec: { relation: 'sequential', parts: [{ id: first.id, title: '가장 오래 지연된 업무', state: 'success' }, { id: second.id, title: '그 담당자의 다른 업무', state: 'unsupported' }] } })
  }
  const top = overdue.filter(row => row.date === overdue[0].date)
  const people = [...new Set(top.map(row => row.assigneeId))]
  // 독립 재계산: 원본 표에서 같은 팀의 가장 오래 지난 미완료 업무(동률 포함)를 따로 찾는다.
  const truthTop = teamId ? await query(db, `SELECT w.id, CONVERT(char(10),w.due_date,23) AS due FROM team_work w WHERE w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND w.team_id=@team
    AND w.status<>'DONE' AND w.due_date<@today AND w.due_date=(SELECT MIN(x.due_date) FROM team_work x WHERE x.personal_owner_id IS NULL AND x.deleted_at IS NULL AND x.team_id=@team AND x.status<>'DONE' AND x.due_date<@today)`, { team: teamId, today }) : null
  const firstChecked = Boolean(truthTop) && JSON.stringify(truthTop.map(r => r.id).sort((a, b) => a - b)) === JSON.stringify(top.map(r => workIdOf(r.route)).sort((a, b) => a - b))
  const topLine = top.map(row => `‘${row.title}’(마감 ${row.date}, ${row.assigneeName} 담당)`).join(', ')
  if (people.length > 1) {
    return respond({ kind: 'assignment', unavailable: false, sources: [], answer: [`${teamName}에서 마감이 가장 오래 지난 미완료 업무가 ${top.length}건(마감 ${top[0].date})으로 같고, 담당자가 서로 다릅니다.`,
      `· ${topLine}`, '담당자를 하나로 정할 수 없어 다음 조회는 하지 않았습니다. 담당자 이름을 지정해 다시 물어봐 주세요.'].join('\n'),
      verification: { status: 'partial', note: '가장 오래 지연된 업무가 동률이라 다음 하위 요청을 실행하지 않았습니다.', checks: [{ label: '가장 오래 지연된 업무 독립 확인', ok: firstChecked }] },
      requestSpec: { relation: 'sequential', parts: [{ id: first.id, title: '가장 오래 지연된 업무', state: 'partial' }, { id: second.id, title: '그 담당자의 다른 업무', state: 'unsupported' }] } })
  }
  const assignee = { id: top[0].assigneeId, name: top[0].assigneeName }
  const excluded = new Set(top.map(row => row.route))
  const otherFilters = { ...prepared.filters, status: second.status ?? 'open', overdue: false, dateField: 'overlap', period: null }
  const other = workFilter(user, otherFilters, today, { entities: { ...prepared.entities, person: { id: assignee.id } } })
  const rows = (await query(db, `SELECT v.route,v.title,v.context,v.[date],v.excerpt FROM ${assistantSourceRows} v WHERE ${other.sql} ORDER BY v.[date],v.workId`, other.params))
    .filter(row => !excluded.has(row.route))
  const states = independentStates[typeof otherFilters.status === 'string' ? otherFilters.status : 'open'] ?? independentStates.open
  const truthOther = teamId ? await query(db, `SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND w.team_id=@team AND w.assignee_id=@person
    AND w.status IN (SELECT value FROM OPENJSON(@states)) AND w.id NOT IN (SELECT CAST(value AS int) FROM OPENJSON(@excluded))`,
  { team: teamId, person: assignee.id, states: JSON.stringify(states), excluded: JSON.stringify([...excluded].map(workIdOf)) }) : null
  const secondChecked = Boolean(truthOther) && JSON.stringify(truthOther.map(r => r.id).sort((a, b) => a - b)) === JSON.stringify(rows.map(r => workIdOf(r.route)).sort((a, b) => a - b))
  const stateWord = workStatusLabel(otherFilters.status)
  const executed = [
    { id: first.id, title: '가장 오래 지연된 업무', state: 'success', tool: 'work', confident: firstChecked, evidence: `기한 초과 미완료 ${topLine}` },
    { id: second.id, title: `${assignee.name}님의 다른 ${stateWord} 업무`, state: 'success', tool: 'work', confident: secondChecked, evidence: `${assignee.name} ${stateWord} 미완료 ${rows.length}건 기한 초과 업무 제외` },
  ]
  const verification = specVerification(question, executed, today)
  const answer = [`${teamName}에서 마감이 가장 오래 지난 미완료 업무는 ${topLine}입니다.`,
    `${assignee.name}님의 다른 ${stateWord} 업무는 ${rows.length}건입니다(위 업무 제외).`,
    ...rows.slice(0, 10).map(row => `· ${row.title} (마감 ${row.date}, ${dueText(row.date, today)})`)].join('\n')
  const result = { kind: 'assignment', unavailable: false, workList: true, sources: rows, answer, verification,
    criteria: [teamName, `담당자 ${assignee.name}`, stateWord, `제외: ${[...excluded].map(route => `업무 #${workIdOf(route)}`).join(', ')}`],
    agent: { status: 'EXECUTE', tool: 'work', toolTitle: '순차 조회' }, requestSpec: { relation: 'sequential', parts: executed.map(({ id, title, state }) => ({ id, title, state })) } }
  const response = workPage(result, null, false)
  response.headers.set('X-Assistant-Spec', 'sequential')
  return response
}

// ── 집계: 팀별·담당자별 건수, 완료율 ──
const aggregateAsk = /팀\s*별|부서\s*별|담당자\s*별|팀원\s*별|사람\s*별|인원\s*별|누구\s*(?:거|꺼|것)|누가\s*(?:제일|가장)?\s*많|누구한테|(?:가장|제일)\s*(?:\S+\s*)?많|어느\s*팀|완료율|달성률|진척률|퍼센트|비율/u
const rateAsk = /완료율|달성률|진척률|퍼센트|비율/u
const teamRankTarget = /(?:팀|부서)(?:은|이|을|를)?\s*(?:어디|어느\s*곳)(?:야|인가요|이에요|예요|인지)?(?=[\s?？!.]|$)/u
const aggregateWords = /팀\s*별로?|부서\s*별로?|담당자\s*별로?|팀원\s*별로?|사람\s*별로?|인원\s*별로?|누구\s*(?:거|꺼|것)\S*|누가\s*(?:제일|가장)?\s*많\S*|누구한테\S*|(?:가장|제일)|많(?:은|이)?(?=\s|$)|많아\S*|(?<=^|\s)팀(?:은|이)(?=\s|$)|어느\s*팀\S*|완료율\S*|달성률\S*|진척률\S*|몇\s*퍼센트\S*|퍼센트\S*|비율\S*|몇\s*(?:건|개)\S*|건수\S*|개수\S*/gu

async function aggregateWork(db, user, question, context) {
  const cleaned = stripExpressions(question.replace(teamRankTarget, ' ').replace(aggregateWords, ' ')).replace(/\s+/gu, ' ').trim()
  // 집계는 "그중"으로 시작할 때만 앞 대화 조건을 이어 쓴다. 그렇지 않으면 이전 조건이 섞여 엉뚱한 0건이 나온다.
  const previous = /^그\s*중/u.test(question.trim()) ? context : null
  const today = seoulToday()
  const parsed = workQuestion(cleaned, previous, user.name, today) ?? workQuestion(`${cleaned} 업무`, null, user.name, today)
  if (!parsed) {
    const remaining = extractConditions(cleaned, { today })
    if (remaining.words.length) return unclearWork(question, remaining.words.join(' '),
      [remaining.team, periodLabel(remaining.period)].filter(Boolean))
  }
  const prepared = await prepareWork(db, user, parsed ?? { ...defaultScope }, question)
  if (prepared.reply) return prepared.reply
  const { filters, entities } = prepared
  if (filters.keyword && !await recognizedWorkKeyword(db, user, filters, today, entities)) {
    return unclearWork(question, filters.keyword, workFilter(user, filters, today, { entities }).criteria)
  }
  if (rateAsk.test(question)) {
    const scoped = filters.period ? filters : { ...filters, period: 'thisWeek' }
    const { sql, params, criteria } = workFilter(user, scoped, today, { ignoreStatus: true, dateFieldOverride: 'due', entities })
    const byTeam = /팀\s*별|부서\s*별/u.test(question)
    const rows = await query(db, `SELECT ${byTeam ? 'v.context AS label,' : ''}COUNT(*) AS total,
      SUM(CASE WHEN v.workStatus='DONE' THEN 1 ELSE 0 END) AS done
      FROM ${assistantSourceRows} v WHERE ${sql} ${byTeam ? 'GROUP BY v.context ORDER BY v.context' : ''}`, params)
    if ((!byTeam && rows.length !== 1) || !rows.every(row => validCount(row.total)
      && ((row.total === 0 && row.done === null) || (validCount(row.done) && row.done <= row.total))
      && (!byTeam || typeof row.label === 'string'))) return inconsistentSql('stats', criteria)
    const rate = row => row.total ? `${Math.round(row.done / row.total * 100)}% (${row.done}/${row.total}건)` : '대상 업무 없음'
    const answer = byTeam
      ? [`팀별 완료율입니다(마감일이 기간 안인 업무 중 완료 비율).`, ...rows.map(row => `· ${row.label}: ${rate(row)}`)].join('\n')
      : `완료율은 ${rate(rows[0])}입니다. 마감일이 기간 안인 업무 중 완료한 비율입니다.`
    return { kind: 'stats', sources: [], unavailable: false, criteria: [...criteria, '완료 비율'], context: scoped, answer }
  }
  // "많은 순으로 팀 줄 세워봐"처럼 정렬 슬롯과 팀·부서가 함께 나오면 팀별로 센다.
  const rankTeams = expressionSlots(question).sort && /팀|부서/u.test(question) && !/담당자|팀원|사람|누구|누가/u.test(question)
  const byAssignee = /담당자\s*별|팀원\s*별|사람\s*별|인원\s*별|누구|누가/u.test(question)
    || !(/팀\s*별|부서\s*별|어느\s*팀|팀은|팀이/u.test(question) || teamRankTarget.test(question) || rankTeams || canViewAll(user))
  const { sql, params, criteria } = workFilter(user, filters, today, { entities })
  const rows = await query(db, `SELECT ${byAssignee ? 'v.assigneeName' : 'v.context'} AS label, COUNT(*) AS count
    FROM ${assistantSourceRows} v WHERE ${sql} GROUP BY ${byAssignee ? 'v.assigneeName' : 'v.context'} ORDER BY count DESC, label`, params)
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  if (!validCount(total) || !rows.every(row => typeof row.label === 'string' && validCount(row.count))) {
    return inconsistentSql('stats', criteria)
  }
  const unit = byAssignee ? '담당자별' : '팀별'
  const leaders = rows.filter(row => row.count === rows[0]?.count)
  const who = byAssignee ? '담당자는' : '팀은'
  const top = leaders.length === rows.length && rows.length > 1 ? `모든 ${byAssignee ? '담당자가' : '팀이'} ${rows[0].count}건으로 같습니다.`
    : leaders.length > 1 ? `가장 많은 ${who} ${leaders.map(row => row.label).join(', ')}(각 ${rows[0].count}건)입니다.`
      : `가장 많은 ${who} ${rows[0]?.label}(${rows[0]?.count}건)입니다.`
  const answer = rows.length
    ? [`${unit} ${workStatusLabel(filters.status)} 업무입니다(총 ${total}건). ${top}`,
      ...rows.slice(0, 15).map(row => `· ${row.label} ${row.count}건`), ...(rows.length > 15 ? [`· 외 ${rows.length - 15}곳`] : [])].join('\n')
    : '선택한 조건에 맞는 업무를 열람 범위에서 찾지 못했습니다.'
  return { kind: 'stats', sources: [], unavailable: false, criteria: [...criteria, unit], context: filters, answer }
}

// 후속 요청("담당자별로 다시 보여줘", "팀별로 나눠줘"): 직전 답변의 검증된 조건(context)을 그대로 두고 묶는 기준만 바꾼다.
async function regroupWork(db, user, context, question, today) {
  const prepared = await prepareWork(db, user, context, '', false)
  if (prepared.reply) return prepared.reply
  const axis = /상태\s*별/u.test(question) ? 'status' : /팀\s*별|부서\s*별/u.test(question) ? 'team' : 'person'
  const column = { status: 'v.workStatus', team: 'v.context', person: 'v.assigneeName' }[axis]
  const { sql, params, criteria } = workFilter(user, prepared.filters, today, { entities: prepared.entities })
  const rows = await query(db, `SELECT ${column} AS label, COUNT(*) AS count FROM ${assistantSourceRows} v WHERE ${sql} GROUP BY ${column} ORDER BY count DESC, label`, params)
  if (!rows.every(row => typeof row.label === 'string' && validCount(row.count))) return inconsistentSql('stats', criteria)
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  const name = { status: '상태별', team: '팀별', person: '담당자별' }[axis]
  const labelOf = value => axis === 'status' ? { DONE: '완료', IN_PROGRESS: '진행 중', WAITING: '대기' }[value] ?? value : value
  const answer = rows.length ? [`앞의 조건 그대로 ${name}로 나누면 총 ${total}건입니다. 가장 많은 쪽은 ${labelOf(rows[0].label)}(${rows[0].count}건)입니다.`, ...rows.slice(0, 15).map(row => `· ${labelOf(row.label)} ${row.count}건`)].join('\n')
    : '앞의 조건에 맞는 업무가 없습니다(0건).'
  return { kind: 'stats', sources: [], unavailable: false, context: prepared.filters, criteria: [...criteria, name], answer,
    ...(rows.length > 0 && { display: { summary: answer.split('\n')[0], table: { title: `${name} 업무 건수`, columns: ['구분', '건수'], rows: rows.slice(0, 20).map(row => [labelOf(row.label), row.count]) } } }) }
}

// 앞서 나온 여러 업무의 마감일·담당자를 한 번에 답한다("그거 마감 언제야?").
async function referencedWork(db, user, routes) {
  return query(db, `SELECT v.route,v.title,v.context,v.[date],v.excerpt,v.assigneeName FROM ${assistantSourceRows} v
    WHERE ${visibleTo} AND v.workId IS NOT NULL AND v.route IN (SELECT value FROM OPENJSON(@routes)) ORDER BY v.[date]`,
  { ...viewerScope(user), routes: JSON.stringify(routes) })
}

// 리랭커 점수 기준입니다. 최고 점수가 rerankMinimum보다 낮으면 원문을 보여주지 않고 되묻습니다.
// 최고 점수 대비 rerankRelative 미만인 후보는 함께 보여주지 않습니다. 값은 scripts/assistant-eval 평가셋으로 정했습니다.
export const rerankMinimum = Number(process.env.ASSISTANT_RERANK_MIN ?? 0.005)
export const rerankRelative = Number(process.env.ASSISTANT_RERANK_RELATIVE ?? 0.05)

// 질문 하나에서 첫 검색과 재확인이 같은 리랭커 점수를 쓰도록 원문별 점수를 보관합니다.
function sourceRanker(question, signal, timing) {
  const cache = new Map()
  const ranker = { topScore: null, lowScore: false, async score(sources) {
    const key = source => source.route + '\n' + source.title + '\n' + source.excerpt
    const missing = sources.filter(source => !cache.has(key(source)))
    if (missing.length) {
      const run = () => rerankScores(question, missing.map(source => `${source.title}\n${source.context}\n${source.excerpt}`.slice(0, 900)), signal)
      const scores = await (timing ? timing.measure('rerank', run) : run())
      if (!scores) return null
      missing.forEach((source, i) => cache.set(key(source), scores[i]))
    }
    return sources.map(source => cache.get(key(source)))
  } }
  return ranker
}

const publicSource = ({ route, title, context, date, excerpt, approvalStatus }) =>
  ({ route, title, context, date, excerpt, ...(approvalStatus && { approvalStatus }) })

async function findSources(db, user, terms, workId, getHits, timing, teamName = null, range = null, ranker = null) {
  const params = { ...viewerScope(user), teamKey: teamName?.replace(/\s/gu, '') ?? null }
  const dateFilter = range ? 'AND v.[date] BETWEEN @fromDate AND @toDate' : ''
  if (range) Object.assign(params, { fromDate: range[0], toDate: range[1] })
  const projection = sourceFields + ',v.owner,v.team'
  const keywords = async () => {
    if (!terms.length && !workId) return []
    const bindings = { ...params, workId }
    const scores = ['CASE WHEN v.workId=@workId THEN 100 ELSE 0 END', ...terms.map((term, i) => {
      const key = 'term' + i
      bindings[key] = term
      return `CASE WHEN CHARINDEX(@${key},v.title)>0 THEN 3
        WHEN CHARINDEX(@${key},v.excerpt)>0 THEN 1 ELSE 0 END`
    })]
    return query(db, `SELECT TOP (${ranker ? 10 : 5}) ${projection},rank.points AS matchPoints FROM ${assistantSourceRows} v
      CROSS APPLY (VALUES (${scores.join(' + ')})) rank(points)
      WHERE ${visibleTo} AND ${teamMatch} ${dateFilter} AND rank.points>0 ORDER BY rank.points DESC,v.[date] DESC,v.route`, bindings)
  }
  // 키워드와 벡터 검색을 함께 시작합니다. 업무 번호(TSK-)를 직접 물은 경우에만 벡터 검색을 생략합니다.
  const [exact, semantic] = await Promise.all([timing ? timing.measure('keyword', keywords) : keywords(), workId ? [] : getHits()])
  const strongMatch = workId || exact.some(source => source.matchPoints >= 3)
  const relevant = strongMatch && terms.length > 1 ? exact.filter(source => source.matchPoints >= 2) : exact
  const current = semantic.length ? await query(db, `SELECT ${projection} FROM ${assistantSourceRows} v
      WHERE ${visibleTo} AND ${teamMatch} ${dateFilter} AND v.route IN (SELECT value FROM OPENJSON(@routes))`,
    { ...params, routes: JSON.stringify(semantic.map(hit => hit.route)) }) : []
  // 리랭커가 없거나 실패하면 이전 합치기 방식으로 보여줍니다(강한 키워드 일치가 있으면 벡터 결과를 섞지 않음).
  const fallback = () => mergeAssistantSources(relevant, strongMatch ? [] : current, strongMatch ? [] : semantic).map(publicSource)
  if (!ranker) return fallback()

  const byRoute = new Map(exact.map(source => [source.route, source]))
  const currentByRoute = new Map(current.map(source => [source.route, source]))
  const verified = semantic.filter(hit => {
    const source = currentByRoute.get(hit.route)
    return source && sourceFingerprint(source) === hit.fingerprint && (byRoute.has(hit.route) || byRoute.set(hit.route, source))
  })
  const candidates = fuseRankings([exact.map(source => source.route), verified.map(hit => hit.route)]).slice(0, 12).map(route => byRoute.get(route))
  if (!candidates.length) return []
  const scores = await ranker.score(candidates)
  if (!scores) return fallback()
  const ranked = candidates.map((source, i) => ({ source, score: scores[i] }))
    .sort((a, b) => (b.source.workId === workId && workId ? 1 : 0) - (a.source.workId === workId && workId ? 1 : 0) || b.score - a.score)
  const top = Math.max(...scores)
  ranker.topScore = top
  ranker.lowScore = top < rerankMinimum && !workId
  if (ranker.lowScore) return []
  return ranked.filter(({ source, score }) => (workId && source.workId === workId) || (score >= rerankMinimum && score >= top * rerankRelative))
    .slice(0, 5).map(({ source }) => publicSource(source))
}

// 인원수 질문에 DB 값으로 답한다.
// "인원이 제일 많은 팀은?"처럼 부서 인원 순위를 묻는 질문. 업무·회의 질문은 제외한다.
const headcountRanking = question => /인원|구성원\s*수|사람\s*수|몇\s*명|직원\s*수/u.test(question) && !/업무|일정|회의|마감/u.test(question)
  && (/(?:가장|제일)\s*(?:많|적)/u.test(question) || expressionSlots(question).sort)
  ? /(?:가장|제일)\s*적|적은\s*순/u.test(question) ? 'least' : 'most' : null
const rankedHeadcount = (question, target) => target.all && headcountRanking(question) ? { ...target, rank: headcountRanking(question) } : target

async function headcountResult(db, user, countTarget, timing) {
  const directory = { directory: true }
  if (countTarget?.all) {
    const [listed, unassigned] = await timing.measure('sql', () => Promise.all([
      visibleTeamCounts(db, user, null, directory), unassignedActiveCount(db)]))
    const teams = countTarget.rank ? [...listed].sort((a, b) => (countTarget.rank === 'least' ? 1 : -1) * (a.memberCount - b.memberCount)) : listed
    const members = teams.reduce((sum, team) => sum + team.memberCount, 0)
    const lines = teams.map(team => `· ${team.name} ${team.memberCount}명`)
    if (countTarget.rank && teams.length) {
      const edge = teams[0].memberCount
      const tied = teams.filter(team => team.memberCount === edge)
      const answer = [`인원이 가장 ${countTarget.rank === 'least' ? '적은' : '많은'} 부서는 ${tied.map(team => team.name).join(', ')}(${edge}명)입니다.`,
        ...lines].join('\n')
      return { sources: [], answer, unavailable: false, criteria: ['활성 소속 구성원 기준', '부서 미소속 제외'] }
    }
    // 직책 제외: 같은 열람 범위의 활성 계정 중 해당 직책 인원을 SQL로 세어 뺀다.
    if (countTarget.excludeTitles?.length) {
      const [{ n } = { n: null }] = await timing.measure('sql', () => query(db, `SELECT COUNT(*) AS n FROM team_users u
        WHERE u.is_active=1 AND (@allTeams=1 OR u.team_id=@team)
          AND (u.title IN (SELECT value FROM OPENJSON(@titles)) OR (@lead=1 AND u.managed_team_id IS NOT NULL))`,
      { allTeams: 1, team: user.teamId, titles: JSON.stringify(countTarget.excludeTitles), lead: countTarget.excludeTitles.includes('팀장') ? 1 : 0 }))
      const base = members + (unassigned ?? 0)
      if (!validCount(n) || n > base) return inconsistentSql('org', ['활성 계정 기준'])
      return { sources: [], unavailable: false, criteria: ['활성 계정 기준', `${countTarget.excludeTitles.join('·')} 제외`],
        answer: `${countTarget.excludeTitles.join('·')}${(countTarget.excludeTitles.at(-1).charCodeAt(countTarget.excludeTitles.at(-1).length - 1) - 0xAC00) % 28 ? '을' : '를'} 제외한${unassigned != null ? '활성 사원' : '열람할 수 있는 활성 구성원'}은 총 ${base - n}명입니다(전체 ${base}명 중 ${n}명 제외).` }
    }
    // 전체 조회 권한이 있으면 부서 미소속(대표·본부장 등)까지 더한 회사 전체 사원 수를 답한다.
    const answer = unassigned != null
      ? [`현재 활성 사원은 총 ${members + unassigned}명입니다. 부서 소속 ${members}명${unassigned ? `, 부서 미소속 ${unassigned}명` : ''}입니다.`,
        ...lines, ...(unassigned ? [`· 부서 미소속 ${unassigned}명`] : [])].join('\n')
      : teams.length ? [`열람할 수 있는 ${teams.length}개 부서의 현재 활성 구성원은 총 ${members}명입니다.`, ...lines].join('\n')
        : '열람할 수 있는 부서가 없습니다.'
    return { sources: [], answer, unavailable: false, criteria: ['활성 계정 기준'] }
  }
  if (countTarget) {
    let teams = await timing.measure('sql', () => visibleTeamCounts(db, user, countTarget.name, directory))
    // 정확한 이름이 없으면 P0-2 개체 해석기(약칭·오타·유일한 부분 일치)로 한 부서를 확정해 다시 센다.
    if (!teams.length && countTarget.name !== '우리팀') {
      const resolved = await timing.measure('scope', () => resolveTeam(db, user, countTarget.name, directory))
      if (resolved.team) teams = await timing.measure('sql', () => visibleTeamCounts(db, user, resolved.team.name, directory))
    }
    // '솔루션개발팀'처럼 정확히 같은 부서가 없으면 이름 앞부분이 같은 부서 묶음(솔루션개발 1팀·2팀)을 합산한다.
    const stem = countTarget.name.replace(/팀$/u, '')
    if (!teams.length && stem !== countTarget.name && stem.length >= 2 && stem !== '우리') {
      const group = await timing.measure('sql', () => visibleTeamGroup(db, user, stem, directory))
      if (group.length) {
        const total = group.reduce((sum, team) => sum + team.memberCount, 0)
        const answer = [`${stem}팀 전체(${group.length}개 부서)의 현재 활성 구성원은 총 ${total}명입니다.`,
          ...group.map(team => `· ${team.name} ${team.memberCount}명`)].join('\n')
        return { sources: [], answer, unavailable: false, criteria: ['활성 소속 구성원 기준'] }
      }
    }
    const team = teams.length === 1 ? teams[0] : null
    const answer = team ? `${team.name}의 현재 활성 구성원은 ${team.memberCount}명입니다.`
      : teams.length > 1 ? '어느 팀을 뜻하는지 팀 이름을 한 번 더 알려주세요.'
        : '열람할 수 있는 팀 범위에서 해당 팀을 찾지 못했습니다.'
    // 한 팀을 확정했으면 그 팀을 대화 상태로 남겨 "그 팀 업무는?" 같은 후속 질문이 팀을 참조할 수 있게 한다.
    return { sources: [], answer, unavailable: false, ...(team && { criteria: ['활성 소속 구성원 기준'], context: { ...defaultScope, team: team.name } }) }
  }
}

// ── 학습된 NLU 경로 (NLU_ENGINE=trained|shadow) ──
// 질문 → 학습 NLU(+BGE) → 프레임 → 판정 게이트 → 기존 실행기. 실행기는 권한·개체를 매 요청 다시 확인한다.
let companyCache = { at: 0, names: [] }
async function knownCompanies(db) {
  if (Date.now() - companyCache.at < 300000) return companyCache.names
  const rows = await query(db, `SELECT DISTINCT company FROM team_work WHERE deleted_at IS NULL AND company IS NOT NULL AND LEN(company)>=2`)
  companyCache = { at: Date.now(), names: rows.map(row => row.company).filter(name => typeof name === 'string') }
  return companyCache.names
}
// 직원 이름 사전(이름 부분만). 이름이 질문에 있는지 찾는 데만 쓰고, 실제 담당자 확인·권한은 prepareWork가 한다.
let peopleCache = { at: 0, names: [] }
async function knownPeople(db) {
  if (Date.now() - peopleCache.at < 300000) return peopleCache.names
  const rows = await query(db, `SELECT DISTINCT name FROM team_users WHERE name IS NOT NULL`)
  peopleCache = { at: Date.now(), names: [...new Set(rows.map(row => String(row.name).replace(/\s+\([^)]*\)$/u, '').trim()).filter(name => name.length >= 2))] }
  return peopleCache.names
}
const chatReplies = {
  greeting: '안녕하세요. t&tech AI 업무 비서입니다. 업무·회의·결재·보고서·조직 정보를 조회해 드립니다.',
  thanks: '도움이 되었다니 다행입니다. 더 확인할 업무가 있으면 말씀해 주세요.',
  identity: 't&tech AI 업무 비서입니다. 열람 권한이 있는 업무·회의·결재·보고서·조직 기록을 조회하고, 확인한 원문과 함께 답합니다. 기록을 직접 수정하지는 않습니다.',
  out_of_scope: '업무 기록에는 이 질문에 답할 정보가 없습니다. 업무·회의·결재·보고서·조직 정보에 대해 물어봐 주세요.',
  action: 'AI 비서는 조회만 할 수 있습니다. 업무 등록·수정·삭제, 결재 승인, 일정 등록은 해당 화면에서 직접 해 주세요.',
}
// 기능 안내: 실제 구현된 기능만 적는다(미구현 기능을 지원한다고 말하지 않음).
const supportedHelp = [
  '조회만 할 수 있으며 기록을 바꾸지 않습니다. 이렇게 물어보세요.',
  '· 업무: “우리 팀 이번 주 미완료 업무”, “삼성전자 관련 업무 몇 건”, “김지우 담당 지연 업무”',
  '· 집계·비교: “팀별 완료율”, “지난달 대비 이번 달 완료 건수”',
  '· 회의·결재·보고서·조직: “어제 일일회의 내용”, “결재 대기 회의록”, “기술영업 1팀 주간 업무보고”, “경영지원팀 인원”',
  '· 브리핑: “출근 브리핑”, “퇴근 전에 정리해줘”',
  '· 자동 보고서: “우리 팀 주간 보고서 만들어줘”, “이번 달 월간 보고서 작성해줘”',
  '· 계획·분석(추천): “오늘 업무 계획 짜줘”, “우리 팀 업무량 불균형 있어?”, “지연 위험 업무 알려줘”',
  '지원하지 않음: 업무 등록·수정·승인, 일정 자동 배치(소요 시간 데이터 없음), 반복 업무 자동화, 알림 발송.',
].join('\n')
const clarifyIntent = '업무, 회의, 결재, 보고서, 구성원 중 무엇을 확인할까요?'
const scopeReference = /^(?:그|앞서\s*본|같은)\s*(?:범위|조건)(?:\s*(?:안|내))?(?:에서|으로|로|중|만)?(?=$|[\s,.?!])/u
const delayWords = /기한\s*(?:이\s*)?(?:지난|초과)|지연|밀[린려리렸]|늦[어었]|늦어진/u
const causeWords = /원인|사유|이유|왜|때문|탓|(?:로|으로)\s*인해/u

function historicalDelayLimit(question, today, { currentRisk = false } = {}) {
  const purpose = withoutExcludedTargets(question)
  if (!delayWords.test(purpose) || (!currentRisk && !causeWords.test(purpose))) return null
  const { period } = extractConditions(purpose, { today })
  const end = workPeriod(period, today)?.[1]
  if (!end || end >= today) return null
  const label = periodLabel(period) ?? period
  const cause = causeWords.test(purpose)
  return { kind: 'help', sources: [], unavailable: false, answer: cause
    ? `${label}에 발생한 업무 지연의 원인은 마감일과 업무 상태만으로 확인할 수 없습니다. 같은 기간에 마감일을 넘긴 업무나 회의록·업무보고에 기록된 이슈를 확인할 수 있어요.`
    : `현재 지연 위험 조회는 ${label}의 위험 상태를 재현할 수 없습니다. 그 기간에 마감일을 넘긴 업무는 확인할 수 있어요.` }
}
const legalIntents = { work: ['list', 'count', 'aggregate', 'compare', 'priority', 'assignee', 'history', 'summary'], meeting: ['list', 'count', 'summary', 'search'],
  report: ['list', 'count', 'summary'], org: ['list', 'count', 'aggregate'], approval: ['list', 'count'], document: ['search'], briefing: ['summary'],
  chat: ['greeting', 'thanks', 'identity', 'help', 'out_of_scope', 'action'] }

const domainChoiceText = { work: '업무 조회', meeting: '회의·회의록', report: '업무 보고서', org: '조직·구성원·인원', approval: '회의록 결재', document: '기록 내용 검색', briefing: '오늘의 브리핑', chat: '인사·잡담·기능 안내' }
// 해석 수정(override)·확인 질문 필드 → Query Plan 조건 이름(확정 후보에서 사용자가 직접 정한 조건 표시용)
const overrideField = { intent: 'intent', status: 'status', overdue: 'overdue', scope: 'scope', date_field: 'period', keyword: 'keyword' }
const clarificationField = { team: 'scope', period: 'period', status: 'status', subject: 'keyword', intent: 'intent' }

function frameOf(nlu, override) {
  const h = nlu.heads
  const frame = Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.label]))
  // 도메인에서 허용되지 않는 의도는 같은 도메인의 다음 후보로 바꾼다(스키마 오답 방지).
  if (!legalIntents[frame.domain]?.includes(frame.intent)) {
    const ranked = [h.intent, ...h.intent.alternatives].map(x => x.label)
    frame.intent = ranked.find(label => legalIntents[frame.domain]?.includes(label)) ?? legalIntents[frame.domain]?.[0] ?? frame.intent
  }
  if (override) Object.assign(frame, Object.fromEntries(Object.entries(override).filter(([k]) => k !== 'keyword')))
  return frame
}

// ── 통계: 완료율·조건부 비율·두 기간 비교. 건수는 모두 기존 업무 실행기(assignedWork, 권한·개체 확인 포함)로 센다. ──
async function countWork(db, user, filters, question, today) {
  const r = await assignedWork(db, user, filters, { question, today, countOnly: true, freeText: true, companyOnly: false })
  if (r.clarification || r.workList === false || !Array.isArray(r.sources)) return { reply: r }
  return { n: r.sources.length, criteria: r.criteria ?? [], byStatus: sourceStatusCounts(r.sources) }
}
const pct = (a, b) => b ? Math.round(10000 * a / b) / 100 : null
function periodsIn(question, today) {
  const relative = /(?:그\s*)?(?:전달|전\s*달|이전\s*달)/u.exec(question)
  if (relative) {
    const anchor = extractConditions(question.slice(0, relative.index), { today }).period
    const start = anchor && workPeriod(anchor, today)?.[0]
    if (start) return [shiftDay(start, -1).slice(0, 7), anchor]
  }
  const direction = /\s*(대비|보다|에\s*비해)\s*/u.exec(question)
  const parts = direction
    ? [question.slice(0, direction.index), question.slice(direction.index + direction[0].length)]
    : question.split(/(?<=\S)(?:과|와|이랑|랑|하고)\s+|\s+(?:vs\.?|및)\s*/u)
  const found = []
  for (const part of parts) { const p = extractConditions(part, { today }).period; if (p && !found.includes(p)) found.push(p) }
  if (found.length !== 2 || direction || /에서[^.!?]*?(?:로|으로)/u.test(question)) return found
  return found.sort((a, b) => (workPeriod(a, today)?.[0] ?? '').localeCompare(workPeriod(b, today)?.[0] ?? ''))
}
function statusMembers(value) { try { return workStatusMembers(value) } catch { return [] } }
async function workStats(db, user, question, filters, frame, today, confirmedPeriods = null) {
  const scope = [filters.team === companyWorkScope ? '회사 전체' : filters.team === '우리팀' ? '우리 팀' : filters.team, filters.name && `${filters.name}님`, filters.keyword && `‘${filters.keyword}’`].filter(Boolean).join(' ') || '열람 가능한 전체'
  const periods = confirmedPeriods ?? periodsIn(question, today)
  if (periods.length >= 2) {
    const status = filters.overdue ? filters.status : filters.status === 'all' ? 'done' : filters.status
    const dateField = status === 'done' ? 'completed' : filters.overdue ? 'due' : 'overlap'
    const counts = []
    for (const period of periods.slice(0, 2)) {
      const r = await countWork(db, user, { ...filters, status, period, dateField }, question, today)
      if (r.reply) return r.reply
      counts.push({ period, n: r.n })
    }
    const [a, b] = counts, diff = b.n - a.n, rate = pct(diff, a.n)
    const label = p => periodLabel(p) ?? p
    const what = status === 'done' ? '완료' : workStatusLabel(status)
    return { kind: 'stats', sources: [], unavailable: false, context: filters,
      answer: `${scope} ${what} 업무 비교(${dateFields[dateField]} 기준): ${label(a.period)} ${a.n}건 → ${label(b.period)} ${b.n}건, ${diff === 0 ? '변화 없음' : `${Math.abs(diff)}건 ${diff > 0 ? '증가' : '감소'}${rate == null ? '' : ` (${rate}%)`}`}`,
      criteria: [scope, `${dateFields[dateField]} 기준`, ...periods.slice(0, 2).map(label)] }
  }
  if (frame.intent === 'compare') return null
  // 비율: "A 중 B"이면 분모 A, 분자 A∧B. 아니면 완료율(완료 / 전체).
  const split = question.match(/^(.*?)\s*(?:중에서|중에|가운데|중)\s+(.+)$/u)
  const base = { ...filters, status: 'all', overdue: false }
  let den = base, num = null, desc = '완료율'
  if (split) {
    const sa = statusSlot(split[1]), sb = statusSlot(split[2])
    den = { ...base, ...(sa === 'overdue' ? { status: 'open', overdue: true } : sa ? { status: sa } : {}) }
    if (sb === 'overdue') { num = { ...den, overdue: true, status: den.status === 'all' ? 'open' : den.status }; desc = `${workStatusLabel(den.status)} 중 기한 초과 비율` }
    else if (sb) { const both = statusMembers(den.status).filter(s => statusMembers(sb).includes(s)); num = { ...den, status: both.length === 3 ? 'all' : { include: both.length ? both : statusMembers(sb) } }; desc = `${workStatusLabel(den.status)} 중 ${workStatusLabel(sb)} 비율` }
  }
  if (!num) { num = { ...den, status: 'done' }; den = { ...den, status: 'all' }; desc = '완료율' }
  const d = await countWork(db, user, den, question, today); if (d.reply) return d.reply
  const m = await countWork(db, user, num, question, today); if (m.reply) return m.reply
  const value = pct(m.n, d.n)
  // 답변: 질문에 바로 답하고(분모·분자·비율), 완료율이면 남은 업무의 상태 구성을 같은 조회 결과에서 덧붙인다.
  const name = filters.team && filters.team !== companyWorkScope ? await teamLabel(db, user, filters.team) : null
  const subject = [name ?? (filters.team === companyWorkScope ? '회사 전체' : null), filters.name && `${filters.name}님`, filters.keyword && `‘${filters.keyword}’`].filter(Boolean).join(' ') || '열람 가능한 범위'
  const when = filters.period ? `${periodLabel(filters.period) ?? filters.period} ` : ''
  const left = d.n - m.n
  const answer = value == null ? `${subject}의 ${when}대상 업무가 0건이라 ${desc}을 계산할 수 없습니다.`
    : desc === '완료율'
      ? [`${subject}의 ${when}전체 업무 ${d.n}건 중 ${m.n}건이 완료되어 완료율은 ${value}%입니다.`,
        left > 0 ? `남은 업무는 ${left}건으로, ${[['진행 중', d.byStatus.progress], ['대기', d.byStatus.waiting]].filter(([, v]) => v).map(([l, v]) => `${l} ${v}건`).join(', ')}입니다.` : '남은 업무가 없습니다.'].join(' ')
      : `${subject}의 ${when}${desc}${subjectJosa(desc)} ${value}%입니다(${d.n}건 중 ${m.n}건).`
  return { kind: 'stats', sources: [], unavailable: false, context: filters, answer, facts: { num: m.n, den: d.n, denFilters: den, numFilters: num },
    criteria: [`조회 범위: ${subject}`, filters.period ? `기간: ${periodLabel(filters.period) ?? filters.period}` : '기간: 전체', `분모 ${d.n}건 · 분자 ${m.n}건`] }
}

// 앞 답변의 회의(참조 링크)와 같은 날짜·팀에서 결재 상태로 다시 고른다. 열람 범위는 기존 회의 정책과 같다.
async function meetingApprovalFollowup(db, user, routes, question) {
  const refs = routes.map(route => new URLSearchParams(route.split('?')[1] ?? '')).map(p => ({ date: p.get('date'), team: Number(p.get('team')) }))
    .filter(r => /^\d{4}-\d{2}-\d{2}$/u.test(r.date ?? '') && Number.isInteger(r.team))
  if (!refs.length) return { kind: 'meeting', sources: [], unavailable: false, answer: '앞 답변의 회의를 확인하지 못했습니다. 날짜와 팀을 넣어 다시 물어봐 주세요.' }
  const state = /초안|작성\s*중/u.test(question) ? "m.approval_status='DRAFT'" : /대기|기다리/u.test(question) ? "m.approval_status='PENDING'" : "m.approval_status<>'APPROVED'"
  const rows = await query(db, `SELECT CONCAT('team-reports?kind=',m.kind,'&date=',CONVERT(char(10),m.meeting_date,23),'&team=',m.team_id) AS route,
      CONVERT(char(10),m.meeting_date,23) AS day, m.kind, m.approval_status AS approvalStatus, t.name AS teamName
    FROM team_meetings m JOIN teams t ON t.id=m.team_id
    WHERE (@allTeams=1 OR m.team_id=@team) AND m.meeting_date IN (SELECT value FROM OPENJSON(@dates)) AND (@anyTeam=1 OR m.team_id IN (SELECT CAST(value AS int) FROM OPENJSON(@teams))) AND ${state}
    ORDER BY m.meeting_date DESC, t.name`, { allTeams: canViewMeetings(user) ? 1 : 0, team: user.teamId ?? -1, dates: JSON.stringify([...new Set(refs.map(r => r.date))]), teams: JSON.stringify([...new Set(refs.map(r => r.team))]), anyTeam: new Set(refs.map(r => r.team)).size > 1 ? 1 : 0 })
  const label = { APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' }
  const sources = rows.map(r => ({ route: r.route, title: `${r.day} ${r.kind === 'weekly' ? '주간회의' : '일일회의'}`, context: r.teamName, date: r.day, excerpt: '', approvalStatus: r.approvalStatus }))
  return { kind: 'meeting', unavailable: false, sources, criteria: ['앞 답변의 회의와 같은 날짜·팀'],
    answer: rows.length ? [`앞 답변의 회의 중 결재가 끝나지 않은 회의는 ${rows.length}건입니다.`, ...rows.map(r => `· ${r.day} ${r.teamName} ${r.kind === 'weekly' ? '주간' : '일일'}회의 (${label[r.approvalStatus] ?? r.approvalStatus})`)].join('\n')
      : '앞 답변의 회의 중 결재가 끝나지 않은 회의는 없습니다(0건).' }
}

// ── 에이전트 계층(assistant-agent.mjs): 실행 계획 교차 검증 → 자동 복구 → 최소 확인 → 결과 검증 ──
// 복구 실행은 직접 실행과 같은 runTool(등록 도구·runParams 검증·accessDecision·각 실행기의 열람 조건)만 쓴다.
// 복구된 도구·조건의 실행 범위: 원래 계획에서 확인된 범위(팀·본인)를 그대로 넘긴다. 권한은 실행기가 다시 확인한다.
function agentContext(user, { plan = null, params = null, question = '', today }) {
  let scope = ['self', 'my_team', 'team', 'company'].includes(params?.scope) ? params.scope : null
  let team = scope === 'team' ? params.team ?? null : null
  if (!scope && plan) {
    if (plan.scope === 'company') scope = 'company'
    else if (plan.filters?.team === '우리팀') scope = 'my_team'
    else if (plan.filters?.team) { scope = 'team'; team = plan.filters.team }
    else if (plan.filters?.person && plan.filters.person === user.name) scope = 'self'
  }
  const cond = extractConditions(question, { viewerName: user.name, today })
  if (!scope && cond.team) { scope = cond.team === '우리팀' ? 'my_team' : 'team'; team = scope === 'team' ? cond.team : null }
  scope ??= user.teamId ? 'my_team' : canViewAll(user) ? 'company' : 'self'
  return { scope, team, period: periodKeys.includes(cond.period) ? cond.period : null, week: /다음\s*주/u.test(question) ? 'next' : 'this' }
}
function agentToolParams(tool, ctx, user) {
  const teamScope = ctx.scope === 'self' ? (user.teamId ? 'my_team' : 'company') : ctx.scope
  const scoped = scope => ({ scope, ...(scope === 'team' && { team: ctx.team }) })
  if (tool === 'schedule') return { ...scoped(ctx.scope), week: ctx.week }
  if (tool === 'meetings') return { ...scoped(teamScope), ...(ctx.period && { period: ctx.period }) }
  if (['workload', 'assign'].includes(tool)) return scoped(teamScope)
  if (tool === 'priority') return {}
  return scoped(ctx.scope)
}
// 여러 도구 결과를 한 답변으로 합친다(복합 요청). 각 부분의 수치는 해당 실행기 결과 그대로다.
function mergeToolResults(parts) {
  if (parts.length === 1) return parts[0].result
  return { kind: parts.some(p => p.result.kind === 'clarification') ? 'clarification' : 'stats', unavailable: false,
    answer: parts.map(p => `■ ${agentTools[p.tool]?.title ?? p.tool}\n${p.result.answer ?? ''}`).join('\n\n'),
    sources: [...new Map(parts.flatMap(p => p.result.sources ?? []).map(s => [s.route, s])).values()].slice(0, 12),
    criteria: [...new Set(parts.flatMap(p => p.result.criteria ?? []))],
    partFacts: parts.map(p => ({ tool: p.tool, facts: p.result.facts ?? null })) }
}
async function runAgentTools(db, user, tools, ctx, today, question) {
  const parts = []
  for (const tool of tools.slice(0, 2)) {
    const periodMismatch = tool === 'risk' && historicalDelayLimit(question, today, { currentRisk: true })
    if (periodMismatch) return { result: periodMismatch, tools: [], last: null }
    if (tool === 'approvals') { parts.push({ tool, result: await readApprovals(db, user, question, today), params: {} }); continue }
    if (!Object.hasOwn(runFeatures, tool)) {
      parts.push({ tool, result: { kind: 'clarification', sources: [], unavailable: false, answer: '어떤 기록을 확인할지 다시 말씀해 주세요.' }, params: {} })
      continue
    }
    let p
    try { p = runParams(tool, agentToolParams(tool, ctx, user)) } catch (error) {
      if (!(error instanceof ApiError)) throw error
      parts.push({ tool, result: { kind: 'clarification', sources: [], unavailable: false, answer: `${agentTools[tool].title} 조건을 확정하지 못했습니다.` }, params: {} })
      continue
    }
    const { _scope, ...result } = await runTool(db, user, tool, p, today)
    parts.push({ tool, result, params: Object.fromEntries(featureFields[tool].filter(k => p[k] != null).map(k => [k, p[k]])) })
  }
  const merged = mergeToolResults(parts)
  const last = parts.at(-1)
  return { result: { ...merged, run: { feature: parts[0].tool, title: parts.map(p => agentTools[p.tool]?.title).join(' + '), params: parts[0].params,
    executed: parts.every(p => p.result.kind !== 'clarification') } }, tools: parts.map(p => p.tool), last }
}
const onboardingAnswer = [
  '안녕하세요! 업무 현황 확인, 회의록 요약, 업무보고 작성, 오늘 할 일의 우선순위 정리를 도와드릴 수 있어요.',
  '동료에게 묻듯 편하게 말씀해 주세요.',
  '· 오늘 내가 먼저 처리해야 할 일이 뭐야?',
  '· 우리 팀에서 밀린 업무를 정리해 줘.',
  '· 지난주 회의에서 결정된 사항을 알려줘.',
  '· 팀장님께 전달할 주간 업무보고를 작성해 줘.',
  '업무 등록과 수정은 캘린더에서 직접 할 수 있어요.',
].join('\n')
function agentAsk(ask, ctx, question, asked = 0) {
  const state = { v: 1, kind: ask.kind, question, options: ask.options, scope: ctx.scope, team: ctx.team, period: ctx.period, week: ctx.week, asked: asked + 1, ...(ask.plan && { plan: ask.plan }) }
  return { kind: 'clarification', sources: [], unavailable: false, answer: ask.question,
    choices: ask.options.map(option => ({ text: option.text, agent: { choose: option.id } })),
    agent: { status: 'CLARIFY', state } }
}
// 검증된 업무 Query Plan을 그대로 실행한다(질문 재해석 없음). 권한 판단·열람 조건은 기존 실행기와 같다.
async function executeWorkPlan(db, user, rawPlan, question, today, { exact = false } = {}) {
  const plan = validateQueryPlan(rawPlan)
  if (plan.domain !== 'work') throw new QueryPlanError('domain', 'work plan required')
  const access = accessDecision(user, { scope: plan.scope === 'company' ? 'company' : null })
  if (access.decision === 'deny') return { plan, result: { kind: 'assignment', answer: access.answer, sources: [], unavailable: false }, denied: true }
  const filters = filtersFromWorkPlan(plan)
  const result = await assignedWork(db, user, filters, { urgent: plan.intent === 'priority', question, today, countOnly: plan.intent === 'count', companyOnly: false, freeText: Boolean(filters.keyword), exact })
  return { plan, result: plan.sort?.field === 'due' && plan.intent === 'list' ? sortedByDue(result, plan.sort.direction, today) : result, filters }
}

// 마감일 정렬(스키마 v2 sort=due_asc·due_desc). 목록은 이미 마감일 빠른 순(v.[date]=마감일)이라 늦은 순은 뒤집는다.
// 답 첫 줄(건수)은 그대로 두고 정렬 기준과 맨 앞 업무를 덧붙인다. 순서는 검증(verifyOutcome)에서 다시 확인한다.
function sortedByDue(result, direction, today) {
  if (!result.workList || !result.sources?.length) return result
  const asc = [...result.sources].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
  const sources = direction === 'desc' ? asc.reverse() : asc
  const first = sources[0]
  const line = `· ${direction === 'desc' ? '마감이 가장 늦은' : '마감이 가장 이른'} 업무: ${first.title} (${first.date}, ${dueText(first.date, today)})`
  return { ...result, sources, criteria: [...(result.criteria ?? []), direction === 'desc' ? '마감일 늦은 순' : '마감일 빠른 순'],
    answer: [result.answer.split('\n')[0], line, `기준: 마감일이 ${direction === 'desc' ? '늦은' : '빠른'} 순입니다.`].join('\n') }
}

// 스키마 v2 실행(assistant-llm-v2-exec.mjs)용: 검증된 작업 계획을 실행하고 같은 검증을 붙인다.
export async function assistantWorkRun(db, user, plan, { question = '', today = seoulToday(), exact = false } = {}) {
  const ran = await executeWorkPlan(db, user, plan, question, today, { exact })
  const verification = ran.result.workList ? await verifyOutcome(db, user, { tool: 'work', plan: ran.plan, result: ran.result, today }) : null
  return { ...ran, verification }
}

// 직전 결과 집합 복원(F05). 서버가 보관한 직전 결과(assistant-result-store.mjs)의 조건으로 다시 실행하고 현재 권한으로 다시 읽는다.
// 직전 결과는 직전 턴이 실제 업무 조회 결과였을 때만 있다(확인 질문·실패·조회 없는 답 뒤에는 없음 → 되묻는다). 더 넓은 조회로 대신하지 않는다.
// 표시: 이 문장에는 조건이 없어 원문 대조가 의미 없다. 저장된 전체 원문 집합과 다시 읽은 집합이 같을 때만 ‘대조 완료’(conditions: same-set),
// 다르면 바뀐 건수를 밝히고 ‘일부 정보 확인’, 집합을 보관하지 않은 큰 결과(건수만 보관)는 건수가 같아도 ‘수치 대조만 완료’.
async function previousResultAnswer(db, user, input, question, cursor, today) {
  const timing = diagnostics()
  const finish = (response, decision) => {
    response.headers.set('X-Assistant-Engine', 'previous-result')
    response.headers.set('X-Assistant-Decision', decision)
    response.headers.set('X-Assistant-LLM', 'none')
    return timing.finish(response, decision === 'clarify' ? 'context' : 'structured', decision === 'clarify' ? 'clarify' : 'answered')
  }
  const stored = cursor ? null : await previousResult(db, user, input.conversation)
  const last = stored?.parts?.[0]
  if (!last?.plan) {
    if (cursor) return staleWorkPage()
    return finish(Response.json(clarificationReply(question, 'subject', stored?.invalidated
      ? '권한이나 소속이 바뀌어 이전 조회 결과를 다시 열 수 없어요. 어떤 조건의 업무를 볼까요?'
      : '직전 답에는 다시 열 업무 조회 결과가 없어요. 어떤 조건의 업무를 볼까요?')), 'clarify')
  }
  let ran
  try {
    // 저장된 조건(Query Plan)을 다시 검증해 실행한다. 권한은 지금 사용자 기준으로 다시 판단된다.
    const plan = validateQueryPlan({ ...last.plan, intent: 'list', sort: null })
    ran = await timing.measure('sql', () => executeWorkPlan(db, user, plan, question, today))
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return finish(Response.json(clarificationReply(question, 'subject', '직전 조회 조건을 다시 확인하지 못했습니다. 어떤 조건의 업무를 볼까요?')), 'clarify')
  }
  const { plan, result } = ran
  if (ran.denied) return finish(Response.json(result), 'execute')
  const context = result.context ?? validateWorkContext(input.context)
  const restored = new Set(result.sources.map(source => source.route))
  const missing = last.routes ? last.routes.filter(route => !restored.has(route)) : []
  const added = last.routes ? [...restored].filter(route => !last.routes.includes(route)) : []
  let verification = await timing.measure('verify', () => verifyOutcome(db, user, { tool: 'work', plan, result, today }))
  if (verification.status === 'mismatch') return finish(Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }), 'execute')
  const sameTotal = result.sources.length === last.total
  const sameSet = Boolean(last.routes) && !missing.length && !added.length
  verification = { ...verification,
    status: !sameTotal || missing.length || added.length ? 'partial' : sameSet ? 'verified' : 'counted',
    ...(sameSet && { conditions: 'same-set' }),
    note: sameSet ? `직전 결과 ${last.total}건과 원문 집합이 같습니다(${last.at} 조회 기준).`
      : !sameTotal || missing.length || added.length ? '직전 결과와 원문 집합이 달라졌습니다. 현재 열람 가능한 결과만 보여 드립니다.'
      : '직전 결과는 건수만 보관했습니다(원문이 많아 목록은 보관하지 않음). 건수는 같습니다.',
    checks: [...verification.checks, { label: `직전 결과 ${last.total}건과 건수 일치`, ok: sameTotal },
      ...(last.routes ? [{ label: `직전 결과 원문 집합 ${last.routes.length}건과 일치`, ok: sameSet }] : [])] }
  const label = await teamLabel(db, user, plan.filters.team)
  const lead = workLead(plan, { total: result.sources.length, byStatus: sourceStatusCounts(result.sources) }, label)
  const answer = [
    `직전에 조회한 조건 그대로 다시 열었습니다. ${lead ?? `${result.sources.length}건입니다.`}`,
    !result.sources.length && '직전 결과도 0건이라 보여 드릴 원문이 없습니다.',
    !sameTotal && `직전 결과는 ${last.total}건이었는데 지금은 ${result.sources.length}건입니다(수정·삭제 또는 열람 권한 변경).`,
    missing.length && `직전에 보이던 업무 ${missing.length}건이 지금은 조회되지 않습니다(수정·삭제 또는 열람 권한 변경). 현재 열람 가능한 원문만 보여 드립니다.`,
    added.length && `직전 결과에 없던 업무 ${added.length}건이 새로 조회됩니다(등록·수정 또는 권한 변경).`,
  ].filter(Boolean).join('\n')
  return finish(workPage({ ...result, answer, plan, conditions: planView(plan), verification, context: result.context ?? context,
    agent: { status: 'EXECUTE', repairs: [], reference: 'previous-result' } }, cursor, false), 'execute')
}

// ── LLM 전용 기본 조회 경로(개발 서버 전용, assistant-llm-path.mjs). NLU·규칙 해석기·규칙 검증기(checkCandidate)를 쓰지 않는다. ──
// 순서: LLM 해석 → 조건 만들기(실행 전) → 노출 전 검증(원문 근거 대조·업체 대조 → 두 번째 해석과 비교) → 실행(권한) → 독립 SQL 검산 → 템플릿 답.
// 노출 전 검증에서 틀린 증거가 하나라도 나오면 실행하지 않고 확인 카드(조건 칩 + '네, 이대로 조회')를 보여 준다(사용자 방침: 틀린 데이터는 내보내지 않는다).
// 규칙은 조건을 고치지 않고 거부만 한다. 확인 표시는 최대 '수치 대조만'(counted)이다(scopeFinalVerification).
const meetingApprovalText = { pending: '결재 대기', draft: '초안', approved: '승인' }
const conditionText = plan => planView(plan).items.filter(item => !['intent', 'dateField'].includes(item.field)).map(item => `${item.label} ${item.text}`)
// 사용자에게 보여 줄 짧은 조건 문구(템플릿 답 첫머리). 실제로 센 조건을 빠짐없이 쓰되 라벨·내부 표기는 뺀다.
const monthDay = date => { const [, m, d] = String(date).split('-'); return `${Number(m)}월 ${Number(d)}일` }
function plainConditions(plan) {
  const f = plan.filters
  const parts = [plan.scope === 'company' ? '회사 전체' : f.team ? '우리 팀' : '']
  if (f.person) parts.push(`${f.person} 님`)
  if (f.companies?.length) parts.push(f.companies.join('·'))
  if (f.excludeCompanies?.length) parts.push(`${f.excludeCompanies.join('·')} 제외`)
  if (f.keyword) parts.push(`‘${f.keyword}’ 관련`)
  if (f.period) {
    const range = !f.period.start ? `${monthDay(f.period.end)}까지` : f.period.start === f.period.end ? monthDay(f.period.end) : `${monthDay(f.period.start)}~${monthDay(f.period.end)}`
    parts.push(`${range} ${{ due: '마감', completed: '완료', overlap: '진행' }[f.period.field] ?? ''}`.trim())
  }
  if (f.overdue) parts.push('기한 지난')
  parts.push(planView(plan).items.find(item => item.field === 'status')?.text ?? '')
  return parts.filter(Boolean).join(' · ')
}
function llmTemplateAnswer(parts) {
  return parts.map(part => {
    if (part.tool === 'meeting_count') {
      const f = part.plan.filters
      const label = [f.period && `${f.period.start}~${f.period.end}`, f.approvalStatus && meetingApprovalText[f.approvalStatus]].filter(Boolean).join(' ')
      return `${label ? `${label} ` : ''}회의록은 ${part.total}건입니다.`
    }
    const counts = sourceStatusCounts(part.result.sources)
    const mix = part.plan.filters.status === 'open' || part.plan.filters.status === 'all'
      ? Object.entries(counts).filter(([, n]) => n).map(([key, n]) => `${describeStatus(key)} ${n}`).join(' · ') : ''
    const total = part.result.sources.length
    return `${plainConditions(part.plan)} 업무는 ${total}건이에요.${mix && total ? ` (${mix})` : ''}`
  }).join(' ')
}
// LLM 요청 목록 → 실행 전 조건 목록. 조건으로 옮길 수 없으면 { error }.
function llmPlansOf(requests, { question, today, user, companies, context, people = [] }) {
  try {
    return { plans: requests.filter(item => ['work', 'meeting_count'].includes(item.action)).map(request => request.action === 'work'
      ? { tool: 'work', plan: validateQueryPlan(workPlanFromRequest(request, { question, today, viewerName: user.name, companies, context, people })), notes: statusNotes(request, question) }
      : { tool: 'meeting_count', plan: validateQueryPlan(meetingPlanFromRequest(request, { today, context, question })) }) }
  } catch (error) {
    if (error instanceof LlmRequestError) return { error: `${error.message} 조건을 다시 말씀해 주세요.` }
    if (error instanceof QueryPlanError) return { error: '요청 조건을 실행 가능한 조회로 옮기지 못했습니다. 조건을 다시 말씀해 주세요.', format: true }
    throw error
  }
}
// 확인 카드: 실행하지 않고 해석한 조건과 확인이 필요한 이유를 보여 준다. 조건 칩은 화면에서 바로 고칠 수 있다(editedPlanAnswer).
function llmConfirmCard(question, plan, reasons) {
  const ask = { kind: 'confirm', question: `이렇게 조회할까요? (${conditionText(plan).join(', ')})`, plan, options: [{ id: 'yes', text: '네, 이대로 조회' }] }
  const asked = agentAsk(ask, { scope: null, team: null, period: null, week: 'this' }, question)
  return { ...asked, plan, conditions: planView(plan),
    answer: `${ask.question} 확인이 필요한 이유: ${reasons.join(' ')} 다르면 아래 조건을 고치거나 다시 말씀해 주세요.` }
}
async function runLlmPlans(db, user, plans, { question, today, context, answerFor = null, extra = {} }) {
  const parts = []
  for (const { tool, plan } of plans) {
    if (tool === 'work') {
      const ran = await executeWorkPlan(db, user, plan, question, today)
      if (ran.denied || ran.result.clarification) return { response: Response.json(ran.result) }
      if (!ran.result.workList) return { response: Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }) }
      const verification = await verifyOutcome(db, user, { tool: 'work', plan: ran.plan ?? plan, result: ran.result, today })
      if (verification.status === 'mismatch') return { response: Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }) }
      parts.push({ tool: 'work', plan: ran.plan ?? plan, result: ran.result, verification })
    } else {
      const data = await executeMeetingCount(db, user, plan.domain === 'approval' ? 'count_approvals' : 'count_meetings', plan)
      parts.push({ tool: 'meeting_count', plan, total: data.total })
    }
  }
  if (!parts.length) return { response: Response.json(clarificationReply(question, 'subject', '어떤 조건의 업무를 볼까요?')) }
  const written = answerFor ? await answerFor(parts) : null
  const answer = written?.answer ?? llmTemplateAnswer(parts)
  if (parts.length === 1 && parts[0].tool === 'work') {
    const [{ plan, result, verification }] = parts
    return { response: workPage({ ...result, ...extra, ...(written?.meta ?? {}), answer, plan, conditions: planView(plan), verification, context: result.context ?? context,
      agent: { status: 'EXECUTE', repairs: [], tool: 'work' } }, null, plan.intent === 'count') }
  }
  const workParts = parts.filter(part => part.tool === 'work')
  return { response: Response.json({ kind: 'assignment', unavailable: false, ...extra, ...(written?.meta ?? {}), answer, sources: workParts.flatMap(part => part.result.sources).slice(0, 10),
    verification: { status: workParts.every(part => part.verification?.status === 'verified') ? 'verified' : 'counted', checks: [] },
    agent: { status: 'EXECUTE', repairs: [], tool: parts.length > 1 ? 'multi' : parts[0].tool },
    parts: parts.map(part => part.tool === 'work' ? { tool: 'work', plan: part.plan, total: part.result.sources.length } : { tool: part.tool, plan: part.plan, total: part.total }) }) }
}
async function llmBasicAnswer(db, user, input, question, today, model) {
  const started = performance.now()
  const companies = await knownCompanies(db)
  const people = await knownPeople(db)
  // 이전 조건은 후속 질문일 때만 쓴다(서버 판단). 새 질문이면 LLM에 넘기지 않고 조건도 잇지 않는다.
  const given = validateWorkContext(input.context)
  const context = given && followsUp(question) ? given : null
  const shown = conditionsFromContext(context, user.name)
  const planned = await llmPlanRequests(model, question, { companies, people, context: shown })
  let formatErrors = planned.formatError ? 1 : 0, calls = 1, llmMs = planned.ms, decision = 'answered'
  const headers = response => {
    response.headers.set('X-Assistant-Engine', `llm-basic;${model}`)
    response.headers.set('X-Assistant-LLM-Calls', String(calls))
    response.headers.set('X-Assistant-LLM-Format-Errors', String(formatErrors))
    response.headers.set('X-Assistant-LLM-Ms', String(llmMs))
    response.headers.set('X-Assistant-Decision', decision)
    response.headers.set('X-Assistant-Total-Ms', String(Math.round(performance.now() - started)))
    return response
  }
  const ask = text => { decision = 'clarify'; return headers(Response.json(clarificationReply(question, 'subject', text))) }
  if (!planned.requests.length) return ask('질문을 조회 조건으로 바꾸지 못했습니다. 범위·상태·기간을 한 문장으로 다시 말씀해 주세요.')
  const first = planned.requests[0]
  // ‘other’: LLM 경로가 다루지 않는 사내 정보. null을 돌려주면 라우트가 기존 경로로 처리한다.
  if (first.action === 'other') return null
  // 예측·전망은 서버가 지원 안 함으로 답한다(LLM이 업무 조회로 고르더라도)
  if (forecastRequest.test(question) && first.action !== 'unsupported') {
    decision = 'unsupported'
    return headers(Response.json({ kind: 'help', unavailable: false, sources: [], answer: '예측이나 전망은 답할 수 없어요. 지금은 업무 조회(범위·상태·기간·업체·검색어)와 회의록 건수만 답할 수 있습니다.' }))
  }
  // 등록·수정·삭제·승인 요청도 서버가 지원 안 함으로 답한다(LLM이 조회로 고르더라도). 비서는 읽기 전용이다.
  if (actionRequest.test(question) && first.action !== 'unsupported') {
    decision = 'unsupported'
    return headers(Response.json({ kind: 'help', unavailable: false, sources: [], answer: '업무 등록·수정·삭제·승인은 비서가 대신할 수 없어요. 해당 화면에서 직접 해 주세요. 조회는 도와드릴 수 있습니다.' }))
  }
  if (first.action === 'ask') return ask(first.clarify || '어떤 조건의 업무를 볼까요?')
  if (first.action === 'unsupported') {
    decision = 'unsupported'
    return headers(Response.json({ kind: 'help', unavailable: false, sources: [],
      answer: `${first.clarify ? `${first.clarify} ` : ''}지금은 업무 조회(범위·상태·기간·업체·검색어)와 회의록 건수만 답할 수 있습니다.` }))
  }
  const built = llmPlansOf(planned.requests, { question, today, user, companies, context, people })
  if (built.error) { if (built.format) formatErrors++; return ask(built.error) }
  if (!built.plans.length) return ask('어떤 조건의 업무를 볼까요?')
  // 확인이 필요할 때: 업무 조회 하나면 확인 카드, 복합·회의록이면 다시 묻는다(확인 카드는 업무 조건 칩만 고칠 수 있다).
  const doubt = reasons => {
    decision = 'confirm'
    if (built.plans.length === 1 && built.plans[0].tool === 'work') return headers(Response.json(llmConfirmCard(question, built.plans[0].plan, reasons)))
    return headers(Response.json(clarificationReply(question, 'subject', `${reasons.join(' ')} 조건을 나눠서 다시 말씀해 주세요.`)))
  }
  // ① 원문 근거 대조·업체 대조(LLM 호출 없음)
  const reasons = built.plans.flatMap(item => item.notes ?? []).concat(built.plans.filter(item => item.tool === 'work').flatMap(item => planDoubts(question, item.plan,
    { today, companies, people, siblings: built.plans.filter(other => other !== item).map(other => other.plan), inherited: shown })))
  const warnings = [...new Set(reasons)]
  // ② 두 번째 해석: 표본 추출로 다시 읽어 같은 조회가 나오는지 본다. 다르면 모델이 확신하지 못한 해석이다.
  const again = await llmPlanRequests(model, question, { companies, people, context: shown, second: true })
  calls++; llmMs += again.ms
  const rebuilt = again.requests.length && !['ask', 'unsupported'].includes(again.requests[0].action)
    ? llmPlansOf(again.requests, { question, today, user, companies, context, people }) : { error: true }
  const agreed = !rebuilt.error && rebuilt.plans.length === built.plans.length && built.plans.every((item, index) => samePlan(item.plan, rebuilt.plans[index].plan))
  if (!agreed) {
    const other = !rebuilt.error && rebuilt.plans[0]?.tool === 'work' ? ` 다른 해석: ${conditionText(rebuilt.plans[0].plan).join(', ')}.` : ''
    warnings.push(`질문을 다르게 이해할 수도 있어요.${other.replace(' 다른 해석:', ' 다르게 이해하면:')}`)
  }
  if (warnings.length) decision = 'answered-with-warning'
  // ③ 실행 → 답 쓰기(LLM) → 답 대조(서버). 대조에 걸리면 템플릿 답. 경고는 서버가 답 끝에 붙인다(LLM에 맡기지 않는다).
  const answerFor = async parts => {
    const tail = ''
    if (parts.length !== 1 || parts[0].tool !== 'work') return { answer: `${llmTemplateAnswer(parts)}${tail}`, meta: { answerBy: 'template', warnings } }
    const [{ plan, result }] = parts
    const f = plan.filters
    const counts = sourceStatusCounts(result.sources)
    const items = [...result.sources].map(source => ({ source, m: workExcerpt.exec(source.excerpt ?? '')?.groups ?? {} }))
      .sort((a, b) => String(a.m.due ?? '').localeCompare(String(b.m.due ?? ''))).slice(0, 5)
      .map(({ source, m }) => ({ title: source.title, company: m.company ?? null, due: m.due ?? null, status: m.status ?? null }))
    const facts = { total: result.sources.length, counts, items, period: f.period, status: f.status, overdue: f.overdue, scope: f.person ? (f.person === user.name ? 'self' : 'person') : plan.scope, person: f.person ?? null,
      companies: f.companies ?? [], excludeCompanies: f.excludeCompanies ?? [], viewerName: user.name, days: null }
    // 기본 답(템플릿)을 주고 말만 다듬게 한다. 경고는 LLM에 주지 않고 서버가 답 끝에 붙인다.
    const shown = { 질문: question, 기본_답: llmTemplateAnswer(parts),
      업무: items.slice(0, 3).map(item => ({ 이름: item.title, 업체: item.company, 마감: item.due, 상태: item.status })) }
    const wrote = await llmWriteAnswer(model, shown)
    calls++; llmMs += wrote.ms
    const problems = answerProblems(wrote.text, facts)
    if (problems.length) return { answer: `${llmTemplateAnswer(parts)}${tail}`, meta: { answerBy: 'template', answerProblems: problems, llmAnswer: wrote.text, warnings } }
    return { answer: `${wrote.text}${tail}`, meta: { answerBy: 'llm', warnings } }
  }
  const ran = await runLlmPlans(db, user, built.plans, { question, today, context, answerFor })
  return headers(ran.response)
}
// 확인 카드에서 '네, 이대로 조회'를 누른 경우: 질문을 다시 해석하지 않고 카드에 보였던 조건을 그대로 실행한다(서버가 다시 검증).
async function llmConfirmedAnswer(db, user, input, state, today, model) {
  const retry = () => Response.json(clarificationReply(state.question, 'subject', '확인한 조건을 다시 읽지 못했습니다. 질문을 다시 말씀해 주세요.'))
  let plan
  try { plan = validateQueryPlan(state.plan) } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return retry()
  }
  if (plan.domain !== 'work') return retry()
  const ran = await runLlmPlans(db, user, [{ tool: 'work', plan }], { question: state.question, today, context: validateWorkContext(input.context) })
  ran.response.headers.set('X-Assistant-Engine', `llm-basic;${model}`)
  ran.response.headers.set('X-Assistant-Decision', 'confirmed')
  return ran.response
}

async function analyzeWorkRequest(db, user, question, today, previous = null) {
  const expanded = expandAliases(question)
  const possibleRelations = exclusionMentioned(expanded) ||/보다|대비|비해|그\s*중/u.test(expanded)
  return analyzeWorkRequests(expanded, { today, viewerName: user.name, previous,
    companies: possibleRelations ? await knownCompanies(db) : [] })
}

async function answerWorkRequests(db, user, requests, question, today, cursor) {
  const timing = diagnostics()
  const plans = requests.map(part => {
    if (part.unresolved) return null
    const period = part.period
    const base = workPlanFromFilters({ ...defaultScope, team: part.team, name: part.person, status: part.status,
      companies: part.companies, excludeCompanies: part.excludeCompanies }, { today })
    return validateQueryPlan({ ...base, intent: part.output, filters: { ...base.filters, period } })
  })
  const missing = verifyWorkRequests(requests, plans)
  const parts = []
  for (let index = 0; index < plans.length; index++) {
    if (missing.includes(index)) continue
    const ran = await timing.measure('sql', () => executeWorkPlan(db, user, plans[index], requests[index].evidence, today))
    if (ran.denied || ran.result.clarification) {
      return timing.finish(Response.json(ran.result), 'structured', ran.result.clarification ? 'clarify' : 'permission')
    }
    if (!ran.result.workList) {
      return timing.finish(Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }), 'structured', 'unavailable')
    }
    const verification = await timing.measure('verify', () => verifyOutcome(db, user, { tool: 'work', plan: ran.plan, result: ran.result, today }))
    if (verification.status === 'mismatch') {
      return timing.finish(Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }), 'structured', 'unavailable')
    }
    // 하위 요청마다 그 요청의 원문 구절로 상태·기한·기간을 대조한다.
    parts.push({ ...ran, verification: scopeByText(verification, ran.plan, requests[index].evidence, today), index })
  }
  const finish = (response, decision) => {
    response.headers.set('X-Assistant-Engine', 'structured-request')
    response.headers.set('X-Assistant-Decision', decision)
    response.headers.set('X-Assistant-LLM', 'none')
    return timing.finish(response, decision === 'clarify' ? 'context' : 'structured', decision === 'clarify' ? 'clarify' : 'answered')
  }
  if (missing.length) {
    if (cursor) return staleWorkPage()
    const unresolved = requests[missing[0]]
    const pending = clarificationReply(question, unresolved.clarifyField ?? 'subject',
      unresolved.unresolved ?? '요청하신 조건을 확인하지 못했습니다. 어떤 범위로 조회할까요?')
    return finish(Response.json({ ...pending,
      answer: [...parts.map(part => part.result.answer), pending.answer].join('\n\n'),
      ...(parts.length && { agent: { status: 'PARTIAL', repairs: [] } }) }), 'clarify')
  }
  if (parts.length === 1) {
    const [{ result, plan, verification }] = parts
    const label = await teamLabel(db, user, plan.filters.team)
    const summary = workLead(plan, { total: result.sources.length, byStatus: sourceStatusCounts(result.sources) }, label)
    const excluded = requests[0].excludedStates?.map(workStatusLabel).join('·')
    const answer = [summary ?? result.answer, excluded && `${excluded} 상태의 업무는 제외했습니다.`].filter(Boolean).join('\n')
    return finish(workPage({ ...result, answer, plan, conditions: planView(plan), verification,
      presentation: plan.intent }, cursor, plan.intent === 'count'), 'execute')
  }
  if (cursor) return staleWorkPage()
  // 여러 하위 요청의 결과는 하위 요청별로 보관한다(사용자×대화×턴×하위 요청).
  for (const part of parts) collectPart(part.result, part.plan)
  const statuses = parts.map(part => part.verification.status)
  const verification = { status: statuses.every(s => s === 'verified') ? 'verified' : statuses.every(s => ['verified', 'counted'].includes(s)) ? 'counted' : 'partial',
    ...(statuses.every(s => s === 'verified') && { conditions: 'checked' }), checks: parts.flatMap(part => part.verification.checks) }
  if (requests[0].comparison === 'base' && requests[1].comparison === 'target') {
    const [base, target] = parts
    const [a, b] = parts.map(part => part.result.sources.length)
    const diff = b - a
    const rate = pct(diff, a)
    const answer = `완료일 기준 ${base.plan.filters.period.key} ${a}건 → ${target.plan.filters.period.key} ${b}건. ${diff === 0
      ? '같습니다.' : `${Math.abs(diff)}건 ${diff > 0 ? '많습니다' : '적습니다'}${rate == null ? '' : `(${rate > 0 ? '+' : ''}${rate}%)`}.`}`
    return finish(Response.json({ kind: 'stats', answer, sources: [], unavailable: false, verification,
      criteria: base.result.criteria?.filter(item => !item.includes(base.plan.filters.period.key)) }), 'execute')
  }
  const sections = parts.map(({ result, plan }, index) => {
    const count = result.sources.length
    const { period } = plan.filters
    const heading = plan.intent === 'count' && !period ? '전체' : period?.field === 'due'
      ? `마감일 ${period.start ?? ''}${period.start === period.end ? '' : `~ ${period.end ?? ''}`}` : `조회 ${index + 1}`
    return [`${heading} · ${count ? `${count}건` : '해당 업무가 없습니다.'}`, ...(plan.intent === 'list' ? result.sources.slice(0, 10).map(source => `· ${source.title} (${source.date})`) : []),
      ...(plan.intent === 'list' && count > 10 ? [`나머지 ${count - 10}건은 관련 원문에서 확인할 수 있습니다.`] : [])].join('\n')
  })
  return finish(Response.json({ kind: 'assignment', unavailable: false, verification, answer: sections.join('\n\n'),
    sources: parts.filter(part => part.plan.intent === 'list').flatMap(part => part.result.sources),
    context: parts[0].result.context, criteria: parts[0].result.criteria }), 'execute')
}

// 계층 C 데이터 검증: 업무 실행기(workFilter)와 독립된 SQL로 다시 센다. 같은 집계 함수를 두 번 부르지 않는다.
// 독립 검산 범위: 팀·담당자·상태·기한 초과·업체 포함/제외·기간·개인 업무. 검색어·제외 검색어가 있으면 검산 범위 밖(partial)으로 밝힌다.
const independentStates = { done: ['DONE'], progress: ['IN_PROGRESS'], waiting: ['WAITING'], open: ['IN_PROGRESS', 'WAITING'], all: ['DONE', 'IN_PROGRESS', 'WAITING'], overdue: ['IN_PROGRESS', 'WAITING'] }
async function independentWorkCount(db, user, plan, today) {
  const f = plan.filters
  if (f.keyword || f.excludeKeywords?.length || f.role || f.recordId) return null
  const states = typeof f.status === 'string' ? independentStates[f.status] : f.status?.include?.flatMap(s => independentStates[s] ?? []) ?? independentStates.open
  if (!states?.length) return null
  const where = ['w.deleted_at IS NULL', '(w.personal_owner_id=@me OR (w.personal_owner_id IS NULL AND w.team_id IS NOT NULL AND (@all=1 OR w.team_id=@myTeam)))',
    'w.status IN (SELECT value FROM OPENJSON(@states))']
  const params = { me: user.id, all: canViewAll(user) ? 1 : 0, myTeam: user.teamId ?? -1, states: JSON.stringify(states), today }
  if (plan.scope === 'company') where.push('w.personal_owner_id IS NULL')
  else if (f.team === '우리팀') where.push('w.personal_owner_id IS NULL AND w.team_id=@myTeam')
  else if (f.team) {
    const teams = await query(db, 'SELECT id, REPLACE(name,N\' \',N\'\') AS k FROM teams')
    const k = f.team.replace(/\s/gu, '')
    const exact = teams.filter(t => t.k === k)
    const ids = (exact.length ? exact : k.endsWith('팀') && k.length > 2 ? teams.filter(t => t.k.startsWith(k.slice(0, -1))) : []).map(t => t.id)
    if (!ids.length) return null
    where.push('w.personal_owner_id IS NULL AND w.team_id IN (SELECT CAST(value AS int) FROM OPENJSON(@teamIds))'); params.teamIds = JSON.stringify(ids)
  }
  if (f.person) {
    const people = await query(db, `SELECT id FROM team_users WHERE name=@p OR name LIKE @p+N' (%'`, { p: f.person })
    if (people.length !== 1) return null
    where.push('w.assignee_id=@person'); params.person = people[0].id
  }
  if (f.personal === 'only') where.push('w.personal_owner_id=@me')
  if (f.overdue || f.status === 'overdue') where.push("w.status<>'DONE' AND w.due_date<@today")
  else if (f.notOverdue) where.push("w.status<>'DONE' AND w.due_date>=@today")
  const included = [f.company, ...(f.companies ?? [])].filter(Boolean)
  if (included.length) { where.push("REPLACE(ISNULL(w.company,N''),N' ',N'') IN (SELECT value FROM OPENJSON(@inc))"); params.inc = JSON.stringify(included.map(c => c.replace(/\s/gu, ''))) }
  if (f.excludeCompanies?.length) { where.push("REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (SELECT value FROM OPENJSON(@exc))"); params.exc = JSON.stringify(f.excludeCompanies.map(c => c.replace(/\s/gu, ''))) }
  if (f.period) {
    const field = f.period.field === 'overlap' && f.status === 'done' ? 'completed' : f.period.field
    const col = { due: 'w.due_date', start: 'w.start_date', completed: 'w.completed_date' }[field]
    if (field === 'overlap') { if (f.period.end) where.push('w.start_date<=@to'); if (f.period.start) where.push('w.due_date>=@from') }
    else if (col) { if (f.period.start) where.push(`${col}>=@from`); if (f.period.end) where.push(`${col}<=@to`) }
    else return null
    Object.assign(params, f.period.start && { from: f.period.start }, f.period.end && { to: f.period.end })
  }
  const [row] = await query(db, `SELECT COUNT(*) AS n FROM team_work w WHERE ${where.join(' AND ')}`, params)
  return row?.n ?? null
}
// v2 답 문장 다듬기용 사실(llmBasicAnswer의 answerFor와 같은 모양)
function workAnswerFacts(plan, result, user) {
  const f = plan.filters
  const items = [...result.sources].map(source => ({ source, m: workExcerpt.exec(source.excerpt ?? '')?.groups ?? {} }))
    .sort((a, b) => String(a.m.due ?? '').localeCompare(String(b.m.due ?? ''))).slice(0, 5)
    .map(({ source, m }) => ({ title: source.title, company: m.company ?? null, due: m.due ?? null, status: m.status ?? null }))
  return { total: result.sources.length, counts: sourceStatusCounts(result.sources), items, period: f.period, status: f.status, overdue: f.overdue,
    scope: f.person ? (f.person === user.name ? 'self' : 'person') : plan.scope, person: f.person ?? null,
    companies: f.companies ?? [], excludeCompanies: f.excludeCompanies ?? [], viewerName: user.name, days: null }
}
function sourceStatusCounts(sources = []) {
  const counts = { done: 0, progress: 0, waiting: 0 }
  for (const s of sources) { const k = { 완료: 'done', '진행 중': 'progress', 대기: 'waiting' }[workExcerpt.exec(s.excerpt ?? '')?.groups?.status]; if (k) counts[k]++ }
  return counts
}
// 독립 검산 공통: 업무 열람 조건과 대상 범위(본인·팀·회사)를 실행기 코드와 따로 적는다.
const independentVisible = '(w.deleted_at IS NULL AND (w.personal_owner_id=@me OR (w.personal_owner_id IS NULL AND w.team_id IS NOT NULL AND (@all=1 OR w.team_id=@myTeam))))'
const independentScope = f => f.self ? '(w.assignee_id=@me OR w.personal_owner_id=@me)' : f.scopeTeamId ? 'w.personal_owner_id IS NULL AND w.team_id=@scopeTeam' : f.company ? 'w.personal_owner_id IS NULL' : '1=1'
const independentParams = (user, f) => ({ me: user.id, all: canViewAll(user) ? 1 : 0, myTeam: user.teamId ?? -1, scopeTeam: f.scopeTeamId ?? -1 })
// 확인 범위 표시(P0-SPEC-SPLIT-01 후속). 수치 검산(verified)을 세 가지로 나눈다.
//   verified — 계획의 상태·기한·기간 조건을 원문 판독으로 대조했고 수치도 맞다
//   repaired — 검증기가 원문과 다른 조건을 고친 뒤 실행했고 수치가 맞다(해석기 오류가 있었다는 뜻)
//   counted  — 수치는 맞지만 계획의 일부 조건을 원문에서 읽지 못해 대조하지 않았다
const coverageLabel = { status: '상태', overdue: '기한 초과', period: '기간' }
function scopedVerification(verification, { plan, agentInfo, request }) {
  if (verification?.status !== 'verified') return verification
  // 판독 실패: 시간·상태를 가리킬 수 있는 말을 검증기가 요구로 읽지 못했으면 조건이 맞는지 모른다(보정했더라도 확답하지 않는다).
  const unread = request?.requirements?.unread ?? []
  if (unread.length) {
    return { ...verification, status: 'counted', note: `원문의 ${unread.map(cue => `‘${cue.phrase}’`).join('·')} 표현을 검증기가 조건으로 읽지 못해 수치만 독립 조회와 대조했습니다.`,
      checks: [...verification.checks, { label: `원문에서 읽지 못한 ${unread.map(cue => cue.kind === 'period' ? '기간' : '상태').join('·')} 표현`, ok: false }] }
  }
  if (agentInfo?.status === 'REPAIR' && agentInfo.conditions) {
    return { ...verification, status: 'repaired', note: '요청 원문과 다른 조회 조건을 보정한 뒤 실행했습니다. 수치는 독립 조회와 대조했습니다.' }
  }
  if (!plan?.filters || !request?.requirements) return verification
  const { checked, unchecked } = requirementCoverage(request.requirements, plan.filters)
  if (unchecked.length) {
    return { ...verification, status: 'counted', note: `${unchecked.map(field => coverageLabel[field]).join('·')} 조건은 원문에서 확인하지 못해 대조하지 않았습니다. 수치만 독립 조회와 대조했습니다.`,
      checks: [...verification.checks, { label: `원문 대조하지 못한 조건: ${unchecked.map(field => coverageLabel[field]).join('·')}`, ok: false }] }
  }
  // 원문 대조를 거친 응답만 conditions 표시를 단다. 이 표시가 없는 'verified'는 최종 출구(scopeFinalVerification)에서 '수치 대조만'으로 낮춘다.
  return { ...verification, conditions: 'checked', checks: [...verification.checks, ...(checked.length ? [{ label: `원문 조건(${checked.map(field => coverageLabel[field]).join('·')}) 대조`, ok: true }] : [])] }
}
// 업무 계획을 주어진 원문 구절(하위 요청·처음 질문·이번 문장)과 대조한다.
const scopeByText = (verification, plan, text, today) => scopedVerification(verification, { plan, agentInfo: null, request: { requirements: requirementSpec(String(text ?? ''), today) } })
// 최종 출구: 원문 조건 대조 표시(conditions) 없이 'verified'로 나가는 응답은 '수치 대조만 완료'(counted)로 낮춘다.
// 업무 외 기능(회의·통계·업무량·일정 등)의 조건은 원문 판독 대상이 아니므로 이 규칙으로 모두 counted가 된다.
export function scopeFinalVerification(payload) {
  const v = payload?.verification
  if (v?.status !== 'verified' || v.conditions) return payload
  return { ...payload, verification: { ...v, status: 'counted', note: v.note ?? '요청 조건은 원문과 대조하지 않았습니다. 수치만 독립 조회와 대조했습니다.' } }
}
// 보정 코드 → 고친 조회 조건(확인 질문 생략 판단에 쓴다).
const repairFields = { REQUIREMENT_STATUS: ['status'], STATUS_CONTRADICTION: ['status'], REQUIREMENT_PERIOD: ['period'], REQUIREMENT_OVERDUE: ['overdue', 'status'],
  POLARITY: ['company', 'keyword', 'status', 'overdue'], MISSING_EXCLUSION: ['company', 'exclude'], EXCLUSION_AS_KEYWORD: ['exclude', 'keyword'], SCOPE_AS_KEYWORD: ['exclude'], MISSING_SELF: ['person'] }
function repairNotice(repairs, plan) {
  const applied = planView(plan).items.filter(item => !['intent', 'dateField'].includes(item.field)).map(item => `${item.label} ${item.text}`).join(' · ')
  return `요청 조건에 맞게 조회 조건을 보정했습니다: ${repairs.join(' ')}\n적용 조건: ${applied}`
}

// 반환: { status: verified|partial|mismatch|unchecked, checks:[{label, ok}], note }
async function verifyOutcome(db, user, { tool, plan, result, today }) {
  if (result.partFacts) {
    const parts = await Promise.all(result.partFacts.map(p => verifyOutcome(db, user, { tool: p.tool, result: { facts: p.facts }, today })))
    const checks = parts.flatMap(p => p.checks)
    return { status: parts.some(p => p.status === 'mismatch') ? 'mismatch' : parts.every(p => p.status === 'verified') ? 'verified' : checks.length ? 'partial' : 'unchecked', checks }
  }
  const checks = []
  try {
    if (tool === 'work' && plan && result.workList) {
      const sources = result.sources ?? []
      const byStatus = sourceStatusCounts(sources)
      checks.push({ label: '상태별 합계 = 전체 건수', ok: byStatus.done + byStatus.progress + byStatus.waiting === sources.length })
      if (plan.sort?.field === 'due' && plan.intent === 'list') checks.push({ label: `마감일 ${plan.sort.direction === 'desc' ? '늦은' : '빠른'} 순서`,
        ok: sources.every((x, i) => i === 0 || (plan.sort.direction === 'desc' ? sources[i - 1].date >= x.date : sources[i - 1].date <= x.date)) })
      const excluded = (plan.filters.excludeCompanies ?? []).map(c => c.replace(/\s/gu, ''))
      if (excluded.length) checks.push({ label: `제외 업체(${plan.filters.excludeCompanies.join(', ')}) 미포함`, ok: sources.every(s => !excluded.includes((workExcerpt.exec(s.excerpt ?? '')?.groups?.company ?? '').replace(/\s/gu, ''))) })
      const n = await independentWorkCount(db, user, plan, today)
      if (n == null) {
        // 검색어 조건: 표시된 결과 각 행이 포함·제외 검색어를 실제로 만족하는지 확인한다(누락 여부는 검산하지 않는다고 밝힌다).
        const words = (plan.filters.keyword ?? '').split(/\s+/u).filter(Boolean).slice(0, 2)
        const outs = plan.filters.excludeKeywords ?? []
        if (words.length) checks.push({ label: `모든 결과에 ‘${words.join(' ')}’ 포함`, ok: sources.every(s => words.every(w => s.title.includes(w) || s.excerpt.includes(w))) })
        if (outs.length) checks.push({ label: `모든 결과에서 ‘${outs[0]}’ 제외`, ok: sources.every(s => !s.title.includes(outs[0]) && !s.excerpt.includes(outs[0])) })
        return { status: checks.every(c => c.ok) ? 'partial' : 'mismatch', checks, note: '검색어 조건은 결과 각 행만 확인했고, 빠진 업무가 없는지는 검산하지 않았습니다.' }
      }
      checks.push({ label: `독립 SQL 건수 ${n}건 일치`, ok: n === sources.length })
    } else if (tool === 'schedule' && result.facts) {
      const { from, to, days, scopeTeamId, self } = result.facts
      const scopeSql = self ? '(w.assignee_id=@me OR w.personal_owner_id=@me)' : scopeTeamId ? 'w.personal_owner_id IS NULL AND w.team_id=@scopeTeam' : 'w.personal_owner_id IS NULL'
      const rows = await query(db, `SELECT d.day, SUM(CASE WHEN w.start_date=d.day THEN 1 ELSE 0 END) AS s, SUM(CASE WHEN w.due_date=d.day THEN 1 ELSE 0 END) AS e
        FROM (SELECT CAST(value AS date) AS day FROM OPENJSON(@days)) d LEFT JOIN team_work w ON w.deleted_at IS NULL AND w.status<>'DONE' AND (w.start_date=d.day OR w.due_date=d.day)
          AND (w.personal_owner_id=@me OR (w.personal_owner_id IS NULL AND w.team_id IS NOT NULL AND (@all=1 OR w.team_id=@myTeam))) AND ${scopeSql}
        GROUP BY d.day`, { days: JSON.stringify(days.map(d => d.day)), me: user.id, all: canViewAll(user) ? 1 : 0, myTeam: user.teamId ?? -1, scopeTeam: scopeTeamId ?? -1 })
      const byDay = new Map(rows.map(r => [new Date(r.day).toISOString().slice(0, 10), r]))
      checks.push({ label: `날짜별 시작·마감 건수 독립 SQL 일치(${from} ~ ${to})`, ok: days.every(d => (byDay.get(d.day)?.s ?? 0) === d.start && (byDay.get(d.day)?.e ?? 0) === d.due) })
    } else if (tool === 'workload' && result.facts) {
      const { scopeTeamId, company, rows } = result.facts
      const [m] = await query(db, `SELECT COUNT(DISTINCT name) AS n FROM team_users WHERE is_active=1 AND ${scopeTeamId ? 'team_id=@t' : company ? 'team_id IS NOT NULL' : '1=0'}`, { t: scopeTeamId ?? -1 })
      checks.push({ label: `활성 구성원 ${m?.n ?? 0}명 모두 표시`, ok: rows >= (m?.n ?? 0) })
    } else if (tool === 'stats' && result.facts?.den != null) {
      const { num, den, denFilters, numFilters } = result.facts
      checks.push({ label: `분자(${num}) ≤ 분모(${den})`, ok: num >= 0 && num <= den })
      // 분모·분자를 업무 실행기와 독립된 SQL로 다시 센다(검색어가 있으면 범위 밖).
      let independent = null
      try {
        if (denFilters && numFilters) independent = await Promise.all([denFilters, numFilters].map(f => independentWorkCount(db, user, workPlanFromFilters({ ...f, dateField: f.dateField ?? 'overlap' }, { today }), today)))
      } catch (error) { if (!(error instanceof QueryPlanError)) throw error }
      if (independent?.every(v => v != null)) checks.push({ label: `분모 ${independent[0]}건·분자 ${independent[1]}건 독립 SQL 일치`, ok: independent[0] === den && independent[1] === num })
      else return { status: checks.every(c => c.ok) ? 'partial' : 'mismatch', checks, note: '분모·분자의 독립 재계산은 이 조건에서 지원하지 않습니다.' }
    } else if (tool === 'briefing' && result.facts) {
      const f = result.facts
      const [row] = await query(db, `SELECT SUM(CASE WHEN w.due_date<@today THEN 1 ELSE 0 END) AS overdue, SUM(CASE WHEN w.due_date=@today THEN 1 ELSE 0 END) AS dueToday,
          SUM(CASE WHEN w.due_date=@tomorrow THEN 1 ELSE 0 END) AS dueTomorrow, SUM(CASE WHEN w.start_date=@today AND w.due_date<>@today THEN 1 ELSE 0 END) AS startToday
        FROM team_work w WHERE w.status<>'DONE' AND ${independentVisible} AND ${independentScope(f)}`, { ...independentParams(user, f), today: f.today, tomorrow: shiftDay(f.today, 1) })
      checks.push({ label: '기한 초과·오늘 마감·내일 마감·오늘 시작 건수 독립 SQL 일치',
        ok: (row?.overdue ?? 0) === f.overdue && (row?.dueToday ?? 0) === f.dueToday && (row?.dueTomorrow ?? 0) === f.dueTomorrow && (row?.startToday ?? 0) === f.startToday })
    } else if (tool === 'report' && result.facts) {
      const f = result.facts
      // 불변 조건: 담당자·팀별 합계 = 전체, 인용 원문은 보고 기간 안. 완료 건수는 독립 SQL로 다시 센다.
      if (f.breakdown.length) checks.push({ label: '구분별 완료·기한 초과 합계 = 전체', ok: f.breakdown.reduce((a, b) => a + b.completed, 0) === f.completed && f.breakdown.reduce((a, b) => a + b.overdue, 0) === f.overdueNow })
      checks.push({ label: `인용 원문 ${f.quoteRefs.length}건 모두 보고 기간(${f.from} ~ ${f.to}) 안`, ok: f.quoteRefs.every(q => q.day >= f.from && q.day <= f.to) })
      const [row] = await query(db, `SELECT COUNT(*) AS n FROM team_work w WHERE w.status='DONE' AND w.completed_date BETWEEN @from AND @to AND ${independentVisible} AND ${independentScope(f)}`, { ...independentParams(user, f), from: f.from, to: f.to })
      checks.push({ label: `기간 내 완료 ${row?.n ?? 0}건 독립 SQL 일치`, ok: (row?.n ?? 0) === f.completed })
    } else if (tool === 'meetings' && result.facts) {
      const f = result.facts
      if (plan) checks.push({ label: '요청한 기간·날짜 기준·회의 종류가 실행 결과와 일치',
        ok: plan.range[0] === f.from && plan.range[1] === f.to && plan.basis === f.basis && plan.kind === f.kind })
      const dayColumn = (plan?.basis ?? f.basis) === 'approved' ? 'CONVERT(date,DATEADD(hour,9,m.approved_at))' : 'm.meeting_date'
      const rows = await query(db, `SELECT CONVERT(char(10),m.meeting_date,23) AS day, m.team_id AS team, m.kind, m.approval_status AS status, m.agenda, m.decisions, m.followups
        FROM team_meetings m WHERE (@from IS NULL OR ${dayColumn}>=@from) AND (@to IS NULL OR ${dayColumn}<=@to)
        AND (@kind IS NULL OR m.kind=@kind) AND (@all=1 OR m.team_id=@myTeam) ${f.scopeTeamId ? 'AND m.team_id=@scopeTeam' : ''}`,
      { from: plan?.range[0] ?? f.from, to: plan?.range[1] ?? f.to, kind: f.kind, all: canViewMeetings(user) ? 1 : 0, myTeam: user.teamId ?? -1, scopeTeam: f.scopeTeamId ?? -1 })
      const norm = text => (text ?? '').trim().replace(/\s+/gu, ' ')
      const approved = rows.filter(r => r.status === 'APPROVED')
      checks.push({ label: `인용 ${f.quotes.length}건 모두 승인된 회의록 원문과 일치`, ok: f.quotes.every(q => approved.some(r => r.day === q.day && r.team === q.team && r.kind === q.kind && norm(r[q.field]).startsWith(q.text))) })
      checks.push({ label: `승인된 회의록 ${f.count}건 독립 집계 일치`, ok: approved.length === f.count })
    } else if (tool === 'risk' && result.facts) {
      const f = result.facts
      const [row] = await query(db, `SELECT SUM(CASE WHEN w.status='WAITING' AND w.due_date BETWEEN @today AND @near THEN 1 ELSE 0 END) AS atRisk, SUM(CASE WHEN w.due_date<@today THEN 1 ELSE 0 END) AS overdue
        FROM team_work w WHERE w.status<>'DONE' AND ${independentVisible} AND ${independentScope(f)}`, { ...independentParams(user, f), today: f.today, near: shiftDay(f.today, 3) })
      checks.push({ label: '미착수 임박·기한 초과 건수 독립 SQL 일치', ok: (row?.atRisk ?? 0) === f.atRisk && (row?.overdue ?? 0) === f.overdue })
    } else return { status: 'unchecked', checks, note: '이 기능은 DB 집계 결과를 그대로 보여주며 별도 독립 검산은 하지 않았습니다.' }
  } catch (error) {
    console.warn('assistant verify failed', error?.message)
    return { status: 'mismatch', checks }
  }
  return { status: checks.every(c => c.ok) ? 'verified' : 'mismatch', checks }
}

function unconfirmedResult() {
  return { kind: 'help', sources: [], unavailable: false,
    answer: '조회 결과를 확인하지 못했습니다. 잠시 후 같은 질문으로 다시 시도해 주세요.' }
}

async function trainedAnswer(db, request, user, input, rawQuestion, clarification, timing, agent = null) {
  const today = seoulToday()
  const traceId = newTraceId()
  const override = validateOverride(input.override)
  const context = validateWorkContext(input.context)
  // 결정론 정규화: 별칭·기간 오타(기존 normalizeWorkText)·'모레'를 실제 날짜로. 의미 해석은 모델이 한다.
  const dayAfter = shiftDay(today, 2)
  let question = normalizeWorkText(normalizeQuestion(expandAliases(rawQuestion))).replace(/모레/gu, `${+dayAfter.slice(5, 7)}월 ${+dayAfter.slice(8, 10)}일`)
  const countOnlyOf = frame => frame.intent === 'count' || frame.intent === 'compare'
  // "그거 어떻게 됐어?"처럼 앞 답변의 원문을 가리키는 질문은 기존 참조 경로가 처리한다(원문 재확인·권한 재검증 포함).
  if (referencePrefix.test(question.trim())) return null
  let nlu
  try { nlu = await timing.measure('nlu', () => analyzeText(question, { signal: request.signal })) }
  catch { return null } // 모델 파일·추론 장애: 기존 경로로 처리(trace에 남지 않음)
  const notes = []
  const roles = llmRoles()
  const llm = []

  // 1) 대기 중인 확인 질문: 답인지 새 질문인지 판정 (I-02: 새 질문에 이전 확인 질문을 섞지 않는다)
  const periodReply = clarification?.field === 'period' && expressionSlots(clarification.question).compare && !/업무|회의|보고서/u.test(question)
    ? periodsIn(question, today) : []
  const confirmedPeriods = periodReply.length === 2 ? periodReply : null
  let turn = confirmedPeriods ? 'answer' : clarificationTurn(question, nlu, clarification, extractConditions(stripCorrection(question), { viewerName: user.name, today }))
  if (turn === 'unsure' && roles.has('clarify')) {
    const judged = await timing.measure('llm_clarify', () => isClarificationAnswer(clarification.question, question, { signal: request.signal }))
    llm.push({ role: 'clarify', result: judged.kind ?? judged.error ?? judged.skipped, ms: Math.round(judged.ms ?? 0) })
    turn = judged.kind === 'answer' ? 'answer' : 'new'
  } else if (turn === 'unsure') turn = 'new'
  let forcedTarget = null, forcedTeam = null
  // 담당자 지시어 확인(“어느 담당자의 업무를 볼까요?”)에 직전 답의 담당자 이름으로 답했으면 그 사람으로 확정한다(검색어로 쓰지 않는다).
  const bareName = name => name.replace(/\s+\([^)]*\)$/u, '')
  const chosenReferent = clarification?.field === 'subject' && (context?.referents ?? []).find(name => [name, bareName(name)].includes(question.trim().replace(/(?:님|씨)?(?:요|이요)?[.?!]?$/u, ''))) || null
  if (chosenReferent) { question = clarification.question; turn = 'resolved'; nlu = await timing.measure('nlu', () => analyzeText(question, { signal: request.signal })) }
  if (turn === 'answer') {
    if (clarification.field === 'team') forcedTeam = extractConditions(stripCorrection(question), { viewerName: user.name, today }).team ?? nlu.spans.find(s => s.label === 'team')?.text ?? null
    if (clarification.field === 'subject') forcedTarget = question.split(/\s+/u).map(contentWord).filter(w => w && !/^(?:업체명?|업체\s*이름|회사|회사명|이름|제목|업무명|고객사|거래처)$/u.test(w)).join(' ').slice(0, 40) || null
    question = clarification.field === 'subject' ? clarification.question : `${clarification.question} ${forcedTeam ?? question}`
    nlu = await timing.measure('nlu', () => analyzeText(question, { signal: request.signal }))
  }

  const frame = frameOf(nlu, override)
  if (confirmedPeriods) { frame.domain = 'work'; frame.intent = 'compare' }
  const h = nlu.heads
  // 개인 기록 판정은 확신이 높을 때만 조건으로 쓴다(낮으면 배정 업무 기준을 유지).
  if (h.personal && !(h.personal.label === 1 && h.personal.p >= 0.8)) frame.personal = 0
  // 2) 후속 발화(조건 변경·정정): 검증된 이전 조건(context)이 있을 때만 업무 조회로 이어 간다.
  // 후속 판정: 모델의 대화 행위 + 결정론 신호(“그중”, 문맥이 있을 때 조건만 담은 짧은 말)
  const pre = extractConditions(stripCorrection(question), { viewerName: user.name, today })
  const compact = question.replace(/\s+/gu, '')
  const scopeFollowup = scopeReference.test(stripCorrection(question)) && !/회의|결재|보고서|인원|명단/u.test(question)
  const scopeChange = override?.scope ?? (pre.self ? 'self'
    : companyScopeChange(question) ? 'company' : 'none')
  const personReference = /(?:^|\s)(?:그|해당|이|저|위|방금)\s*(?:담당자|사람|분|직원|팀원)(?:님)?(?=$|[\s,.?!]|[이가은는을를의도만께에])/u.test(question)
  // 후속 단서 앞의 담화 표지(“그럼 그중…”, “그러면 거기서…”)는 건너뛰고 본다.
  const referenceCue = scopeFollowup || personReference || /^(?:(?:그럼|그러면)\s*)?(?:그\s*중|그중|거기서|이\s*중|그\s*팀|그\s*사람|그\s*업체)/u.test(question.trim())
  const shortCondition = compact.length <= 12 && Boolean(pre.team || pre.person || pre.period || nlu.spans.length || h.status.label !== 'none' || h.overdue.label === 1 || h.scope.label !== 'none')
    && !/회의|결재|보고서|인원|구성원|명단|몇\s*명/u.test(question)
  const modelFollowup = h.dialogue.label !== 'new' && h.dialogue.p >= 0.5
  const resetAssigneeScope = context && wholeAssigneeScope(question) && !pre.period && !agent?.request.includedCompanies.length
  const removals = !context ? [] : resetAssigneeScope ? ['period', 'keyword', 'overdue', 'exclude', 'excludeCompanies'] : removalOps(question)
  const statusCorrection = context && /(?:라는|다는)\s*뜻이/u.test(question) && stateLock(question)
  // 모델이 새 질문으로 확신하는 문장("우리 팀 업무 몇 건이야?")은 짧아도 이전 조건을 잇지 않는다. 지시어("그중")·제외·정정은 그대로 후속이다.
  // 단, 모델이 업무 질문으로도 확신할 때만 적용한다("업체명이 오픈AI야"처럼 문맥 없이는 뜻이 없는 말은 계속 후속으로 본다).
  const modelNew = h.dialogue.label === 'new' && h.dialogue.p >= 0.9 && h.domain.label === 'work' && h.domain.p >= 0.9
  let followup = turn !== 'answer' && (modelFollowup || scopeFollowup || Boolean(removals.length) || (context && (referenceCue || (shortCondition && !modelNew) || statusCorrection || (isWorkCorrection(question) && stateLock(question)))))
  // 문맥이 없는데 조건이 충분한 문장은 새 질문으로 처리한다(불필요한 되묻기 방지).
  if (followup && !scopeFollowup && !context && (pre.team || pre.period || nlu.spans.length || h.scope.label !== 'none' || h.status.label !== 'none') && compact.length > 8) followup = false
  // 이어 갈 조건이 없는 짧은 말에서 사용자가 조회 대상을 직접 골랐으면 새 질문으로 실행한다.
  if (followup && !context && override?.domain) followup = false
  // 사람 지시어는 직전 답에 나온 담당자로만 해석한다.
  let referencedPerson = null
  if (followup && personReference && context) {
    const shown = context.referents ?? []
    if (chosenReferent) referencedPerson = chosenReferent
    else if (shown.length === 1) referencedPerson = shown[0]
    else return { traceId, nlu, frame, decision: 'clarify', result: clarificationReply(rawQuestion, 'subject', shown.length
      ? `직전 답에 담당자가 ${shown.length}명(${shown.map(name => name.replace(/\s+\([^)]*\)$/u, '')).join(', ')}) 있습니다. 어느 담당자의 업무를 볼까요?`
      : '직전 답에서 가리키는 담당자를 확인하지 못했습니다. 담당자 이름을 알려주세요.') }
  }
  if (resetAssigneeScope && !referencedPerson) {
    return { traceId, nlu, frame, decision: 'clarify', result: clarificationReply(rawQuestion, 'subject', '어느 담당자의 전체 업무를 볼까요? 담당자 이름을 알려주세요.') }
  }
  if (followup) {
    if (!context) return { traceId, nlu, frame, decision: 'clarify', result: { ...clarificationReply(rawQuestion, 'intent', '어떤 내용을 찾으시나요? 아래에서 고르시거나 조건을 넣어 다시 질문해 주세요.'),
      choices: [...new Set(['work', h.domain.label, ...h.domain.alternatives.map(c => c.label)])].filter(d => ['work', 'meeting', 'report', 'approval'].includes(d)).slice(0, 3)
        .map(d => ({ text: domainChoiceText[d], override: { domain: d } })) } }
    // 부분집합 후속(“그중”, “거기서”, “이 중”)은 사용자가 직전에 받은 답이 실제 업무 조회 결과일 때만 그 결과에 잇는다.
    // 직전 답이 안내·확인 질문·실패였는데 그 이전 조회에 이어 붙이면 사용자가 보지 않은 집합을 가리키게 된다(평가검증팀 F01~F03 재현).
    if (/^(?:그럼\s*|그러면\s*)?(?:그\s*중|거기서|이\s*중)/u.test(question.trim()) && !(await previousResult(db, user, input.conversation))?.parts) {
      return { traceId, nlu, frame, decision: 'clarify', result: clarificationReply(rawQuestion, 'subject', '직전 답에는 이어서 좁힐 업무 조회 결과가 없어요. 어떤 조건의 업무를 볼까요?') }
    }
    if (h.dialogue.label === 'pagination') return { traceId, nlu, frame, decision: 'execute', result: { kind: 'help', sources: [], unavailable: false, context, answer: '이전 목록은 답변 아래의 ‘더 보기’로 이어서 볼 수 있습니다.' } }
    if (scopeFollowup) frame.scope = scopeChange
    if (scopeFollowup || removals.length || !(h.domain.label !== 'work' && h.domain.p >= 0.85 && modelFollowup && h.dialogue.p < 0.8)) {
      frame.domain = 'work'
      // 후속 발화는 이전 조회 방식(목록)을 잇는다. 건수·우선순위·담당자를 묻는 말이 있을 때만 바꾼다.
      frame.intent = ['count', 'priority', 'assignee'].includes(h.intent.label) && h.intent.p >= 0.5 ? h.intent.label : 'list'
      // 후속 발화에서 날짜 기준 변경은 확신이 높을 때만 적용한다(말하지 않은 조건은 유지).
      if (h.date_field.p < 0.8) frame.date_field = 'none'
    }
  }

  // 3) 도메인 확신 부족: Reasoning Path(후보 선택) → 실패 시 필요한 조건만 확인
  if (removals.length && context) { frame.domain = 'work'; frame.intent = 'list' }
  const explicitApproval = !override?.domain && !followup && approvalQuestion(question) && approvalTodo.test(question) && !/업무|보고서/u.test(question)
  const explicitWorkSearch = !override?.domain && !followup && frame.domain === 'work' && /업무|작업/u.test(question) && relatedTarget(question)
  const purpose = withoutExcludedTargets(question)
  const late = /기한\s*(?:이\s*)?(?:지난|초과)|지연|밀[린려리렸]/u
  const teamOverdueLeaders = late.test(purpose) && /가장|제일/u.test(purpose) && /누구|누가|사람|담당자/u.test(purpose) && /목록|맡은/u.test(purpose) && pre.team
  const delayAnalysis = late.test(purpose) && /왜|원인|이유|심각|해결|얼마나\s*(?:밀|지연)/u.test(purpose)
  if (teamOverdueLeaders || delayAnalysis) frame.domain = 'work'
  if (!override?.domain && !confirmedPeriods && !explicitApproval && !explicitWorkSearch && !teamOverdueLeaders && !delayAnalysis && h.domain.p < thresholds.domain && !followup) {
    let chosen = null
    const candidates = [h.domain, ...h.domain.alternatives].slice(0, 3).map(c => ({ id: c.label, text: domainChoiceText[c.label] }))
    if (roles.has('select')) {
      const picked = await timing.measure('llm_select', () => selectCandidate(question, candidates, { signal: request.signal }))
      llm.push({ role: 'select', result: picked.choice ?? picked.error ?? picked.skipped, ms: Math.round(picked.ms ?? 0) })
      if (picked.choice && picked.choice !== 'none') chosen = picked.choice
    }
    // 확인 질문에는 모델 후보를 선택지로 붙인다. 선택하면 같은 질문을 그 도메인으로 다시 실행한다(사용자 확정).
    if (!chosen) return { traceId, nlu, frame, decision: 'clarify', result: { ...clarificationReply(rawQuestion, 'intent', clarifyIntent),
      choices: candidates.filter(c => c.text && c.id !== 'chat').map(c => ({ text: c.text, override: { domain: c.id } })) } }
    frame.domain = chosen
    frame.intent = [h.intent, ...h.intent.alternatives].map(x => x.label).find(label => legalIntents[chosen].includes(label)) ?? legalIntents[chosen][0]
  }
  // 검증된 질문 저장소: 확신이 낮을 때 비슷한 확정 사례의 해석을 선택지로만 보여준다.
  // 임베딩 유사도만으로 해석을 바꾸지 않는다(부정·제외·상태·기간이 다를 수 있다). 날짜·개체·권한은 재사용하지 않는다.
  const suggestions = []
  const minimumP = Math.min(h.domain.p, h.intent.p, h.status.p)
  if (!override && minimumP < thresholds.confirm && nlu.embedding) {
    const near = nearestVerified(nlu.embedding)
    if (near) {
      const differs = Object.fromEntries(['domain', 'intent', 'status', 'overdue', 'scope', 'date_field']
        .filter(field => h[field]?.p < thresholds.confirm && field in near.frame && near.frame[field] !== frame[field]).map(field => [field, near.frame[field]]))
      const described = Object.keys(differs).length ? overrideText(differs, differs.intent ?? frame.intent) : ''
      if (described) {
        suggestions.push({ text: `비슷한 확정 질문의 해석으로 보기: ${described}`, override: differs })
        frame.verified = near.id
      }
    }
  }

  // 사용자 행동으로 실행 조건이 정해진 요청(확정 후보 기록용). 단순한 추가 조건("그중 ~만")은 처음 질문의 해석 정정이 아니므로 넣지 않는다.
  const signal = override ? 'override' : turn === 'answer' ? 'clarify-answer' : followup && (isWorkCorrection(question) || statusCorrection) ? 'nl-correction' : null
  const confirmed = override ? Object.keys(override).map(field => overrideField[field]).filter(Boolean)
    : turn === 'answer' ? [clarificationField[clarification.field]].filter(Boolean) : []
  const done = (result, decision, extra = {}) => ({ traceId, nlu, frame, decision, result, llm, notes, suggestions, signal, confirmed, ...extra })
  // 에이전트 복구: 검증에서 도구 불일치가 나오면 등록 도구로 다시 실행하거나, 정할 수 없는 한 가지만 묻는다.
  const recover = async (verdict, candidate) => {
    const ctx = agentContext(user, { ...candidate, question, today })
    const repairs = verdict.issues.map(issue => issue.detail)
    if (verdict.ask) return done(agentAsk(verdict.ask, ctx, rawQuestion), 'clarify', { agentInfo: { status: 'CLARIFY', repairs } })
    const tools = verdict.repair?.tools ?? (verdict.repair?.tool ? [verdict.repair.tool] : null)
    if (!tools) return done({ kind: 'help', sources: [], unavailable: false, answer: `현재 기능으로는 이 요청을 정확히 처리할 수 없어 실행하지 않았습니다. ${repairs.join(' ')}` }, 'unsupported', { agentInfo: { status: 'UNSUPPORTED', repairs } })
    const ran = await timing.measure('agent_repair', () => runAgentTools(db, user, tools, ctx, today, question))
    // 의미 재판단으로 바꾼 경우 원래 해석(업무 목록)을 한 번에 볼 수 있는 선택지로 남긴다(사용자가 조건을 다시 입력하지 않는다).
    if (verdict.alternative === 'work' && candidate.plan && ran.result.kind !== 'clarification') {
      const alt = { kind: 'confirm', question: '업무 목록으로 보기', plan: candidate.plan, options: [{ id: 'yes', text: '업무 목록으로 보기' }] }
      const asked = agentAsk(alt, ctx, rawQuestion)
      ran.result.choices = asked.choices
      ran.result.agent = { state: asked.agent.state }
    }
    return done(ran.result, ran.result.kind === 'clarification' ? 'clarify' : 'execute', { agentInfo: { status: 'REPAIR', repairs, tools: ran.tools } })
  }
  // 평가 전용(개발 서버): verifier:off면 검증기 보정 없이 해석기 계획 그대로 실행한다(불필요한 보정 측정).
  const verifierOff = evalFaults(request).includes('verifier:off')
  const check = candidate => agent && !verifierOff ? checkCandidate(agent.request, candidate) : { status: 'EXECUTE', issues: [] }
  // 의미 기반 재판단(LLM 보조, 역할 judge): 결정론 검증은 통과했지만 복구 신호(낮은 NLU 확신 또는 계획이 설명하지 못한 말)가 있을 때만 1회 호출한다.
  // LLM 결과만으로 바꾸지 않는다. NLU 후보·질문 요건·계획의 빈틈 중 하나가 함께 가리킬 때만 자동 재해석하고, 근거가 엇갈리면 한 가지를 묻는다.
  const semantic = async (current, { planGap = false, weakGap = false, grounded = false } = {}) => {
    if (!agent || !roles.has('judge') || agent.budget.used >= agent.budget.max || override || turn === 'answer' || followup) return null
    const lowConfidence = Math.min(h.domain.p, h.intent.p) < thresholds.confirm
    if (!lowConfidence && !planGap && !weakGap) return null
    // 원문 근거로 모두 뒷받침되는 계획은 확신이 낮다는 이유만으로 다시 판단하지 않는다(빈틈 신호가 있을 때만 판단).
    if (grounded && !planGap && !weakGap) return null
    agent.budget.used++
    const judged = await timing.measure('llm_judge', () => judgeTool(question, judgeableTools, { signal: request.signal }))
    llm.push({ role: 'judge', result: judged.tool ?? judged.error ?? judged.skipped, ms: Math.round(judged.ms ?? 0) })
    // 통계·기간 비교는 조건 해석이 필요한 기존 실행기가 맡는다(LLM이 조건을 대신 정하지 않는다).
    if (['stats', 'compare'].includes(judged.tool)) return null
    let decision = decideToolJudgment({ current, llm: judged.tool, nluSupport: nluToolCandidates(h), cueSupport: cueTools(agent.request), planGap: planGap || weakGap })
    // 약한 신호(확인되지 않은 자유 검색어)만으로는 자동으로 바꾸지 않고 묻는다.
    if (decision.action === 'repair' && decision.evidence === 'llm+gap' && !planGap) decision = { action: 'ask', options: [current, decision.tool] }
    if (decision.action === 'keep') return null
    if (decision.action === 'repair') return { status: 'REPAIR', issues: [{ code: 'SEMANTIC', detail: `질문의 목적을 다시 판단해 ${agentTools[decision.tool].title}(으)로 확인했습니다(근거: ${decision.evidence}).` }], repair: { tool: decision.tool }, ask: null, alternative: current }
    const [mine, theirs] = [decision.options[1], decision.options[0]]
    return { status: 'CLARIFY', issues: [{ code: 'SEMANTIC_CONFLICT', detail: '질문의 목적에 대한 해석 후보가 서로 다릅니다.' }], repair: null,
      ask: { kind: 'tool', question: `${agentTools[mine].purpose}${subjectJosa(agentTools[mine].purpose, ['을', '를'])} 확인해 드릴까요, 아니면 ${agentTools[theirs].purpose}${subjectJosa(agentTools[theirs].purpose, ['을', '를'])} 보여 드릴까요?`,
        options: [{ id: 'a', text: agentTools[mine].title, tools: [mine] }, { id: 'b', text: agentTools[theirs].title, tools: [theirs] }] } }
  }
  // 4) 도메인별 실행
  if (explicitApproval) frame.domain = 'approval'
  if (explicitWorkSearch) frame.domain = 'work'
  if (frame.domain === 'chat' && plannerSkill(frame.domain, frame.intent, question) === 'plan') { frame.domain = 'work'; frame.intent = 'priority' }
  if (frame.domain === 'chat') {
    if (frame.intent === 'help') return done({ kind: 'help', sources: [], unavailable: false, answer: supportedHelp }, 'execute')
    const chat = ['greeting', 'thanks'].includes(frame.intent) ? await smallTalkReply(db, user, question, today) : null
    // 범위 밖으로 거절하기 전에 등록 도구로 답할 수 있는 요청인지 의미 기반으로 한 번 더 본다. 근거가 LLM 하나뿐이므로 실행하지 않고 한 번 확인한다.
    if (frame.intent === 'out_of_scope' && agent && roles.has('judge') && agent.budget.used < agent.budget.max) {
      agent.budget.used++
      const judged = await timing.measure('llm_judge', () => judgeTool(question, judgeableTools, { signal: request.signal }))
      llm.push({ role: 'judge', result: judged.tool ?? judged.error ?? judged.skipped, ms: Math.round(judged.ms ?? 0) })
      if (judged.tool && !['unsure', 'work', 'stats', 'compare'].includes(judged.tool)) {
        const tool = agentTools[judged.tool]
        const ask = { kind: 'tool', question: `${tool.purpose}${subjectJosa(tool.purpose, ['을', '를'])} 확인해 드릴까요?`, options: [{ id: 'yes', text: `네, ${tool.title}`, tools: [judged.tool] }] }
        return done(agentAsk(ask, agentContext(user, { question, today }), rawQuestion), 'clarify', { agentInfo: { status: 'CLARIFY', repairs: [] } })
      }
    }
    return done(chat ?? { kind: 'help', sources: [], unavailable: false, answer: chatReplies[frame.intent] ?? chatReplies.out_of_scope }, frame.intent === 'out_of_scope' || frame.intent === 'action' ? 'unsupported' : 'execute')
  }
  // 접근 판단: 해석된 요청 범위와 인증 사용자의 권한을 비교한다. SQL 열람 조건은 그대로 최종 보호 계층이다.
  const access = accessDecision(user, { scope: frame.domain === 'work' ? resolveWorkScope(frame.scope, question, override?.scope) : null, personalOwner: personalWorkOwner(question, user.name, mentionsPersonalRecord(question) ? await knownPeople(db) : []) })
  // 실제 권한 밖 범위만 막고, 함께 말한 다른 조건은 유지한 채 허용 범위로 다시 볼 수 있게 한다(같은 질문 + 범위만 지정).
  if (access.decision === 'deny') return done({ kind: 'assignment', answer: access.answer, sources: [], unavailable: false,
    ...(access.reason === 'company-scope' && { choices: [...(user.teamId ? [{ text: '소속 팀 범위로 보기', override: { scope: 'my_team' } }] : []), { text: '내 업무만 보기', override: { scope: 'self' } }] }) },
  'execute', { outcome: 'permission', agentInfo: { status: 'DENIED', repairs: [] } })  // P1·P2 업무 지원(브리핑·자동 보고서·계획 추천·업무량·지연 위험): 읽기 전용, 수치는 SQL 집계, 추천은 추천으로 표시
  const knownScope = extractConditions(question, { viewerName: user.name, today })
  if (teamOverdueLeaders && knownScope.team && !knownScope.person) {
    const filters = { ...defaultScope, team: knownScope.team, period: knownScope.period, status: 'open', overdue: true, dateField: 'due' }
    return done(await timing.measure('sql', () => assignedWork(db, user, filters, { assignees: 'leaders', question, today })), 'execute')
  }
  const addsOverdue = context?.team && context.period === 'today' && /(?:업무|일|건)(?:도|까지)|같이|함께/u.test(purpose)
  const teamMorning = late.test(purpose) && ((knownScope.team && /오늘/u.test(purpose) && /출근|뭐부터|먼저|우선/u.test(purpose)) || addsOverdue)
  const skill = teamMorning ? 'briefing-morning' : delayAnalysis ? 'risk' : plannerSkill(frame.domain, frame.intent, question)
  if (skill) {
    const periodMismatch = skill === 'risk' && historicalDelayLimit(question, today, { currentRisk: true })
    if (periodMismatch) return done(periodMismatch, 'unsupported')
    if (['plan', 'workload', 'risk'].includes(skill)) { frame.domain = 'work'; frame.intent = skill === 'plan' ? 'priority' : 'aggregate' }
    if (skill === 'report') { frame.domain = 'report'; frame.intent = 'summary' }
    const cond = knownScope
    const correctsPurpose = delayAnalysis && /말고|아니라|^아니/u.test(question)
    const teamName = cond.team ?? (followup || addsOverdue || correctsPurpose ? context?.team : null) ?? nlu.spans.find(s => s.label === 'team')?.text ?? null
    const target = cond.self || (!teamName && frame.scope === 'self') ? { kind: 'self' } : frame.scope === 'company' ? { kind: 'company' }
      : teamName || frame.scope === 'my_team' ? { kind: 'team', teamName: teamName ?? '우리팀' }
      : canViewAll(user) && !user.teamId ? { kind: 'company' } : user.teamId ? { kind: 'team', teamName: '우리팀' } : { kind: 'self' }
    const workloadTarget = target.kind === 'self' ? (user.teamId ? { kind: 'team' } : { kind: 'company' }) : target
    const feature = skill.startsWith('briefing') ? 'briefing' : skill === 'plan' ? 'priority' : skill
    const briefingTarget = frame.scope === 'company' || frame.scope === 'my_team' || teamName ? target : { kind: 'self' }
    const effectiveTarget = skill === 'workload' ? workloadTarget : feature === 'briefing' ? briefingTarget : target
    const scope = effectiveTarget.kind === 'team' ? effectiveTarget.teamName && effectiveTarget.teamName !== '우리팀' ? 'team' : 'my_team' : effectiveTarget.kind
    const period = /일간|일일|오늘|어제|하루/u.test(question) ? 'day' : /월간|월별|이번\s*달|지난\s*달|\d{1,2}\s*월/u.test(question) ? 'month' : 'week'
    const periodKey = periodKeys.includes(cond.period) ? cond.period : null
    const runConditions = feature === 'briefing' ? { kind: skill === 'briefing-evening' ? 'evening' : 'morning', scope, ...(scope === 'team' && { team: effectiveTarget.teamName }) }
      : feature === 'priority' ? { horizon: /이번\s*주|주간|금주/u.test(question) ? 'week' : 'today', basis: 'carryover' }
      : { scope, ...(scope === 'team' && { team: effectiveTarget.teamName }),
        ...(periodKey && (feature === 'report' ? { period: periodKey } : { requestedPeriod: periodKey })),
        ...(feature === 'report' && { unit: period }) }
    const run = () => {
      if (skill.startsWith('briefing')) return briefing(db, user, { kind: runConditions.kind, today, target: briefingTarget })
      if (skill === 'plan') return workPlan(db, user, { horizon: runConditions.horizon, basis: runConditions.basis, today })
      if (skill === 'workload') return workload(db, user, { target: workloadTarget, today })
      if (skill === 'risk') return delayRisk(db, user, { target, today })
      const anchor = cond.period ? workPeriod(cond.period, today) : null
      const range = period === 'day' ? (anchor ? [anchor[0], anchor[0]] : [today, today]) : period === 'month' ? monthRange(anchor?.[0] ?? today) : weekRange(anchor?.[0] ?? today)
      return generatedReport(db, user, { period, range, target, today })
    }
    const verdict = teamMorning || delayAnalysis ? { status: 'EXECUTE' } : check({ tool: feature, params: runConditions })
    if (verdict.status !== 'EXECUTE') return recover(verdict, { params: runConditions })
    const judged = teamMorning || delayAnalysis ? null : await semantic(feature)
    if (judged) return recover(judged, { params: runConditions })
    const result = await timing.measure('sql', run)
    const skillNote = skill === 'report' ? '자동 보고서는 DB 집계와 원문 인용으로 만들었습니다(LLM 생성 문장 없음).' : skill === 'plan' || skill === 'workload' ? '추천은 참고용이며 실제 업무·일정은 바꾸지 않습니다.' : null
    if (skillNote && result.kind !== 'clarification') notes.push(skillNote)
    return done({ ...result, ...(['briefing', 'risk'].includes(feature) && teamName && { context: { ...defaultScope, team: teamName, period: feature === 'briefing' ? 'today' : null } }), run: { feature, title: runFeatures[feature], params: runConditions, executed: result.kind !== 'clarification' } }, result.kind === 'clarification' ? 'clarify' : 'execute', { skill })
  }
  // "그중 결재 안 끝난 회의": 앞 답변에 나온 회의(참조 링크)의 날짜·팀 범위에서 결재 상태로 다시 고른다.
  const meetingRefs = referencesOf(input.references).filter(route => route.startsWith('team-reports?'))
  if (['approval', 'meeting'].includes(frame.domain) && meetingRefs.length && (referenceCue || modelFollowup) && /결재|승인|초안|반려/u.test(question)) {
    return done(await timing.measure('sql', () => meetingApprovalFollowup(db, user, meetingRefs, question)), 'execute')
  }
  if (frame.domain === 'meeting' || frame.domain === 'approval') {
    // 회의·결재 건수와 목록은 두 엔진 모두 같은 Tool(검증된 Plan, 권한·장애 계약)을 쓴다.
    if (process.env.ASSISTANT_MEETING_COUNT_V1 === 'true' && frame.intent === 'count') {
      const counted = await timing.measure('meeting_count', () => answerMeetingCount({ db, user, question, today, execute: executeMeetingCount }))
      if (counted) { timing.intent = counted.tool; return done(counted.result, 'execute', { outcome: counted.outcome }) }
    }
    if (process.env.ASSISTANT_MEETING_LIST_V1 === 'true' && frame.intent === 'list') {
      const listed = await timing.measure('meeting_list', () => answerMeetingList({ db, user, question, today, execute: executeMeetingCount }))
      if (listed) { timing.intent = listed.tool; return done(listed.result, 'execute', { outcome: listed.outcome }) }
    }
    // 건수·목록 도구가 처리하지 않은 요청: 요청한 결재 상태(승인 완료·대기·초안)를 다음 도구가 지원하는지 확인한다
    // (결재 조회는 대기·초안만, 회의 조회는 상태 구분 없음 → 승인된 회의록 요약은 회의 요약 도구).
    const verdict = check({ tool: frame.domain === 'approval' ? 'approvals' : 'meetingSearch' })
    if (verdict.status !== 'EXECUTE') return recover(verdict, {})
    if (frame.domain === 'approval') return done(await timing.measure('sql', () => readApprovals(db, user, question, today)), 'execute')
    const meetingText = question.split(/\s+/u).filter(t => contentWord(t) !== null || /회의|결재|승인|오늘|어제|내일|이번|지난|다음|주|달|월|일|팀/u.test(t)).join(' ')
    const meetings = await timing.measure('sql', () => readMeetings(db, user, meetingText, today))
    if (meetings?.missingKeyword) {
      // 회의 실행기 내부 신호: 검색어가 회의록에 없음. 그대로 내보내지 않고 기존 경로와 같은 안내로 바꾼다.
      return done({ kind: 'meeting', sources: [], unavailable: false, answer: '열람 가능한 회의록에서 요청하신 조건의 회의를 찾지 못했습니다. 날짜나 팀을 넣어 다시 물어봐 주세요. 예: “오늘 기술영업 1팀 회의”' }, 'execute')
    }
    return meetings ? done(meetings, 'execute') : null
  }
  if (frame.domain === 'report') {
    const normalized = await timing.measure('scope', () => normalizeMentionedTeam(db, question))
    const result = await timing.measure('sql', () => readWeeklyReport(db, user, normalized, today))
    if (result.answer.endsWith('보시겠어요?')) return done(clarificationReply(rawQuestion, 'team', result.answer), 'clarify')
    return done(result, 'execute')
  }
  if (frame.domain === 'org') {
    const countTarget = headcountTarget(question)
    if (countTarget) return done(await headcountResult(db, user, rankedHeadcount(question, countTarget), timing), 'execute')
    if (headcountRanking(question)) return done(await headcountResult(db, user, { all: true, rank: headcountRanking(question) }, timing), 'execute')
    const orgParsed = orgQuestion(question)
    // "셀트리온 일 맡은 사람 누구야": 업체가 있는 담당자 질문은 구성원 조회가 아니라 업무 담당자 조회다.
    const org = orgParsed?.type === 'members' && !orgParsed.team && searchTarget(question, nlu, await knownCompanies(db)).company ? null : orgParsed
    const workCandidate = [h.domain, ...h.domain.alternatives].find(c => c.label === 'work')
    // 조직 실행기가 조건을 해석하지 못하고 업무 해석 후보가 있으면, 되묻기 전에 업무 조회로 전환하고 해석을 표시한다.
    if (!org && workCandidate && workCandidate.p >= 0.05 && !/인원|몇\s*명|구성원|팀원|직원|명단|팀장|본부장|대표/u.test(question)) {
      frame.domain = 'work'
      frame.intent = [h.intent, ...h.intent.alternatives].map(x => x.label).find(label => legalIntents.work.includes(label)) ?? 'list'
      notes.push('조직 정보가 아니라 업무 조회로 해석했습니다.')
    } else {
      if (!org) return done(clarificationReply(rawQuestion, 'team', '어느 팀의 구성원이나 인원을 볼까요?'), 'clarify')
      if (org.type === 'members' && !org.team && (canViewAll(user) || !user.teamId)) return done(clarificationReply(rawQuestion, 'team', '어느 팀의 구성원을 볼까요?'), 'clarify')
      return done(await timing.measure('sql', () => readOrg(db, user, org)), 'execute')
    }
  }
  if (frame.domain === 'document' || (frame.domain === 'work' && frame.intent === 'history')) return null // 기존 원문 검색·변경 경위 경로

  // ── 업무 ──
  // 여러 요청("오늘 마감이랑 밀린 업무", "인원이랑 이번 주 업무")은 기존 분해·부분 실행 경로를 쓴다(부분별 슬롯 검증 포함).
  const companies = await knownCompanies(db)
  const coordinated = !expressionSlots(question).each && !expressionSlots(question).compare && searchTarget(question, nlu, companies).companies.length > 1
  // 접속어 판단은 제외 절을 뺀 문장으로 한다("A는 제외하고 B"의 '하고'는 복수 요청이 아니다).
  if (!coordinated && !followup && !override && !(expressionSlots(question).compare && periodsIn(question, today).length === 2)
    && /(?:랑|이랑|하고|그리고|및|각각|둘\s*다|\S(?:와|과)\s|,|[?？]\s*그\s*중)/u.test(withoutExcludedTargets(question))) {
    const multi = await timing.measure('scope', () => decomposeQuestion(db, user, question, today))
    const answered = multi && await timing.measure('sql', () => answerParts(db, user, multi, timing, countOnlyOf(frame)))
    if (answered && !answered.clarification) return done(answered, 'execute', { countOnly: countOnlyOf(frame) })
  }
  // 완료율·비율·기간 비교는 아래 통계 실행기가 계산한다. 그룹 집계(팀별·담당자별)는 기존 집계 실행기.
  const wantsRate = !followup && rateAsk.test(question)
  // 그룹 집계(팀별·부서별·담당자별, "팀 줄 세워봐")는 완료율·비교를 포함해 기존 집계 실행기가 계산한다.
  const grouped = /팀\s*별|부서\s*별|담당자\s*별|팀원\s*별|사람\s*별|인원\s*별/u.test(question) || (expressionSlots(question).sort && /팀|부서|담당자/u.test(question))
  // 자체 조건(팀·담당자·기간) 없이 묶는 기준만 말한 짧은 말은 직전 조건을 다시 묶는 후속 요청이다.
  const regroupOnly = !pre.team && !pre.person && !pre.period && compact.length <= 20
  if (context && (grouped || /상태\s*별/u.test(question)) && (followup || regroupOnly)) return done(await timing.measure('sql', () => regroupWork(db, user, context, question, today)), 'execute')
  if (!followup && !override && grouped && ['aggregate', 'compare', 'list', 'count'].includes(frame.intent)) {
    const aggregated = await timing.measure('sql', () => aggregateWork(db, user, question, context))
    // 집계 조건을 확인하지 못했으면 되묻기 전에 목적을 다시 판단한다(예: "누가 제일 일이 많아?" → 사람별 업무량).
    if (aggregated.clarification) { const judged = await semantic('stats', { planGap: true }); if (judged) return recover(judged, {}) }
    return done(aggregated, 'execute')
  }
  if (frame.intent === 'aggregate' && !wantsRate) {
    if (frame.group_by !== 'none' || aggregateAsk.test(question.replace(asksWhichTeam, ' '))) {
      const aggregated = await timing.measure('sql', () => aggregateWork(db, user, question, context))
    // 집계 조건을 확인하지 못했으면 되묻기 전에 목적을 다시 판단한다(예: "누가 제일 일이 많아?" → 사람별 업무량).
    if (aggregated.clarification) { const judged = await semantic('stats', { planGap: true }); if (judged) return recover(judged, {}) }
    return done(aggregated, 'execute')
    }
    frame.intent = [h.intent, ...h.intent.alternatives].map(x => x.label).find(label => ['list', 'count'].includes(label)) ?? 'list'
  }
  const normalized = await timing.measure('scope', () => normalizeMentionedTeam(db, followup ? stripCorrection(question).replace(scopeReference, '').trim() : question))
  const conditions = extractConditions(normalized, { viewerName: user.name, today })
  // 결정론 추출이 놓친 팀·담당자는 CRF span으로 보조한다(실제 존재·권한은 prepareWork가 DB로 확인).
  if (forcedTeam) conditions.team = forcedTeam
  if (!conditions.team && !scopeFollowup) conditions.team = nlu.spans.find(s => s.label === 'team')?.text ?? null
  if (referencedPerson) conditions.person = referencedPerson
  if (!conditions.person && !conditions.self) conditions.person = (await knownPeople(db)).filter(name => normalized.includes(name)).sort((a, b) => b.length - a.length)[0]
    ?? nlu.spans.find(s => s.label === 'person')?.text ?? null
  if (followup) conditions.team = renumberTeam(conditions.team ?? normalized.match(/(?:^|\s)(\d{1,2}\s*팀)(?=\s|[?!.]|$|[은는이가을를만])/u)?.[1] ?? null, context?.team)
  // "우리 회사", "회사 전체", "전사"는 회사 범위(모델이 '우리'를 우리 팀으로 읽어도 결정론 표현이 우선).
  if (!conditions.team && !scopeFollowup) frame.scope = resolveWorkScope(frame.scope, normalized, override?.scope)
  if (followup && scopeFollowup) {
    frame.scope = scopeChange
    if (!override?.date_field && conditions.period && dueWords.test(normalized)) frame.date_field = 'due'
  }
  // 제외 대상(해석 쪽 판독): 접속어로 이은 여러 이름을 잡고, 등록 업체는 업체 제외·그 밖의 일반 낱말은 검색어 제외로 나눈다.
  // 상태·기간·범위 낱말(“대기 아닌”, “지연된 거 빼고”, “회사 공개 업무는 제외”)은 기존 상태·범위 해석이 맡으므로 검색어 제외로 쓰지 않는다.
  const excludedTargets = exclusionTargets(normalized, companies)
  const squashName = companyNameKey
  const plainExcludes = excludedTargets.others.filter(word => !/대기|진행|완료|끝|시작|착수|마감|기한|지연|밀린|연체|오늘|내일|어제|이번|지난|다음|회사|전사|공개|개인|팀|부서|상태/u.test(word))
  if (excludedTargets.companies.length) {
    conditions.excludeCompanies = excludedTargets.companies
    if (conditions.exclude && excludedTargets.companies.some(name => squashName(conditions.exclude).includes(squashName(name)))) conditions.exclude = null
  }
  if (plainExcludes.length) conditions.excludeWords = [...new Set([...(conditions.exclude ? [conditions.exclude] : []), ...plainExcludes])]
  const target = searchTarget(normalized, nlu, companies, [...excludedTargets.companies, ...(conditions.exclude ? [conditions.exclude] : [])])
  const wantsTarget = h.has_target.label === 1 && h.has_target.p >= 0.6
  // 등록 업체는 업체 필드 조건이다(업무 정의). 주제어만 검색어로 쓴다("SK텔레콤 현장 지원" → 업체 SK텔레콤 + 검색어 현장 지원).
  const companyTarget = target.source === 'dictionary' ? (target.companies.length ? target.companies : target.company ? [target.company] : []) : []
  if (companyTarget.length && !(override && 'keyword' in override) && !forcedTarget) frame.companies = companyTarget
  const combined = [frame.companies?.length ? null : target.company, target.keyword].filter(Boolean).join(' ') || null
  const targetText = override && 'keyword' in override ? override.keyword : forcedTarget ?? combined
  frame.target = override && 'keyword' in override ? override.keyword : forcedTarget ?? (wantsTarget || target.source === 'dictionary' || target.keyword ? targetText : null)
  // 업체로 보이는 이름이 등록 업체가 아니면 조용히 버리지 않는다: 검색어에 이미 있으면 검색어 조건으로 표시되고, 없으면 제목·메모 검색을 제안하며 되묻는다.
  const unknownCompanies = override && 'keyword' in override ? [] : unregisteredCompanies(normalized, companies).filter(name => !squashName(frame.target).includes(squashName(name)))
  if (unknownCompanies.length) {
    const [name] = unknownCompanies
    return done({ ...clarificationReply(rawQuestion, 'subject', `‘${name}’은(는) 등록된 업체가 아닙니다. 업무 제목·내용에서 ‘${name}’을(를) 찾을까요?`),
      choices: [{ text: `제목·내용에서 ‘${name}’ 찾기`, override: { keyword: name } }] }, 'clarify')
  }
  const leftover = unexplainedWords(normalized, nlu, conditions, target)
  if (!followup && !forcedTarget && !(override && 'keyword' in override)) {
    const candidate = workTitleModifier(normalized, [...leftover, ...(target.keyword?.split(/\s+/u) ?? [])], conditions.words.map(contentWord).filter(Boolean))
    if (candidate && candidate !== target.keyword && (!target.keyword || candidate.includes(target.keyword))) {
      const [match] = await query(db, `SELECT TOP (1) 1 AS matched FROM ${assistantSourceRows} v
        WHERE ${visibleTo} AND v.workId IS NOT NULL AND CHARINDEX(@candidate,v.title)>0`, { ...viewerScope(user), candidate })
      if (match) {
        target.keyword = candidate
        // 업체가 업체 필드 조건이면 검색어에는 주제어만 둔다.
        frame.target = [frame.companies?.length ? null : target.company, candidate].filter(Boolean).join(' ')
      } else if (!frame.target && !frame.companies?.length) {
        // 검색 대상을 확인하지 못했다면, 되묻기 전에 질문 목적을 의미 기반으로 다시 판단한다(예: 사람별 업무 쏠림을 묻는 말).
        const judged = await semantic('work', { planGap: true })
        if (judged) return recover(judged, {})
        return done(clarificationReply(rawQuestion, 'subject', '열람 가능한 제목에서 검색 대상을 확인하지 못했습니다. 업무 제목이나 검색 주제를 확인해 주세요.'), 'clarify')
      }
    }
  }
  const freeText = Boolean(forcedTarget) || target.source !== 'dictionary' && Boolean(frame.target)
  // 대상 신호가 이미 해석된 팀·담당자 개체로 설명되면 검색 대상을 되묻지 않는다.
  // 제외 조건(일반 낱말·등록 업체)이 있으면 그것이 대상 신호를 설명한다(업체 제외를 업체 필드로 옮긴 뒤에도 같은 판단).
  // 업체 필드 조건(frame.companies)도 검색 대상이다(업체 필드 분리 뒤 h33 유형 회귀 수정, 2026-12-02).
  if (wantsTarget && !frame.target && !frame.companies?.length && !followup && !conditions.exclude && !conditions.excludeCompanies?.length && !conditions.team && !conditions.person) {
    const judged = await semantic('work', { planGap: true })
    if (judged) return recover(judged, {})
    return done(clarificationReply(rawQuestion, 'subject', '어떤 업체나 업무를 찾으시는지 업체명이나 업무 제목을 알려주세요.'), 'clarify')
  }
  // 제외 동사는 앞쪽 대상(업체·일반 낱말)에만 걸린다. 상태 낱말 없이 모델이 낸 ‘○○ 빼고’ 꼴 상태는 쓰지 않는다(n16 유형).
  if (!override?.status) frame.status = exclusionStatusGuard(frame.status, normalized, excludedTargets)
  // 명시 상태와 제외 표현은 모델의 상태 추정보다 우선한다.
  const priorStatus = forcedTeam && statusSlot(clarification.question)
  const preservedStatus = !override?.status && ['all', 'open', 'done', 'waiting', 'progress'].includes(priorStatus)
  if (preservedStatus) frame.status = priorStatus
  const locked = override?.status || wantsRate ? null : preservedStatus ? priorStatus : stateLock(normalized)
  if (locked) {
    const members = workStatusMembers(locked === 'done+progress' || locked === 'done+waiting' ? { include: locked.split('+') } : locked)
    const modelKey = effectiveStatus(frame.status, frame.intent, 0)
    // 양립 가능성 검사: 모델 집합이 규칙 집합 안에 있으면(제외 + "진행 중인 것만") 모순이 아니다.
    const within = locked && modelKey !== 'all' && workStatusMembers(modelKey === 'done+progress' || modelKey === 'done+waiting' ? { include: modelKey.split('+') } : modelKey).every(s => members.includes(s))
    if (!within || locked === 'open' || locked === 'all') frame.status = locked
  }
  // 결과를 바꾸는 상태 의미가 불확실하면 실행 전에 확인한다(정책 기본값이 있는 '상태 미지정'은 제외).
  // 상태 확신이 낮으면(규칙으로 확정된 상태 표현도 없으면) 실행하지 않고 후보 상태를 선택지로 묻는다.
  // 후보: 모델의 상위 상태 중 확률 0.1 이상이고 실제 조회 결과가 달라지는 것(같은 의미는 하나로 합친다).
  // 상태를 묻는 확인은 원문에 상태를 가리키는 말이 있는데 검증기가 읽지 못했을 때만 한다. 상태 말이 없으면 정책 기본값(전체 상태)을 쓴다(A-01).
  const statusWordUnread = (agent?.request.requirements?.unread ?? []).some(cue => cue.kind === 'status')
  if (!override?.status && !followup && !wantsRate && !locked && h.status.p < thresholds.status && statusWordUnread) {
    const seen = new Set()
    const options = [h.status, ...h.status.alternatives].filter(c => c.p >= 0.1).filter(c => {
      const key = effectiveStatus(c.label, frame.intent, frame.overdue)
      return !seen.has(key) && seen.add(key)
    }).slice(0, 3)
    if (options.length > 1) {
      let resolved = false
      if (roles.has('select')) {
        const candidates = options.map(c => ({ id: c.label, text: describeStatus(effectiveStatus(c.label, frame.intent, 0)) + ' 업무' }))
        const picked = await timing.measure('llm_select', () => selectCandidate(question, candidates, { signal: request.signal }))
        llm.push({ role: 'select-status', result: picked.choice ?? picked.error ?? picked.skipped, ms: Math.round(picked.ms ?? 0) })
        if (picked.choice && picked.choice !== 'none') { frame.status = picked.choice; resolved = true }
      }
      const texts = options.map(c => describeStatus(effectiveStatus(c.label, frame.intent, frame.overdue)) + ' 업무')
      if (!resolved) {
        const pending = clarificationReply(rawQuestion, 'status', '조회할 업무 상태를 선택해 주세요.')
        try {
          const filters = workFiltersFromFrame(frame, conditions, user.name)
          const plan = workPlanFromFilters({ ...filters, status: null }, { question: normalized, today })
          const choices = options.map((c, i) => {
            const status = effectiveStatus(c.label, frame.intent, 0)
            return { text: texts[i], edit: [{ field: 'status', op: 'set', value: status }] }
          })
          return done({ ...pending, choices }, 'clarify', { plan, sources: conditionSources(plan), preconfirm: true })
        } catch (error) {
          if (!(error instanceof QueryPlanError)) throw error
          return done(pending, 'clarify')
        }
      }
    }
  }
  // 모델이 마감 시점 표현(끝나는·끝날)을 완료로 읽어도 명시 상태가 없으면 마감일 조건으로 본다.
  if (override?.status == null && deadlineVerb.test(normalized) && !statusSlot(normalized)) {
    if (frame.status === 'done') frame.status = 'none'
    if (frame.date_field === 'none' && override?.date_field == null) frame.date_field = 'due'
  }
  if (override?.overdue == null) {
    if (/(?:기한|마감(?:일)?)\s*(?:이|을|가)?\s*(?:지난|넘긴)\s*(?:것|업무|건)(?:도|까지)\s*포함/u.test(normalized)) frame.overdue = 0
    else if (impliedOverdue.test(normalized)) frame.overdue = 1
  }
  let filters = followup ? mergeFollowup(context, frame, conditions, user.name, removals) : workFiltersFromFrame(frame, conditions, user.name)
  if (followup && agent?.request.includedCompanies.length && /(?:건|업무|일)?만(?=\s|$)/u.test(withoutExcludedTargets(normalized))) {
    filters = { ...filters, keyword: null, companies: agent.request.includedCompanies }
  }
  if (filters.team === '우리팀' && !user.teamId) return done(clarificationReply(rawQuestion, 'team', '소속 팀이 없는 계정입니다. 어느 팀을 확인할까요?'), 'clarify')
  const comparePeriods = confirmedPeriods ?? (expressionSlots(normalized).compare ? periodsIn(normalized, today) : [])
  if (wantsRate || frame.intent === 'compare' || comparePeriods.length === 2) {
    if (comparePeriods.length === 2 && target.source !== 'dictionary' && !override?.keyword) filters = { ...filters, keyword: null }
    const stats = await timing.measure('sql', () => workStats(db, user, normalized, filters, frame, today, confirmedPeriods))
    if (stats) return done(stats, stats.clarification ? 'clarify' : 'execute')
    if (frame.intent === 'compare') {
      const multi = await timing.measure('scope', () => decomposeQuestion(db, user, question, today))
      const answered = multi && await timing.measure('sql', () => answerParts(db, user, multi, timing, true))
      if (answered) return done(answered, 'execute')
      // 비교로 읽었지만 두 기간을 찾지 못했다. 비교가 아니라 조회를 원했을 수 있으므로 조회 방식도 선택지로 준다.
      return done(clarificationReply(rawQuestion, 'period', '어느 기간을 기준으로 어느 기간과 비교할까요? 예를 들어 “지난달 대비 이번 달”이라고 말씀해 주세요.'), 'clarify')
    }
  }
  // 두 엔진 모두 검증된 업무 Query Plan으로 실행한다(진단 헤더로 같은 실행 경로를 표시).
  timing.intent = [timing.intent, 'work_plan'].filter(Boolean).join(',')
  // 같은 대상이 검색어(포함)와 제외에 함께 들어가면 질문에 명시된 제외를 따른다(포함 검색어를 뺀다).
  const sameKey = value => String(value ?? '').normalize('NFKC').replace(/\s/gu, '').toLowerCase()
  if (filters.keyword && filters.exclude && sameKey(filters.keyword) === sameKey(filters.exclude)) filters = { ...filters, keyword: null }
  // 이 Plan이 실행 기준이며 화면의 조건 칩과 직접 수정(applyPlanEdits)도 이 Plan을 쓴다.
  let plan
  try {
    plan = workPlanFromFilters(filters, { question: normalized, today })
    plan = validateQueryPlan({ ...plan, intent: frame.intent === 'priority' ? 'priority' : countOnlyOf(frame) ? 'count' : 'list', sort: frame.intent === 'priority' ? { field: 'due', direction: 'asc' } : null })
    filters = { ...filtersFromWorkPlan(plan, { dateField: filters.dateField }), ...(filters.status === 'overdue' && { status: 'overdue' }) }
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return done(clarificationReply(rawQuestion, 'subject', '조회 조건을 확인하지 못했습니다. 팀·기간·업체 중 확인할 조건을 다시 알려주세요.'), 'clarify')
  }
  // 실행 전 교차 검증: 질문의 요건(제외 대상·집계 축·결재 상태)과 계획이 맞는지 본다. 고칠 수 있으면 고친 계획을 다시 검증해 실행한다.
  let agentInfo = null
  // 평가 전용(개발 서버): 해석 결과를 일부러 넓히거나 빠뜨려 검증기 단독 성능을 잰다(assistant-eval-faults.mjs).
  const faults = evalFaults(request)
  if (faults.length) {
    plan = validateQueryPlan({ ...plan, filters: applyEvalFaults(plan.filters, faults, today) })
    filters = { ...filtersFromWorkPlan(plan, { dateField: filters.dateField }) }
  }
  const verdict = check({ tool: 'work', plan, viewerName: user.name })
  if (verdict.repair?.plan) {
    try {
      plan = validateQueryPlan(verdict.repair.plan)
      filters = { ...filtersFromWorkPlan(plan, { dateField: filters.dateField }) }
      agentInfo = { status: 'REPAIR', repairs: verdict.issues.map(issue => issue.detail), codes: verdict.issues.map(issue => issue.code), conditions: true }
    } catch (error) {
      if (!(error instanceof QueryPlanError)) throw error
      return done(clarificationReply(rawQuestion, 'subject', '제외할 조건을 함께 적용할 수 없습니다. 포함·제외할 업체를 다시 알려 주세요.'), 'clarify', { agentInfo: { status: 'CLARIFY', repairs: verdict.issues.map(issue => issue.detail) } })
    }
  } else if (verdict.status !== 'EXECUTE') return recover(verdict, { plan })
  // 계획이 설명하지 못한 말: 질문에 남은 내용어 중 실제 실행 조건에 쓰이지 않은 것(요청 충족 여부의 신호)
  const appliedKey = [plan.filters.team, plan.filters.person, plan.filters.company, plan.filters.keyword, ...(plan.filters.companies ?? []), ...(plan.filters.excludeCompanies ?? []), ...(plan.filters.excludeKeywords ?? [])].filter(Boolean).join('').replace(/\s/gu, '')
  const planGapWords = agentInfo ? [] : leftover.map(word => stripJosa(word)).filter(word => word.length >= 2 && !appliedKey.includes(word))
  if (!agentInfo) {
    // 빈틈 신호: 계획이 설명하지 못한 말, 또는 목록으로는 답할 수 없는 질문 초점(언제·누가·가장 …)
    const focusGap = Boolean(agent?.request.askFocus) && ['list', 'count'].includes(frame.intent)
    // 사전·등록 업체에서 확인되지 않은 자유 검색어도 해석이 불확실한 신호다("늦어질 것 같은 일"의 '늦어질').
    const looseKeyword = freeText && Boolean(plan.filters.keyword) && !plan.filters.companies?.length && !plan.filters.company
    const earlySpec = agent?.request.requirements
    const earlyCoverage = earlySpec ? requirementCoverage(earlySpec, plan.filters) : null
    const grounded = Boolean(earlyCoverage) && !earlyCoverage.unchecked.length && !earlySpec.unread.length
    const judged = await semantic('work', { planGap: planGapWords.length > 0 || focusGap, weakGap: looseKeyword, grounded })
    if (judged) return recover(judged, { plan })
    if (focusGap && llm.some(item => item.role === 'judge' && /timeout|abort/iu.test(item.result ?? ''))) {
      return done(clarificationReply(rawQuestion, 'subject', '어떤 업무의 무엇을 확인할까요? 예를 들어 마감일이나 담당자를 말씀해 주세요.'), 'clarify')
    }
  }
  // 포함·제외 방향 재확인(LLM 보조, 역할 exclude): 결정론 제외 절이 없는데 포함 조건과 설명되지 않은 말이 함께 있을 때만 호출한다.
  // LLM이 '빼 달라'고 읽은 등록 업체가 지금 계획에서 포함 조건이면 방향이 엇갈린 것이므로 확정 답 대신 한 가지를 묻는다.
  const included = [plan.filters.company, ...(plan.filters.companies ?? []), plan.filters.keyword].filter(Boolean)
  if (agent && !agentInfo && !followup && roles.has('exclude') && agent.budget.used < agent.budget.max && planGapWords.length && included.length && !exclusionClauses(question).length) {
    agent.budget.used++
    const extracted = await timing.measure('llm_exclude', () => extractExclusions(question, { signal: request.signal }))
    llm.push({ role: 'exclude', result: extracted.error ?? extracted.skipped ?? `n${extracted.exclude.length}`, ms: Math.round(extracted.ms ?? 0) })
    const flipped = mentionedCompanies(extracted.exclude.join(' '), companies).filter(name => included.some(value => value.replace(/\s/gu, '').toLowerCase().includes(name.replace(/\s/gu, '').toLowerCase())))
    if (flipped.length) {
      const swap = checkCandidate({ ...agent.request, excludedCompanies: flipped, excluded: [] }, { tool: 'work', plan })
      try {
        const excludedPlan = validateQueryPlan(swap.repair?.plan ?? plan)
        const names = flipped.join('·')
        const ask = { kind: 'plans', question: `${names} 업무를 빼고 볼까요, 아니면 ${names} 업무만 볼까요?`,
          options: [{ id: 'out', text: `${names} 빼고 보기` }, { id: 'only', text: `${names}만 보기` }] }
        const asked = agentAsk(ask, agentContext(user, { plan, question, today }), rawQuestion)
        asked.agent.state.plans = { out: excludedPlan, only: plan }
        return done(asked, 'clarify', { agentInfo: { status: 'CLARIFY', repairs: ['포함·제외 방향이 확실하지 않습니다.'] } })
      } catch (error) { if (!(error instanceof QueryPlanError)) throw error }
    }
  }
  // 조건 출처: 사용자 확정(user) · AI 해석(ai) · 시스템 기본값(default) · 이전 대화 상속(inherited). 화면 칩에 표시한다.
  const sources = conditionSources(plan, { context: followup ? context : null, confirmed, defaultStatus: frame.status === 'none' && !frame.overdue && !locked && !override?.status })
  // 실행 전 확인(Plan 구조 기준): 제외 조건과 AI가 정한 상태가 함께 있거나, AI가 해석한 주요 조건이 3개 이상이면 먼저 확인한다.
  // 상태를 질문의 명시 표현(규칙 잠금)이나 사용자가 정한 경우, 후속 질문·확인 응답은 확인하지 않는다.
  // 기한 초과는 미완료를 뜻하므로 '기한 초과 + 미완료'는 조건 하나로 센다.
  const impliedOpen = plan.filters.overdue && plan.filters.status === 'open'
  // 의미가 뒤집히거나 빠질 수 있는 조건만 센다. 담당자·업체(DB 확인)와 기간(결정론 계산)은 넣지 않는다.
  const aiConditions = ['status', 'overdue', 'exclude', 'keyword', 'personal'].filter(field => sources[field] === 'ai' && !(field === 'status' && impliedOpen))
  // 에이전트가 DB의 등록 업체로 제외 대상을 확인해 고친 계획은 이미 검증됐으므로 다시 묻지 않는다.
  const explicitScopeAndDate = conditions.team && conditions.period && !plan.filters.keyword
  // 원문 근거로 모두 뒷받침되는 계획은 모델 확신이 낮아도 다시 묻지 않는다(명확성은 결과를 바꾸는 해석 차이로 판정, AI_DOCS/10 §4).
  // 근거: 검증기가 상태·기한·기간을 원문에서 읽어 대조했고, 읽지 못한 시간·상태 단서와 설명되지 않은 말이 없으며, 검색어·제외어·개인 구분을 AI가 추정하지 않았다.
  const spec = agent?.request.requirements
  const coverage = spec ? requirementCoverage(spec, plan.filters) : null
  const textGrounded = Boolean(coverage) && !coverage.unchecked.length && !spec.unread.length && !planGapWords.length
    && !aiConditions.some(field => ['keyword', 'exclude', 'personal'].includes(field))
  const low = !locked && !explicitScopeAndDate && !textGrounded && Math.min(h.domain.p, h.intent.p, h.scope.p, frame.status === 'none' ? 1 : h.status.p) < thresholds.confirm
  const needsConfirm = !agentInfo && !override && turn !== 'answer' && !followup && (low || ((plan.filters.excludeKeywords?.length ?? 0) > 0 && sources.status === 'ai' && !locked) || aiConditions.length >= 3)
  if (needsConfirm) {
    const scopeName = await teamLabel(db, user, plan.filters.team)
    const ask = { kind: 'confirm', question: planQuestion(plan, scopeName), plan,
      options: [{ id: 'yes', text: '네, 이대로 조회' }, { id: 'edit', text: '아니요, 조건을 수정할게요' }] }
    const asked = agentAsk(ask, agentContext(user, { plan, question, today }), rawQuestion)
    return done({ ...asked, kind: 'assignment', answer: `${ask.question} 다르면 바꿀 조건을 말씀해 주세요.` }, 'confirm', { filters, plan, sources, preconfirm: true, agentInfo: { status: 'CLARIFY', repairs: [] } })
  }
  if (/예정|계획|잡혀/u.test(normalized) && frame.status === 'none' && !frame.overdue) notes.push(pendingNotes['scheduled-status'])
  const unexplained = await missedConditionWords(db, user, leftover, h.has_target, filters)
  const appliedText = [filters.keyword, filters.exclude, filters.team, filters.name, ...(filters.companies ?? []), ...(filters.excludeCompanies ?? [])].filter(Boolean).join(' ').replace(/\s+/gu, '')
  const dropped = unexplained.filter(word => !appliedText.includes(stripJosa(word).replace(/\s+/gu, '')))
  if (dropped.length) {
    return done(clarificationReply(rawQuestion, 'subject', `‘${dropped[0]}’은(는) 어떤 업무나 업체를 뜻하나요?`), 'clarify', { unexplained: dropped })
  }
  const result = await timing.measure('sql', () => assignedWork(db, user, filters, { urgent: frame.intent === 'priority', assignees: frame.intent === 'assignee' || asksAssignee(question), question: normalized, today, countOnly: countOnlyOf(frame), companyOnly: Boolean(target.source === 'dictionary' && !target.keyword && !freeText), freeText }))
  return done(result, result.clarification ? 'clarify' : 'execute', { filters, countOnly: countOnlyOf(frame), plan, sources, agentInfo })
}

// 실행 Plan의 조건별 출처. 후속 질문에서 이전 조건과 같은 값은 상속, 사용자가 직접 정한 조건(칩 수정·선택지·확인 응답)은 user.
function conditionSources(plan, { context = null, confirmed = [], defaultStatus = false } = {}) {
  const f = plan.filters
  let previous = null
  try { previous = context ? workPlanFromFilters(context, { today: seoulToday() }).filters : null } catch { previous = null }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const out = {}
  const set = (field, has, prev, now) => { if (has) out[field] = confirmed.includes(field) ? 'user' : previous && same(prev, now) ? 'inherited' : 'ai' }
  set('scope', true, previous && [previous.team], [f.team])
  set('person', f.person, previous?.person, f.person)
  set('company', f.companies?.length, previous?.companies, f.companies)
  set('exclude', f.excludeKeywords?.length, previous?.excludeKeywords, f.excludeKeywords)
  set('keyword', f.keyword, previous?.keyword, f.keyword)
  set('status', true, previous?.status, f.status)
  if (out.status === 'ai' && defaultStatus) out.status = 'default'
  set('overdue', f.overdue, previous?.overdue, f.overdue)
  set('period', f.period, previous?.period && [previous.period.start, previous.period.end, previous.period.field], f.period && [f.period.start, f.period.end, f.period.field])
  set('personal', f.personal, previous?.personal, f.personal)
  out.intent = confirmed.includes('intent') ? 'user' : 'ai'
  return out
}

// 조건으로 쓰지 못한 말이 실제로 놓친 검색 조건일 수 있는지 본다.
// 모델이 검색 대상이 없다고 확신하면(has_target=0) 남은 말은 조건이 아니다. 그 밖에는 열람 가능한 업무의 제목·업체에 실제로 있는 말만 후보로 남긴다.
async function missedConditionWords(db, user, words, hasTarget, filters) {
  const applied = [filters?.keyword, filters?.exclude, filters?.team, filters?.name, ...(filters?.companies ?? []), ...(filters?.excludeCompanies ?? [])].filter(Boolean).join(' ').replace(/\s+/gu, '')
  const left = words.filter(word => !applied.includes(stripJosa(word).replace(/\s+/gu, '')))
  if (!left.length || (hasTarget.label === 0 && hasTarget.p >= 0.9)) return []
  const found = []
  for (const word of left.slice(0, 4)) {
    const [hit] = await query(db, `SELECT TOP (1) 1 AS hit FROM ${assistantSourceRows} v WHERE ${visibleTo} AND v.workId IS NOT NULL
      AND (CHARINDEX(@word,v.title)>0 OR CHARINDEX(@word,ISNULL(v.company,N''))>0)`, { ...viewerScope(user), word })
    if (hit) found.push(word)
  }
  return found
}

// 열람 범위의 업무에 등록된 업체 이름(권한 밖 업체 이름은 후보로도 보여주지 않는다).
async function visibleCompanies(db, user) {
  const rows = await query(db, `SELECT DISTINCT v.company FROM ${assistantSourceRows} v WHERE ${visibleTo} AND v.workId IS NOT NULL AND v.company IS NOT NULL`, viewerScope(user))
  return rows.map(row => row.company).filter(name => typeof name === 'string' && name.trim())
}

export async function assistantOptions(db, user) {
  const scope = viewerScope(user)
  const [teams, people, companies] = await Promise.all([
    query(db, 'SELECT name FROM teams WHERE @allTeams=1 OR id=@team ORDER BY name', scope),
    query(db, `SELECT DISTINCT name FROM team_users WHERE id=@owner OR
      (is_active=1 AND (@allTeams=1 OR team_id=@team OR managed_team_id=@team))
      OR id IN (SELECT v.assigneeId FROM ${assistantSourceRows} v WHERE v.workId IS NOT NULL AND ${visibleTo}) ORDER BY name`, scope),
    visibleCompanies(db, user),
  ])
  return Response.json({ teams: teams.map(row => row.name), people: people.map(row => row.name), companies: companies.sort((a, b) => a.localeCompare(b, 'ko')) })
}

// 조건 칩 직접 수정 → 검증된 Query Plan → 기존 업무 실행기. 질문 문장은 다시 해석하지 않는다(답변 머리말·담당자 '나' 확인에만 쓴다).
async function editedPlanAnswer(db, user, input, question, cursor) {
  const began = performance.now()
  const timing = diagnostics()
  const today = seoulToday()
  const traceId = newTraceId()
  const reply = (payload, outcome = 'answered') => {
    const response = timing.finish(payload.workList ? workPage(payload, cursor, payload.plan?.intent === 'count') : cursor ? staleWorkPage() : Response.json(payload), 'structured', outcome)
    response.headers.set('X-Assistant-Engine', 'plan-edit')
    return response
  }
  let edits, before
  try {
    edits = validatePlanEdits(input.edit)
    before = validateQueryPlan(input.plan)
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return reply({ kind: 'help', sources: [], unavailable: false, answer: '바꾼 조건을 확인하지 못했습니다. 질문을 다시 해 주세요.' }, 'clarify')
  }
  const current = { plan: before, conditions: before.domain === 'work' ? planView(before) : undefined }
  // 업체 추가는 열람 범위의 등록 업체로 확인한다. 하나로 정해지지 않으면 후보를 선택지로 되묻는다.
  for (const edit of edits.filter(e => ['company', 'excludeCompany'].includes(e.field) && e.op !== 'remove')) {
    const key = value => value.normalize('NFKC').replace(/\s/gu, '').toLowerCase()
    const names = await visibleCompanies(db, user)
    const exact = names.filter(name => key(name) === key(edit.value))
    const found = exact.length ? exact : names.filter(name => key(name).includes(key(edit.value)))
    if (found.length !== 1) {
      return reply({ kind: 'clarification', sources: [], unavailable: false, ...current,
        answer: found.length ? `‘${edit.value}’와 일치하는 업체가 여러 곳입니다. 어느 업체인가요?` : `열람 가능한 업무에서 ‘${edit.value}’ 업체를 찾지 못했습니다. 업체 이름을 확인해 주세요.`,
        choices: found.slice(0, 6).map(name => ({ text: name, edit: [{ ...edit, value: name }] })) }, 'clarify')
    }
    edit.value = found[0]
  }
  let plan
  try {
    plan = applyPlanEdits(before, edits, today)
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return reply({ kind: 'help', sources: [], unavailable: false, ...current, answer: '이 조건은 함께 적용할 수 없습니다. 다른 값을 선택해 주세요.' }, 'clarify')
  }
  const access = accessDecision(user, { scope: plan.scope === 'company' ? 'company' : null })
  if (access.decision === 'deny') return reply({ kind: 'assignment', answer: access.answer, sources: [], unavailable: false, ...current }, 'permission')
  const filters = filtersFromWorkPlan(plan)
  const result = await timing.measure('sql', () => assignedWork(db, user, filters, { urgent: plan.intent === 'priority', question, today,
    countOnly: plan.intent === 'count', companyOnly: false, freeText: Boolean(filters.keyword) }))
  const changedFields = [...new Set(edits.map(e => e.field === 'dateField' ? 'period' : e.field))]
  const parent = traceChain(input.origin, user)
  const sources = { ...(parent?.sources ?? {}), ...Object.fromEntries(changedFields.map(field => [field, 'user'])) }
  const payload = { ...result, plan, conditions: planView(plan, sources),
    interpretation: { traceId, modelVersion: 'plan-edit', decision: 'execute', items: [], unexplained: [], notes: ['바꾼 조건으로 다시 조회했습니다. 질문은 다시 해석하지 않았습니다.'], suggestions: [] } }
  const response = reply(payload, result.clarification ? 'clarify' : 'answered')
  void logTrace({ traceId, sources, origin: input.origin, ...(!cursor && { signal: 'plan-edit', plan, confirmed: changedFields, planFields: planFields(plan) }), engine: 'plan-edit',
    question: mask(question, [user.name]), frame: { edits: edits.map(e => `${e.field}:${e.op}`) }, decision: 'execute',
    timings: { total: Math.round(performance.now() - began) }, status: response.status }, user)
  if (!cursor) recordQuery(db, user, question, response, performance.now() - began)
  return response
}

// ── AI 기능 직접 실행: 자연어 해석 없이 기능과 구조화된 조건으로 같은 실행기를 호출한다. ──
// 권한: 범위 판단(accessDecision)과 각 실행기의 열람 조건(visibleTo·targetScope·resolveTeam)을 자연어 경로와 똑같이 쓴다.
const runFeatures = {
  work: '업무 조회',
  stats: '업무 통계', compare: '기간 비교', report: '자동 보고서', briefing: '업무 브리핑', priority: '업무 우선순위',
  workload: '업무량 분석', risk: '지연 위험', schedule: '스마트 일정', meetings: '회의 요약', assign: '업무 배정 참고',
}
const runScopes = ['self', 'my_team', 'team', 'company']
const runStatuses = ['all', 'open', 'done', 'progress', 'waiting', 'done+progress', 'done+waiting']
const runStatus = status => status.includes('+') ? { include: status.split('+') } : status
const runGroups = ['none', 'team', 'person', 'status', 'company']
const scopedRunFields = ['scope', 'team']
const companyKey = value => value.normalize('NFKC').replace(/\s/gu, '').toLowerCase()
const companyList = value => value?.split(/\r?\n/u).map(name => name.trim()).filter(Boolean) ?? []
const workRunFields = ['period', 'status', 'company', 'excludeCompany', 'person', 'keyword', 'exclude', 'dateField', 'overdue', 'personal']
const featureFields = {
  work: [...scopedRunFields, ...workRunFields, 'output'],
  stats: [...scopedRunFields, ...workRunFields, 'groupBy', 'metric', 'includeZero'],
  compare: [...scopedRunFields, 'period', 'periodB', 'status'],
  report: [...scopedRunFields, 'unit', 'period'], briefing: [...scopedRunFields, 'kind'], priority: ['horizon', 'basis'],
  workload: scopedRunFields, risk: scopedRunFields, schedule: [...scopedRunFields, 'week'],
  meetings: [...scopedRunFields, 'period'], assign: [...scopedRunFields, 'company'],
}
function runParams(feature, raw) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) validate('params')
  const p = raw ?? {}
  for (const key of Object.keys(p)) if (!featureFields[feature].includes(key)) validate(`params.${key}`)
  const pick = (key, values, fallback) => p[key] == null ? fallback : values.includes(p[key]) ? p[key] : validate(`params.${key}`)
  const textOf = (key, max) => p[key] == null || p[key] === '' ? null : text(p[key], `params.${key}`, max)
  const scope = pick('scope', ['work', 'stats'].includes(feature) ? [...runScopes, 'authorized'] : runScopes, ['priority', 'schedule', 'briefing'].includes(feature) ? 'self' : 'my_team')
  if (p.team && scope !== 'team') validate('params.team')
  const team = scope === 'team' ? textOf('team', 60) ?? validate('params.team') : null
  const periodOf = key => {
    const value = textOf(key, 21)
    if (value == null || periodKeys.includes(value)) return value
    if (/^\d{4}-\d{2}$/u.test(value)) { date(value + '-01', `params.${key}`); return value }
    const [from, to, extra] = value.split('~')
    if (extra !== undefined || (to !== undefined && !from && !to)) validate(`params.${key}`)
    if (from) date(from, `params.${key}`)
    if (to) date(to, `params.${key}`)
    if (from && to && from > to) validate(`params.${key}`)
    return value
  }
  return {
    scope, team,
    period: periodOf('period'), periodB: periodOf('periodB'),
    status: pick('status', runStatuses, feature === 'compare' ? 'done' : 'all'), groupBy: pick('groupBy', runGroups, 'none'),
    metric: pick('metric', ['count', 'completionRate'], 'count'), includeZero: p.includeZero === true, unit: pick('unit', ['day', 'week', 'month'], 'week'),
    kind: pick('kind', ['morning', 'evening'], 'morning'), horizon: pick('horizon', ['today', 'week'], 'today'), week: pick('week', ['this', 'next'], 'this'),
    company: textOf('company', ['work', 'stats'].includes(feature) ? 810 : 80),
    excludeCompany: textOf('excludeCompany', 810), output: pick('output', ['list', 'count'], 'list'),
    basis: pick('basis', ['carryover', 'due', 'start'], 'carryover'),
    person: textOf('person', 80), keyword: textOf('keyword', 80), exclude: textOf('exclude', 80),
    dateField: pick('dateField', ['overlap', 'due', 'start', 'completed'], null),
    overdue: pick('overdue', ['yes'], null), personal: pick('personal', ['only'], null),
  }
}
const runTarget = p => p.scope === 'self' ? { kind: 'self' } : p.scope === 'company' ? { kind: 'company' } : { kind: 'team', teamName: p.scope === 'team' ? p.team : '우리팀' }

// 통계·비교의 업무 범위: 자연어 경로와 같은 prepareWork(팀 확인·권한)·workFilter(열람 조건)를 쓴다.
async function runWorkScope(db, user, p, extra = {}) {
  const filters = { ...defaultScope, team: p.scope === 'company' ? companyWorkScope : p.scope === 'my_team' ? '우리팀' : p.scope === 'team' ? p.team : null,
    companies: companyList(p.company), excludeCompanies: companyList(p.excludeCompany),
    name: p.person, keyword: p.keyword, exclude: p.exclude, overdue: p.overdue === 'yes', personal: p.personal, ...extra }
  if (p.scope === 'self') return { filters, entities: { person: { id: user.id, name: user.name } } }
  const prepared = await prepareWork(db, user, { ...filters, keyword: null }, '', false)
  if (prepared.filters) prepared.filters.keyword = p.keyword
  return prepared
}
const statusCountSql = `COUNT(*) AS total, SUM(CASE WHEN v.workStatus='DONE' THEN 1 ELSE 0 END) AS done,
  SUM(CASE WHEN v.workStatus='IN_PROGRESS' THEN 1 ELSE 0 END) AS progress, SUM(CASE WHEN v.workStatus='WAITING' THEN 1 ELSE 0 END) AS waiting`
// 스키마 v2 집계(assistant-llm-v2-exec.mjs)가 쓰는 입구: 구조화 인자를 runParams로 검증한 뒤 같은 통계를 실행한다.
export async function assistantStats(db, user, params, today = seoulToday()) { return runStats(db, user, runParams('stats', params), today) }
async function runStats(db, user, p, today) {
  const rate = p.metric === 'completionRate'
  const prepared = await runWorkScope(db, user, p, { period: p.period, status: rate ? 'all' : runStatus(p.status), dateField: p.period ? (rate ? 'due' : 'overlap') : 'overlap' })
  if (prepared.reply) return prepared.reply
  const { sql, params, criteria } = workFilter(user, prepared.filters, today, { entities: prepared.entities, dateFieldOverride: p.dateField, ...(rate && { ignoreStatus: true }) })
  // 업체별(2026-12-04 v2 집계): 업체 칸이 빈 업무는 ‘업체 없음’으로 묶는다(조사서 work 절: 빈 업체 정책).
  const label = { team: 'v.context', person: 'v.assigneeName', status: 'v.workStatus', company: "COALESCE(NULLIF(v.company,N''),N'업체 없음')" }[p.groupBy]
  const rows = await query(db, `SELECT ${label ? `${label} AS label,` : ''}${statusCountSql} FROM ${assistantSourceRows} v WHERE ${sql}${label ? ` GROUP BY ${label} ORDER BY total DESC, label` : ''}`, params)
  if (!rows.every(r => validCount(r.total))) return inconsistentSql('stats', criteria)
  // 0건 포함(2026-12-10): ‘0으로 넣어서’·‘없는 업체도’처럼 물으면 같은 범위(팀·담당자·검색어·업체 조건)의 업무에 나오는 업체·상태 중
  // 이번 조건(상태·기간·기한)에 걸린 업무가 없는 것도 0건 줄로 넣는다. 범위 밖 업체 이름은 드러내지 않는다.
  if (p.includeZero && ['company', 'status'].includes(p.groupBy)) {
    let labels = ['DONE', 'IN_PROGRESS', 'WAITING']
    if (p.groupBy === 'company') {
      const base = workFilter(user, { ...prepared.filters, status: 'all', period: null, overdue: false, notOverdue: false }, today, { entities: prepared.entities })
      labels = (await query(db, `SELECT DISTINCT ${label} AS label FROM ${assistantSourceRows} v WHERE ${base.sql}`, base.params)).map(row => row.label)
    }
    for (const name of labels) if (!rows.some(r => r.label === name)) rows.push({ label: name, total: 0, done: 0, progress: 0, waiting: 0 })
  }
  const pctOf = r => r.total ? `전체 ${r.total}건 중 완료 ${r.done}건 · ${pct(r.done, r.total)}%` : '대상 없음'
  const describe = r => rate ? pctOf(r) : `${r.total}건 (완료 ${r.done ?? 0} · 진행 중 ${r.progress ?? 0} · 대기 ${r.waiting ?? 0})`
  const statusName = { DONE: '완료', IN_PROGRESS: '진행 중', WAITING: '대기' }
  const scopeText = criteria.slice(0, 1).join('') || '열람 가능한 업무'
  const lines = label
    ? [`${rate ? '완료율' : '업무 건수'} — ${{ team: '팀별', person: '담당자별', status: '상태별', company: '업체별' }[p.groupBy]}`, ...rows.map(r => `· ${p.groupBy === 'status' ? statusName[r.label] ?? r.label : r.label ?? '-'}: ${describe(r)}`)]
    : [`${rate ? '완료율' : '업무 건수'}: ${describe(rows[0] ?? { total: 0 })}`]
  if (!rows.length || (rows.length === 1 && !rows[0].total)) lines.push('· 조건에 맞는 업무가 없습니다.')
  return { kind: 'stats', sources: [], unavailable: false, answer: lines.join('\n'), context: prepared.filters,
    ...(label && rows.length > 0 && { display: { summary: lines[0], table: {
      title: rate ? '완료율 집계' : '상태별 집계',
      columns: rate ? ['구분', '전체', '완료', '완료율'] : ['구분', '전체', '완료', '진행 중', '대기'],
      rows: rows.map(r => [p.groupBy === 'status' ? statusName[r.label] ?? r.label : r.label ?? '-',
        r.total, r.done ?? 0, ...(rate ? [r.total ? `${pct(r.done, r.total)}%` : '—'] : [r.progress ?? 0, r.waiting ?? 0])]),
    } } }),
    criteria: [...criteria.filter(Boolean), rate ? '완료율 = 완료 / 전체(마감일 기준 기간)' : '건수는 열람 가능한 업무 기준'].filter((x, i, a) => a.indexOf(x) === i), _scope: scopeText }
}
async function runCompare(db, user, p, today) {
  if (!p.period || !p.periodB || p.period === p.periodB) return { kind: 'clarification', sources: [], unavailable: false, answer: '비교할 두 기간을 서로 다르게 선택해 주세요.' }
  const dateField = p.status === 'done' ? 'completed' : 'overlap'
  const counts = []
  for (const period of [p.period, p.periodB]) {
    const prepared = await runWorkScope(db, user, p, { period, status: runStatus(p.status), dateField })
    if (prepared.reply) return prepared.reply
    const { sql, params, criteria } = workFilter(user, prepared.filters, today, { entities: prepared.entities })
    const [row] = await query(db, `SELECT COUNT(*) AS n FROM ${assistantSourceRows} v WHERE ${sql}`, params)
    if (!validCount(row?.n)) return inconsistentSql('stats', criteria)
    counts.push({ period, n: row.n, criteria })
  }
  const [a, b] = counts, diff = b.n - a.n
  return { kind: 'stats', sources: [], unavailable: false,
    answer: `${workStatusLabel(runStatus(p.status))} 업무 비교(${dateFields[dateField]} 기준): ${periodLabel(a.period)} ${a.n}건 → ${periodLabel(b.period)} ${b.n}건, ${diff === 0 ? '변화 없음' : `${Math.abs(diff)}건 ${diff > 0 ? '증가' : '감소'}${a.n ? ` (${Math.round(Math.abs(diff) / a.n * 1000) / 10}%)` : ''}`}`,
    display: { summary: `${workStatusLabel(runStatus(p.status))} 업무 비교 (${dateFields[dateField]} 기준)`, table: {
      title: '기간별 건수와 증감', columns: ['이전 기간', '비교 기간', '증감'],
      rows: [[`${periodLabel(a.period) ?? a.period} ${a.n}건`, `${periodLabel(b.period) ?? b.period} ${b.n}건`,
        diff === 0 ? '변화 없음' : `${diff > 0 ? '+' : ''}${diff}건${a.n ? ` (${diff > 0 ? '+' : ''}${pct(diff, a.n)}%)` : ''}`]],
    } }, criteria: [...new Set([...a.criteria.filter(c => !c.includes('(')), `${dateFields[dateField]} 기준`])] }
}
function reportRange(p, today) {
  const anchor = p.period ? workPeriod(p.period, today)?.[0] ?? today : today
  return p.unit === 'day' ? [anchor, anchor] : p.unit === 'month' ? monthRange(anchor) : weekRange(anchor)
}

export async function assistantRun(db, request, user) {
  return enforceContract(await runRoute(db, request, user), issues => console.warn('assistant run contract', JSON.stringify(issues)))
}

async function runRoute(db, request, user) {
  const began = performance.now()
  const timing = diagnostics()
  const today = seoulToday()
  const input = await body(request, ['feature', 'params', 'workCursor'])
  if (!Object.hasOwn(runFeatures, input.feature)) validate('feature')
  const feature = input.feature
  const cursor = input.workCursor
  if (cursor != null && (feature !== 'work' || !Number.isSafeInteger(cursor.offset) || cursor.offset < workPageSize
    || cursor.offset % workPageSize !== 0 || typeof cursor.snapshot !== 'string' || !/^[0-9a-f]{64}$/u.test(cursor.snapshot))) validate('workCursor')
  const p = runParams(feature, input.params)
  if (feature === 'stats' && p.metric === 'completionRate' && p.status !== 'all') validate('params.status', '완료율은 전체 상태를 분모로 계산합니다.')
  if (p.scope === 'self' && ['workload', 'meetings', 'assign'].includes(feature)) validate('params.scope')
  const included = companyList(p.company).map(companyKey), excluded = companyList(p.excludeCompany).map(companyKey)
  if (excluded.some(value => included.includes(value))) validate('params.excludeCompany', '같은 업체를 포함과 제외에 동시에 지정할 수 없습니다.')
  if (p.keyword && included.includes(companyKey(p.keyword))) p.keyword = null
  if (p.exclude && excluded.includes(companyKey(p.exclude))) p.exclude = null
  if (p.keyword && p.exclude && companyKey(p.keyword) === companyKey(p.exclude)) validate('params.exclude')
  if (p.person && p.scope === 'self' && p.person !== user.name) validate('params.person')
  if (p.overdue && p.status.startsWith('done')) validate('params.overdue')
  if (p.dateField && !p.period) validate('params.dateField')
  // 범위 판단은 자연어 경로와 같은 accessDecision(회사 전체 = 관리자). 세부 열람 조건은 각 실행기가 다시 적용한다.
  const access = accessDecision(user, { scope: p.scope === 'company' ? 'company' : null })
  const { _scope, ...raw } = await timing.measure('sql', () => runTool(db, user, feature, p, today))
  const verification = cursor || raw.kind === 'clarification' || access.decision === 'deny' ? null : await timing.measure('verify', () => verifyOutcome(db, user, { tool: feature, plan: null, result: raw, today }))
  if (verification?.status === 'mismatch') return timing.finish(Response.json({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }), 'structured', 'unavailable')
  const { facts: _facts, partFacts: _parts, ...result } = raw
  // 직접 실행은 사용자가 고른 기능·조건이 실행 기준이다. 화면은 같은 조건으로 다시 실행하거나 바꿀 수 있다.
  // 직접 실행: 조건은 사용자가 화면에서 고른 값 그대로다(해석 없음). 수치 검산이 맞으면 조건까지 맞는 것으로 표시한다.
  const payload = { ...result, ...(verification && { verification: verification.status === 'verified' ? { ...verification, conditions: 'user-selected' } : verification }), run: { feature, title: runFeatures[feature], executed: access.decision !== 'deny' && result.kind !== 'clarification', params: Object.fromEntries(featureFields[feature].filter(key => p[key] != null).map(key => [key, p[key]])) } }
  delete payload.clarification
  const response = timing.finish(result.workList ? workPage(payload, cursor, p.output === 'count') : cursor ? staleWorkPage() : Response.json(payload), 'structured', result.kind === 'clarification' ? 'clarify' : access.decision === 'deny' ? 'permission' : 'answered')
  response.headers.set('X-Assistant-Engine', 'direct')
  recordQuery(db, user, `[기능] ${runFeatures[feature]}`, response, performance.now() - began)
  return response
}

// 등록 도구 실행(직접 실행·에이전트 복구 공통). p는 runParams로 검증된 조건이어야 한다.
async function runTool(db, user, feature, p, today) {
  const access = accessDecision(user, { scope: p.scope === 'company' ? 'company' : null })
  {
    if (access.decision === 'deny') return { kind: 'assignment', answer: access.answer, sources: [], unavailable: false }
    if (p.scope === 'my_team' && !user.teamId) return { kind: 'clarification', answer: '소속 팀이 없습니다. 다른 조회 범위를 선택해 주세요.', sources: [], unavailable: false }
    if (['work', 'stats'].includes(feature) && (p.company || p.excludeCompany)) {
      const names = new Map((await visibleCompanies(db, user)).map(value => [companyKey(value), value]))
      for (const field of ['company', 'excludeCompany']) {
        const list = companyList(p[field])
        if (list.length > 10 || list.some(name => name.length > 80)) validate(`params.${field}`)
        if (list.length) p[field] = [...new Set(list.map(name => names.get(companyKey(name)) ??
          validate(`params.${field}`, '열람 가능한 업체 목록에서 이름을 선택해 주세요.')))].join('\n')
      }
    }
    const target = runTarget(p)
    if (feature === 'work') {
      const resolved = await runWorkScope(db, user, p, { period: p.period, status: runStatus(p.status),
        ...(p.dateField && { dateField: p.dateField, periodBounds: workPeriod(p.period, today) }) })
      return assignedWork(db, user, resolved.filters, { resolved, today, countOnly: p.output === 'count' })
    }
    if (feature === 'stats') return runStats(db, user, p, today)
    if (feature === 'compare') return runCompare(db, user, p, today)
    if (feature === 'report') return generatedReport(db, user, { period: p.unit, range: reportRange(p, today), target, today })
    if (feature === 'briefing') return briefing(db, user, { kind: p.kind, today, target })
    if (feature === 'priority') return workPlan(db, user, { horizon: p.horizon, basis: p.basis, today })
    if (feature === 'workload') return workload(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, today })
    if (feature === 'risk') return delayRisk(db, user, { target, today })
    if (feature === 'schedule') return weekSchedule(db, user, { target, week: p.week, today })
    if (feature === 'meetings') return meetingDigest(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, range: p.period ? workPeriod(p.period, today) : null, today })
    return assignCandidates(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, company: p.company, today })
  }
}

// 에이전트 확인 질문의 답 처리. null이면 답이 아니므로(새 질문) 일반 해석 경로로 넘긴다.
// 설명형 결과의 첫머리 문장. 문장은 summaryFacts(서버)가 만들고, LLM은 사실이 3개 이상일 때 순서만 고른다(실패·시간 초과 시 서버 순서).
async function composeLead(question, tool, result, budget, llm, timing, signal) {
  const facts = result.partFacts ? result.partFacts.flatMap(p => summaryFacts(p.tool, p.facts).slice(0, 2)) : summaryFacts(tool, result.facts)
  if (!facts.length) return null
  let order = null
  // 순서 선택은 질문에 기능 이름 외의 초점이 있을 때만(4어절 이상), 같은 질문에서 의미 판단을 이미 쓰지 않았을 때만 호출한다(단일 슬롯의 프롬프트 캐시 보존).
  const focused = question.trim().split(/s+/u).length >= 4 && !llm.some(item => ['judge', 'exclude'].includes(item.role))
  if (llmRoles().has('compose') && focused && budget && budget.used < budget.max && facts.length > 2) {
    budget.used++
    const picked = await timing.measure('llm_compose', () => composeOrder(question, facts, { signal }))
    llm.push({ role: 'compose', result: picked.order ? picked.order.map(i => i + 1).join('-') : picked.error ?? picked.skipped ?? 'invalid', ms: Math.round(picked.ms ?? 0) })
    order = picked.order
  }
  return (order ?? facts.map((_, i) => i).slice(0, 3)).map(i => facts[i]).join(' ')
}

async function agentReply(db, user, pending, question, choose, signal, previous) {
  const today = seoulToday()
  const timing = diagnostics()
  let resolved = resolvePendingReply(pending, question, choose)
  const llmUsed = []
  // 선택지 문구와 맞지 않는 짧은 자연어 답("팀원 쪽으로 봐줘"): 대기 중인 선택지 안에서만 LLM이 고르게 한다(역할 select). 고르지 못하면 새 질문으로 처리한다.
  if (resolved.kind === 'new' && question.length <= 30 && ['tool', 'plans'].includes(pending.kind) && llmRoles().has('select')) {
    const picked = await timing.measure('llm_select', () => selectCandidate(`${pending.question}에 대한 답: ${question}`, pending.options.map(o => ({ id: o.id, text: o.text })), { signal }))
    llmUsed.push({ role: 'select', result: picked.choice ?? picked.error ?? picked.skipped, ms: Math.round(picked.ms ?? 0) })
    const option = pending.options.find(o => o.id === picked.choice)
    if (option) resolved = { kind: 'option', option, via: 'llm' }
  }
  // "아니, KT만 빼줘": 대기 중인 계획을 문맥으로 이어 받아 일반 후속 질문으로 처리한다.
  if (resolved.kind === 'revise') {
    let plan = null
    try { plan = pending.plan ? validateQueryPlan(pending.plan) : pending.plans ? validateQueryPlan(Object.values(pending.plans)[0]) : null } catch { plan = null }
    return { revise: resolved.text, context: plan ? (({ periodBounds, ...rest }) => rest)(filtersFromWorkPlan(plan)) : null }
  }
  if (resolved.kind === 'new') return null
  const finish = (payload, outcome = 'answered') => {
    delete payload.facts
    delete payload.partFacts
    const response = timing.finish(payload.workList ? workPage(payload, null, payload.plan?.intent === 'count') : Response.json(payload), 'structured', outcome)
    response.headers.set('X-Assistant-LLM', encodeURIComponent(llmUsed.map(item => `${item.role}:${item.result}:${item.ms}`).join(',')) || 'none')
    return response
  }
  const planContext = plan => { const { periodBounds, ...rest } = filtersFromWorkPlan(plan); return rest }
  if (resolved.kind === 'unclear') {
    // 같은 확인을 무한히 반복하지 않는다(최대 확인 횟수). 넘으면 실행하지 않고 안전하게 끝낸다.
    if (pending.asked >= AGENT_LIMITS.maxAsks) return finish({ kind: 'help', sources: [], unavailable: false, agent: { status: 'PARTIAL', repairs: [] },
      answer: '어느 쪽인지 확인하지 못해 조회를 진행하지 않았습니다. 원하시는 내용을 한 문장으로 다시 말씀해 주세요.' }, 'clarify')
    return finish({ kind: 'clarification', sources: [], unavailable: false, answer: `${pending.options.map(o => `‘${o.text}’`).join(', ')} 중 어느 것으로 확인할까요?`,
      choices: pending.options.map(o => ({ text: o.text, agent: { choose: o.id } })), agent: { status: 'CLARIFY', repairs: [], state: { ...pending, asked: pending.asked + 1 } } }, 'clarify')
  }
  if (resolved.kind === 'decline' || resolved.option.id === 'edit') {
    let plan = null
    try { plan = pending.plan ? validateQueryPlan(pending.plan) : null } catch { plan = null }
    return finish({ kind: 'help', sources: [], unavailable: false, agent: { status: 'CLARIFY', repairs: [] },
      answer: '알겠습니다. 바꿀 조건을 말씀해 주세요. 예: “KT만 제외해줘”, “이번 달로 바꿔줘”, “진행 중인 것만 알려줘”.',
      ...(plan && { context: planContext(plan), plan, conditions: planView(plan) }) }, 'clarify')
  }
  const option = resolved.option
  const review = recordReviewIntent(pending.question)
  if (review) {
    const selected = recordReviewChoices[review].find(item => item.id === option.id)
    if (!selected) return finish(clarificationReply(pending.question, 'subject', '어떤 기록을 확인할지 다시 말씀해 주세요.'), 'clarify')
    const conditions = extractConditions(pending.question, { today, viewerName: user.name })
    const scope = resolveWorkScope('none', pending.question)
    const target = scope === 'company' ? { kind: 'company' }
      : scope === 'self' || conditions.self ? { kind: 'self' }
        : { kind: 'team', teamName: conditions.team ?? '우리팀' }
    const range = workPeriod(conditions.period, today)
    const parts = []
    for (const kind of selected.tools) {
      const reviewed = await timing.measure('sql', () => reviewWorkRecords(db, user, { kind, target, range, today }))
      if (reviewed.unavailable || reviewed.kind === 'clarification') return finish(reviewed, reviewed.unavailable ? 'unavailable' : 'clarify')
      parts.push({ tool: kind, result: reviewed })
    }
    return finish({ ...mergeToolResults(parts), agent: { status: 'EXECUTE', repairs: [], selected: option.text } })
  }
  let result, plan = null, tool
  try {
    const { workRequests } = await analyzeWorkRequest(db, user, pending.question, today, previous)
    const selectedPlan = pending.kind === 'plans' ? pending.plans?.[option.id] : pending.kind === 'confirm' ? pending.plan : null
    if (workRequests.length && verifyWorkRequests(workRequests, selectedPlan ? [validateQueryPlan(selectedPlan)] : []).length) {
      return finish({ ...clarificationReply(pending.question, 'subject', '이 선택으로는 처음 요청하신 조건이나 결과를 모두 확인할 수 없습니다. 어느 부분부터 확인할까요?'),
        agent: { status: 'CLARIFY', repairs: [] } }, 'clarify')
    }
    if (pending.kind === 'plans' && pending.plans?.[option.id]) {
      const ran = await timing.measure('sql', () => executeWorkPlan(db, user, pending.plans[option.id], pending.question, today))
      result = ran.result; plan = ran.plan; tool = 'work'
    } else if (pending.kind === 'confirm' && option.id === 'yes' && pending.plan) {
      const ran = await timing.measure('sql', () => executeWorkPlan(db, user, pending.plan, pending.question, today))
      result = ran.result; plan = ran.plan; tool = 'work'
    } else if (pending.kind === 'tool' && option.tools?.length) {
      const ran = await timing.measure('sql', () => runAgentTools(db, user, option.tools, pending, today, pending.question))
      result = ran.result; tool = ran.tools.length === 1 ? ran.tools[0] : 'multi'
    } else return null
  } catch (error) {
    if (!(error instanceof QueryPlanError)) throw error
    return finish({ kind: 'help', sources: [], unavailable: false, agent: { status: 'ERROR', repairs: [] }, answer: '확인한 조건을 다시 검증하지 못했습니다. 질문을 다시 해 주세요.' }, 'clarify')
  }
  const counted = result.kind === 'clarification' ? null : await timing.measure('verify', () => verifyOutcome(db, user, { tool, plan, result, today }))
  // 확인 질문에서 고른 계획도 처음 질문 원문으로 상태·기한·기간을 대조한다.
  const verification = counted && tool === 'work' && plan ? scopeByText(counted, plan, pending.question, today) : counted
  if (plan && result.workList && verification?.status !== 'mismatch') {
    const lead = (result.sources.length || verification?.status === 'verified') && workLead(plan, { total: result.sources.length, byStatus: sourceStatusCounts(result.sources) }, await teamLabel(db, user, plan.filters.team))
    if (lead && typeof result.answer === 'string') result.answer = result.answer.replace(/^.*(?:건을 찾았습니다\.|찾지 못했습니다\.)$/mu, lead)
  }
  if (verification?.status === 'mismatch') return finish({ ...unconfirmedResult(), agent: { status: 'ERROR', repairs: [] } }, 'unavailable')
  if (result.kind !== 'clarification' && typeof result.answer === 'string') {
    const composed = await composeLead(pending.question, tool, result, { used: llmUsed.length, max: Number(process.env.NLU_LLM_MAX_CALLS ?? 2) }, llmUsed, timing, signal)
    if (composed) {
      result.answer = `${composed}\n${result.answer}`
      if (result.display?.summary) result.display = { ...result.display, summary: `${composed}\n${result.display.summary}` }
    }
  }
  const confirmedSources = plan ? Object.fromEntries(Object.keys(planView(plan).items.reduce((a, i) => ({ ...a, [i.field]: 1 }), {})).map(f => [f, 'user'])) : {}
  return finish({ ...result, ...(plan && { plan, conditions: planView(plan, confirmedSources) }),
    ...(verification && { verification }),
    agent: { status: verification?.status === 'mismatch' ? 'ERROR' : 'EXECUTE', repairs: [], selected: option.text, ...(tool !== 'multi' && { tool, toolTitle: agentTools[tool]?.title }) } },
  result.kind === 'clarification' ? 'clarify' : 'answered')
}

export async function assistantFeedback(db, request, user) {
  const input = await body(request, ['traceId', 'rating', 'field', 'comment'])
  const { status, body: payload } = await recordFeedback(user, input)
  return Response.json(payload, { status })
}

// 대화 종료(화면의 ‘새로 시작’): 그 대화에 보관한 결과 집합을 지운다.
export async function assistantConversationEnd(db, request, user) {
  const input = await body(request, ['conversation'])
  if (!validConversation(input.conversation)) validate('conversation')
  await endConversation(db, user, input.conversation)
  return new Response(null, { status: 204 })
}

// 모든 응답(학습 NLU·기존 경로·확인 질문·오류)은 공통 응답 계약을 거쳐 나간다(assistant-contract.mjs).
export async function assistant(db, request, user) {
  // 요청 충족 검사는 모든 경로의 최종 응답에 적용한다(질문 원문은 본문을 읽기 전에 복사해 둔다).
  const raw = request.clone().json().catch(() => ({}))
  const asked = raw.then(data => typeof data?.question === 'string' ? data.question : '')
  // 이번 턴에 만든 업무 결과(하위 요청별)를 모아 두었다가 응답 뒤에 대화 기록으로 보관한다(결과 집합 서버 보관, 로드맵 3단계).
  const { response, parts } = await collectResults(async () => ({ response: await assistantRoute(db, request, user), parts: collectedParts() }))
  const final = await enforceContract(await withCoverage(response, await asked, { arch: archEnabled(request) }), issues => console.warn('assistant contract', JSON.stringify(issues)))
  const data = await raw
  if (final.status === 200 && validConversation(data?.conversation) && data.workCursor == null) {
    let payload = null
    try { payload = await final.clone().json() } catch {}
    if (payload) {
      const answered = payload.kind !== 'clarification' && !payload.clarification
      const resultTurn = answered && parts.length > 0 && (Boolean(payload.workSummary) || payload.kind === 'assignment')
      await recordTurn(db, user, data.conversation, { parts: resultTurn ? parts : [], derived: answered && (payload.sources ?? []).length > 0 })
        .catch(error => console.warn('assistant result store', error?.message))
    }
  }
  return final
}

async function withCoverage(response, question, { arch = false } = {}) {
  if (response.status !== 200 || !(response.headers.get('content-type') ?? '').includes('application/json')) return response
  let payload
  try { payload = await response.clone().json() } catch { return response }
  // 확인 범위 표시는 질문 원문이 없는 응답(더 보기 등)에도 적용한다.
  const scoped = scopeFinalVerification(payload)
  const ignore = scoped.requestSpec?.relation === 'sequential' ? ['byPerson', 'assignee'] : []
  // 조건부·실행+조회 명세는 실제로 실행한 부분(조건 + 고른 분기, 조회 부분)만 원문 대조 대상이다(고르지 않은 분기의 상태는 빠진 조건이 아니다).
  const checked = scoped.requestSpec?.checkedQuestion ?? question
  // v3(A3): v2 응답은 확정 실행 계획으로 실행·검산했으므로, 질문 원문의 부정 표현을 다시 읽어 답을 거절로 바꾸는 극성 검사를 하지 않는다(계획 기준 검증은 A4).
  const v2Answer = arch && (response.headers.get('X-Assistant-Engine') ?? '').startsWith('llm-v2')
  // v3(A4): v2 응답은 질문 원문을 다시 읽는 범위 대조(applyCoverage·구절 대응)도 하지 않는다. 빠진 요청은 두 번째 해석 비교가 경고한다.
  let covered = v2Answer ? scoped : checked ? applyCoverage(checked, polarityGuard(checked, scoped), { ignore }) : scoped
  // 구절 대응 검사(기본 경로, 대상 종류만): 질문의 어떤 구절(예: ‘지난주 회의록 건수’)의 대상을 실행한 기능이 하나도 없으면 확답하지 않는다.
  // 하위 요청 명세 경로는 실행기에서 기간·상태까지 대조했으므로 여기서 다시 보지 않는다.
  const kinds = !v2Answer && question && !covered.requestSpec && kindsOfTool(coverageTool(covered))
  if (kinds && !['clarification', 'help', 'chat', 'org'].includes(covered.kind) && !covered.clarification && !covered.unavailable) {
    const { uncovered } = phraseCoverage(question, kinds.map(kind => ({ kind, ok: true, evidence: '' })))
    if (uncovered.length) {
      const confident = ['verified', 'repaired', 'counted'].includes(covered.verification?.status)
      covered = { ...covered, coverage: { ...(covered.coverage ?? { status: 'unmet', missing: [] }), status: 'unmet', uncoveredPhrases: uncovered },
        ...(confident && { verification: { ...covered.verification, status: 'partial', note: `대응하는 처리가 없는 구절: ${uncovered.map(p => `‘${p}’`).join(', ')}` } }),
        ...(covered.coverage?.status !== 'unmet' && { answer: `${covered.answer}\n※ 요청하신 내용 중 ${uncovered.map(p => `‘${p}’`).join(', ')}에 대한 답은 이 답에 포함하지 못했습니다. 따로 물어봐 주세요.` }) }
    }
  }
  if (covered === payload) return response
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  if (covered.coverage?.status === 'unmet') headers.set('X-Assistant-Coverage', 'unmet')
  if (covered.polarity) headers.set('X-Assistant-Polarity', covered.polarity.status)
  return new Response(JSON.stringify(covered), { status: response.status, headers })
}

async function answerApprovedMeetings(db, user, question, plan, today) {
  const timing = diagnostics()
  if (plan.issue) {
    const prompt = {
      status: '어떤 결재 상태의 회의록을 볼까요? 건수와 내용을 함께 확인하려면 승인 완료 회의록인지 알려주세요.',
      period: '회의록 건수와 내용을 확인할 기간을 하나로 정해 다시 질문해 주세요.',
      team: '어느 팀 범위로 회의록을 확인할까요?',
      subject: '회의록에 적용할 조건을 확인하지 못했습니다. 팀·기간·회의 종류를 지정해 질문해 주세요.',
    }[plan.issue]
    return timing.finish(Response.json(clarificationReply(question, plan.issue, prompt)), 'structured', 'clarify')
  }
  if (plan.target.kind === 'company' && !canViewMeetings(user)) {
    return timing.finish(Response.json({ kind: 'meeting', sources: [], unavailable: false,
      answer: '전사 회의록을 열람할 권한이 없습니다. 소속 팀 회의록은 확인할 수 있습니다.' }), 'structured', 'permission')
  }
  const result = await timing.measure('sql', () => meetingDigest(db, user, { ...plan, today }))
  if (result.kind === 'clarification') return timing.finish(Response.json(result), 'structured', 'clarify')
  const verification = await timing.measure('verify', () => verifyOutcome(db, user, { tool: 'meetings', plan, result, today }))
  if (verification?.status === 'mismatch') return timing.finish(Response.json(unconfirmedResult()), 'structured', 'unavailable')
  delete result.facts
  return timing.finish(Response.json({ ...result, verification,
    agent: { status: 'EXECUTE', tool: 'meetings', toolTitle: plan.outputs.length ? '회의 요약' : '회의록 건수' } }), 'structured', 'answered')
}

async function assistantRoute(db, request, user) {
  const input = await body(request, ['question', 'context', 'references', 'clarification', 'workCursor', 'override', 'plan', 'edit', 'origin', 'agent', 'conversation', 'lastResult', 'turnV2'])
  // lastResult(브라우저가 보내던 직전 결과 건수)는 서버 보관으로 대체돼 읽지 않는다. 옛 화면이 보내도 오류가 되지 않게 받기만 한다.
  if (input.conversation != null && !validConversation(input.conversation)) validate('conversation')
  const cursor = input.workCursor
  if (cursor != null && (!Number.isSafeInteger(cursor.offset) || cursor.offset < workPageSize
    || cursor.offset % workPageSize !== 0 || typeof cursor.snapshot !== 'string' || !/^[a-f0-9]{64}$/u.test(cursor.snapshot))) validate('workCursor')
  let question = text(input.question, 'question', 500, true)
  const today = seoulToday()
  // v3(A3, ASSISTANT_V2_ARCH): v2 경로로 갈 질문은 질문 문장을 정규식으로 다시 읽어 의미를 정하는 사전 차단(기간 지연 원인·사람 줄 세우기)을 거치지 않는다.
  // LLM 해석 → 실행 계획 기준 정책으로 처리한다. 정책 차단(퇴사·역량 평가, 예측·등록 요청, 읽을 수 없는 입력, 사용법 안내)은 그대로 둔다.
  const v3Route = archEnabled(request) && !cursor && !input.agent?.state && input.plan == null && !previousResultReference(question) && llmV2Enabled(request) && Boolean(llmEngineOf(request, { basicModel: process.env.ASSISTANT_BASIC_LLM_MODEL }))
  const historicalLimit = !v3Route && historicalDelayLimit(question, today)
  if (historicalLimit) return Response.json(historicalLimit)
  const noQuestion = /^[\p{Script=Hangul}\p{P}\p{S}\s]+$/u.test(question) && !/[가-힣]/u.test(question)
  const unsupported = unsupportedWorkInference(question)
  const ranking = !unsupported && !v3Route && personRanking(question)
  if (ranking?.kind === 'evaluative') return Response.json({ kind: 'help', sources: [], unavailable: false, answer: evaluativeAnswer(ranking.phrase) })
  if (noQuestion || unsupported) return Response.json({ kind: 'help', sources: [], unavailable: false,
    answer: noQuestion ? '질문을 읽기 어려워요. 확인하고 싶은 업무나 회의를 다시 말씀해 주세요.'
      : `업무 기록으로 ${unsupported}을 판단할 수 없습니다. 팀의 업무량이나 지연 업무 현황은 확인할 수 있어요.` })
  if (onboardingQuestion(question)) return Response.json({ kind: 'help', sources: [], unavailable: false, answer: onboardingAnswer })
  if (input.origin != null && !(typeof input.origin === 'string' && /^[0-9a-f-]{36}$/u.test(input.origin))) validate('origin')
  // 조건 칩 직접 수정: 질문을 다시 해석하지 않고 수정된 Query Plan을 검증해 실행한다(엔진과 무관).
  if (input.plan != null) return editedPlanAnswer(db, user, input, question, cursor)
  // 직전 결과 전체 참조("방금 찾은 업무 원문 전부"): 새 검색을 시작하지 않고 직전 조회 조건으로 같은 집합을 복원한다.
  // 확인 질문 상태가 남아 있어도 직전 결과 참조 문장은 그 확인의 답이 아니다(직전 결과가 없으면 이 경로가 되묻는다).
  if (previousResultReference(question)) return previousResultAnswer(db, user, input, question, cursor, today)
  // LLM 전용 기본 조회(개발 서버 + 평가 헤더 또는 ASSISTANT_BASIC_LLM_MODEL). 다음 쪽 보기(cursor)는 기존 경로가 같은 조건으로 처리한다.
  const llmModel = llmEngineOf(request, { basicModel: process.env.ASSISTANT_BASIC_LLM_MODEL })
  // LLM 전용 경로는 업무 조회·회의록 건수만 처리한다. 조직·인원, 주간보고, 결재 목록, 그룹 집계, 변경 경위는 기존 경로로 넘긴다
  // (2026-12-03 브라우저 시험: ‘부서별 인원’, ‘주간 업무보고’가 업무 조회로 바뀌었다).
  // 스키마 v2 경로(ASSISTANT_LLM_V2=true, 기본 꺼짐): 업무·회의록·업무보고·조직을 모두 v2 요청으로 처리한다(기존 경로로 넘기지 않음).
  if (llmModel && !cursor && llmV2Enabled(request) && !input.agent?.state) {
    return llmV2Answer(db, user, input, question, today, llmModel,
      { knownCompanies, knownPeople, knownTeams, clarificationReply, workPage, planView, unconfirmedResult, executeMeetingTool: executeMeetingCount, workAnswerFacts, arch: archEnabled(request),
        // 답 문장 다듬기(2026-12-07 측정용, 기본 꺼짐): 서버 답의 숫자·목록은 그대로, LLM은 말만 다듬는다. 대조에 걸리면 서버 답.
        phrase: process.env.ASSISTANT_V2_PHRASE === 'true' || request.headers.get('x-assistant-phrase') === '1' })
  }
  if (llmModel && !cursor && !legacyOnlyRequest(question)) {
    // 확인 카드의 '네, 이대로 조회' 버튼: 카드에 보였던 조건을 그대로 실행한다. 버튼이 아닌 새 질문은 새로 해석한다.
    const confirm = input.agent?.choose === 'yes' ? validateAgentState(input.agent?.state) : null
    if (confirm?.kind === 'confirm' && confirm.plan) return llmConfirmedAnswer(db, user, input, confirm, today, llmModel)
    const llmAnswer = await llmBasicAnswer(db, user, input, question, today, llmModel)
    if (llmAnswer) return llmAnswer
  }
  // 하위 요청 명세(로드맵 4단계): 독립·순차·조건부·실행+조회 문장을 하위 요청으로 나눠 실행한다. 하위 요청 자신과 확인 질문 응답 중에는 나누지 않는다.
  const spec = !cursor && !subRequests.has(request) && !input.clarification && !input.agent?.state && requestSpec(question, today)
  if (spec) return answerRequestSpec(db, request, user, spec, question, today)
  const countTarget = !cursor && headcountTarget(question)
  const roster = !cursor && orgQuestion(question)
  if (countTarget || roster?.type === 'companyMembers' || (roster?.type === 'members' && roster.team)) {
    const timing = diagnostics()
    const result = countTarget ? await headcountResult(db, user, rankedHeadcount(question, countTarget), timing)
      : await timing.measure('sql', () => readOrg(db, user, roster))
    return timing.finish(Response.json({ kind: 'org', ...result }), 'structured', 'answered')
  }
  const clarification = validateClarification(input.clarification)
  const review = !cursor && recordReviewIntent(question)
  if (review) {
    const conditions = extractConditions(question, { today })
    const range = workPeriod(conditions.period, today)
    const label = await teamLabel(db, user, conditions.team)
    const when = range ? `${range[0]} ~ ${range[1]}` : '전체 기간'
    const intro = review === 'duration'
      ? '업무 기록에는 실제로 작업한 시간이 남아 있지 않습니다. 시작일과 마감일로 배정 기간을 계산할 수 있어요. 완료 업무의 평균 기간과 업무별 기간 중 무엇을 확인할까요?'
      : `${label ?? '소속 팀'}에서 어떤 종류의 문제를 확인할까요?`
    const asked = agentAsk({ kind: 'tool', options: recordReviewChoices[review], question: intro }, agentContext(user, { question, today }), question)
    return Response.json({ ...asked, criteria: [label, when].filter(Boolean) })
  }
  const explicitFollowup = /^(?:아니(?:요)?(?:[,.!\s]|$)|그\s*중|거기서)/u
  const statusReply = statusOnlyReply(question) && !input.agent?.state && (!clarification || clarification.field === 'status')
  const asksPriorScope = scopeReference.test(stripCorrection(question)) && !/회의|결재|보고서|인원|명단/u.test(question)
  let previous = explicitFollowup.test(question) || asksPriorScope || statusReply ? validateWorkContext(input.context) : null
  if (asksPriorScope && !previous && !clarification) {
    return Response.json(clarificationReply(question, 'team', '앞에서 정한 조회 범위를 확인할 수 없어요. 어느 부서의 업무를 볼까요?'))
  }
  if (statusReply && clarification?.field === 'status') {
    const original = expandAliases(clarification.question)
    const { team, person, self, period, exclude, personal } = extractConditions(original, { today, viewerName: user.name })
    const request = analyzeWorkRequests(original, { today, companies: await knownCompanies(db), viewerName: user.name })
    if (request.workRequests.length <= 1 && request.includedCompanies.length && (team || person || self) && !exclude && !personal
      && !/제목|메모|내용/u.test(original)) {
      previous = { ...defaultScope, team, name: person ?? self, period,
        dateField: dueWords.test(original) ? 'due' : 'overlap',
        companies: request.includedCompanies, excludeCompanies: request.excludedCompanies }
    }
  }
  let analyzed = await analyzeWorkRequest(db, user, question, today, previous)
  if (!analyzed.workRequests.length && clarification?.field === 'period' && question.length <= 25 && !/업무|작업|회의|보고서/u.test(question)
    && extractConditions(question, { today }).period) {
    const original = await analyzeWorkRequest(db, user, clarification.question, today)
    if (original.workRequests.some(part => part.clarifyField === 'period' && part.unresolved)) {
      question = `${clarification.question} ${question}`.slice(0, 500)
      analyzed = await analyzeWorkRequest(db, user, question, today)
    }
  }
  if (analyzed.workRequests.length) {
    try {
      return await answerWorkRequests(db, user, analyzed.workRequests, question, today, cursor)
    } catch (error) {
      if (!(error instanceof QueryPlanError)) throw error
      return Response.json(clarificationReply(question, 'subject', '조회 조건이 서로 충돌합니다. 포함할 대상과 제외할 조건을 확인해 주세요.'))
    }
  }
  const standaloneHelp = (clarification?.field !== 'intent' && helpQuestion(question)) || Boolean(smallTalkKind(question))
  // legacy(롤백) 경로: 학습 엔진과 같은 접근 판단(요청 범위 대 인증 권한). 학습 엔진은 해석 뒤 trainedAnswer에서 판단한다.
  if (nluEngine() !== 'trained' && !standaloneHelp) {
    const access = accessDecision(user, { scope: /업무|일정/u.test(question) ? resolveWorkScope('none', question) : null, personalOwner: personalWorkOwner(question, user.name, mentionsPersonalRecord(question) ? await knownPeople(db) : []) })
    if (access.decision === 'deny') return diagnostics().finish(Response.json({ kind: 'assignment', answer: access.answer, sources: [], unavailable: false }), 'structured', 'permission')
  }
  // 조건을 갖춘 별도 업무 질문은 이전 확인 질문과 문자열을 잇지 않는다.
  const independent = Boolean(clarification) && workPlanEnabled() && independentWorkQuestion(question, seoulToday())
  const began = performance.now()
  const engine = nluEngine()
  // 에이전트 확인 질문에 대한 짧은 답("응", "둘 다", "첫 번째", 선택지 버튼): 처음 질문의 확정 조건을 유지한 채 이어서 실행한다.
  // 답이 아니면(새 질문) 확인 상태를 버리고 새로 해석한다. 상태는 클라이언트가 보내므로 매번 다시 검증한다.
  if (input.agent != null && (typeof input.agent !== 'object' || Array.isArray(input.agent))) validate('agent')
  const pending = !cursor && validateAgentState(input.agent?.state)
  if (pending) {
    const choose = typeof input.agent.choose === 'string' && /^[a-z]{1,12}$/u.test(input.agent.choose) ? input.agent.choose : null
    const handled = await agentReply(db, user, pending, question, choose, request.signal,
      explicitFollowup.test(pending.question) ? validateWorkContext(input.context) : null)
    if (handled?.revise) {
      // 고친 내용만 새 질문으로 보내고, 대기 중이던 계획의 조건을 문맥으로 잇는다.
      input.context = handled.context ?? input.context
      question = handled.revise
      input.agent = null
      analyzed = await analyzeWorkRequest(db, user, question, today, validateWorkContext(input.context))
      if (analyzed.workRequests.length) {
        try {
          return await answerWorkRequests(db, user, analyzed.workRequests, question, today, cursor)
        } catch (error) {
          if (!(error instanceof QueryPlanError)) throw error
          return Response.json(clarificationReply(question, 'subject', '바꾸신 조건이 서로 충돌합니다. 포함할 대상과 제외할 조건을 확인해 주세요.'))
        }
      }
    } else if (handled) {
      handled.headers.set('X-Assistant-Engine', 'agent')
      recordQuery(db, user, question, handled, performance.now() - began)
      return handled
    }
  }
  const meetingPlan = !cursor && !input.override && parseMeetingDigestRequest(question, today)
  if (meetingPlan) {
    const response = await answerApprovedMeetings(db, user, question, meetingPlan, today)
    recordQuery(db, user, question, response, performance.now() - began)
    return response
  }
  if (engine === 'trained') {
    warmLlm()
    const timing = diagnostics()
    // 대기 중인 계획을 자연어로 수정했다면 현재 발화에서 다시 근거를 추출한다.
    const agent = { request: analyzed,
      // 질문당 LLM 호출 상한(의미 판단·문장 구성 포함). CPU 환경에서 반복 호출을 막는다.
      budget: { used: 0, max: Number(process.env.NLU_LLM_MAX_CALLS ?? 2) } }
    const routed = await trainedAnswer(db, request, user, input, question, clarification, timing, agent)
    if (routed) {
      const { traceId, nlu, frame, llm = [], notes = [], filters = null, unexplained = [], countOnly = false, outcome = null, plan = null, suggestions = [], signal = null, confirmed = [], sources = {}, preconfirm = false, agentInfo = null } = routed
      let { result } = routed
      let { decision } = routed
      // 계층 C(데이터): 실행 결과를 독립 SQL·불변 조건으로 검산한다. 맞지 않으면 확정된 답처럼 내보내지 않는다.
      const executedTool = result.run?.feature ?? (plan && result.workList ? 'work' : result.kind === 'stats' && result.facts?.den != null ? 'stats' : null)
      const verification = !executedTool || result.kind === 'clarification' || result.clarification || outcome === 'permission' ? null
        : await timing.measure('verify', () => verifyOutcome(db, user, { tool: executedTool, plan, result, today }))
      if (plan && result.workList && !result.clarification && verification?.status !== 'mismatch' && typeof result.answer === 'string') {
        // 답변 첫 문장: 검증된 계획과 결과 수치로 질문에 직접 답한다(기존 머리말 문장을 대신한다).
        const lead = (result.sources.length || verification?.status === 'verified') && workLead(plan, { total: result.sources.length, byStatus: sourceStatusCounts(result.sources) }, await teamLabel(db, user, plan.filters.team))
        if (lead) result.answer = result.answer.replace(/^.*(?:건을 찾았습니다\.|찾지 못했습니다\.)$/mu, lead)
      }
      // 제외 요청이 실제 조회 범위와 어떻게 맞는지 밝힌다(회사 공개 업무는 AI 비서 업무 원문 범위에 들어 있지 않다).
      if (result.workList && agent.request.excluded.some(item => item.companyScope)) result.criteria = [...(result.criteria ?? []), '회사 공개 업무는 AI 비서 업무 조회 대상이 아니어서 결과에 포함되지 않습니다']
      if (result.workList && plan?.filters.team && agent.request.excluded.some(item => item.personal)) result.criteria = [...(result.criteria ?? []), '팀 업무만 조회해 개인 업무는 제외했습니다']
      if (verification?.status === 'mismatch') {
        console.warn('assistant result mismatch', executedTool, verification.checks.filter(check => !check.ok).map(check => check.label))
        result = unconfirmedResult()
      }
      // 설명형 기능(브리핑·보고서·회의 요약·지연 위험·업무량·일정·복합)의 첫머리: 서버가 facts로 만든 사실 문장. LLM(compose)은 질문에 맞는 순서만 고른다.
      if (verification?.status !== 'mismatch' && result.kind !== 'clarification' && executedTool !== 'report' && typeof result.answer === 'string') {
        const composed = await composeLead(question, executedTool, result, agent.budget, llm, timing, request.signal)
        if (composed) {
          result.answer = `${composed}\n${result.answer}`
          if (result.display?.summary) result.display = { ...result.display, summary: `${composed}\n${result.display.summary}` }
        }
      }
      const agentView = { status: verification?.status === 'mismatch' ? 'ERROR' : agentInfo?.status ?? (outcome === 'permission' ? 'DENIED' : decision === 'clarify' ? 'CLARIFY' : decision === 'unsupported' ? 'UNSUPPORTED' : 'EXECUTE'),
        repairs: agentInfo?.repairs ?? [], ...(agentInfo?.codes && { repairCodes: agentInfo.codes }), ...(result.agent?.state && { state: result.agent.state }), ...(executedTool && { tool: executedTool, toolTitle: agentTools[executedTool]?.title ?? runFeatures[executedTool] }) }
      result.agent = agentView
      if (verification && verification.status !== 'mismatch') result.verification = scopedVerification(verification, { plan, agentInfo, request: agent?.request })
      // 검증기가 조건을 고친 답은 첫머리에 보정 내용과 적용 조건을 밝힌다(‘검산 완료’와 구분).
      if (agentInfo?.status === 'REPAIR' && agentInfo.conditions && ['repaired', 'counted'].includes(result.verification?.status) && typeof result.answer === 'string') result.answer = `${repairNotice(agentInfo.repairs, plan)}
${result.answer}`
      // 보정 뒤 확인 생략(4c776dc부터 있던 규칙을 좁힘): 확인 대상(AI가 해석한 조건)이 모두 검증기가 보정한 조건일 때만 실행으로 바꾼다.
      // 보정하지 않은 AI 해석 조건이 남아 있으면 확인 질문을 유지한다. 현재 확인 질문(confirm)은 보정이 없을 때만 만들어지므로 이 분기는 방어용이다.
      if (agentInfo?.status === 'REPAIR' && decision === 'confirm') {
        const repairedFields = new Set((agentInfo.codes ?? []).flatMap(code => repairFields[code] ?? []))
        const aiFields = Object.entries(sources).filter(([, source]) => source === 'ai').map(([field]) => field)
        if (aiFields.length && aiFields.every(field => repairedFields.has(field))) decision = 'execute'
      }
      delete result.facts
      delete result.partFacts
      if (result.clarification && clarification && result.clarification.field === clarification.field) {
        delete result.clarification
        result.kind = 'help'
        result.answer = `같은 확인을 반복하지 않겠습니다. 입력하신 내용으로는 ${{ team: '팀', period: '기간', status: '상태', subject: '찾을 대상', intent: '조회 종류' }[clarification.field] ?? '조건'}을 확인하지 못했습니다. 조건을 한 문장으로 다시 질문해 주세요. 예: “솔루션개발 2팀 이번 달 완료 업무 몇 건이야?”`
      }
      // 실행 Plan이 있으면 조건은 Plan의 조건 칩으로 보여주고, 해석 칩에는 대상·요청(다시 해석이 필요한 항목)만 둔다.
      const view = interpretation(frame, nlu, plan ? null : filters, seoulToday(), { unexplained, decision, notes, suggestions })
      const decorated = { ...result, interpretation: { traceId, modelVersion: nlu.modelVersion, ...view },
        ...(plan && verification?.status !== 'mismatch' && (!result.clarification || preconfirm) && { plan, conditions: planView(plan, sources) }),
        ...(decision === 'confirm' && !preconfirm && result.answer && { answer: result.answer + '\n※ 질문 해석이 확실하지 않은 부분이 있습니다. 다르면 “아니, 진행 중인 것만”처럼 바로 말씀해 주세요.' }) }
      // 모드·결과 헤더는 기존 계약(structured/chat/help, answered/clarify)을 유지하고, 신규 판정은 별도 헤더로 보낸다.
      const mode = frame.domain === 'chat' ? (frame.intent === 'help' ? 'help' : 'chat') : decision === 'clarify' ? 'context' : 'structured'
      const response = timing.finish(decorated.workList ? workPage(decorated, input.workCursor, countOnly)
        : input.workCursor ? staleWorkPage() : Response.json(decorated), mode, outcome ?? (decision === 'clarify' ? 'clarify' : result.unavailable || verification?.status === 'mismatch' ? 'unavailable' : 'answered'))
      response.headers.set('X-Assistant-Engine', `trained;${nlu.modelVersion}`)
      response.headers.set('X-Assistant-Decision', decision)
      // 이 질문에서 실제로 호출한 LLM 역할(측정·관측용). 비어 있으면 0회.
      response.headers.set('X-Assistant-LLM', encodeURIComponent(llm.map(item => `${item.role}:${item.result}:${item.ms}`).join(',')) || 'none')
      // 처음 질문과의 연결(확정 후보의 짝)은 사용자 확정 행동이 있을 때만 이어 간다. 조건만 더한 후속 질문은 새 기준이 된다.
      void logTrace({ traceId, sources, origin: signal ? input.origin : null, ...(plan && !cursor && signal && { signal, plan, confirmed, planFields: planFields(plan) }), engine, modelVersion: nlu.modelVersion, embed: nlu.embedStatus, question: mask(question, [user.name, ...nlu.spans.filter(s => s.label === 'person').map(s => s.text)]),
        frame: { ...frame, target: frame.target ? '<target>' : null }, heads: Object.fromEntries(Object.entries(nlu.heads).map(([k, v]) => [k, [v.label, +v.p.toFixed(3)]])),
        decision, verified: frame.verified ?? null, llm, unexplained: unexplained.length, timings: { ...nlu.timings, total: Math.round(performance.now() - began) },
        status: response.status, sources: (await response.clone().json().catch(() => ({}))).workSummary?.total ?? null }, user)
      if (!cursor) recordQuery(db, user, question, response, performance.now() - began)
      return response
    }
  }
  if (asksPriorScope && previous) return Response.json({
    kind: 'help', sources: [], unavailable: false,
    answer: '앞에서 정한 범위는 그대로 유지했지만, 바꾸실 조건을 확인하지 못했어요. 추가하거나 바꿀 조건만 다시 말씀해 주세요.',
  })
  const response = await answerQuestion(db, request, user, input, standaloneHelp || independent ? question : continueQuestion(question, clarification, seoulToday()))
  if (engine === 'shadow') {
    // shadow: 신규 NLU 분석만 기록한다(실행·응답은 기존 경로).
    analyzeText(expandAliases(question)).then(nlu => logTrace({ traceId: newTraceId(), engine, modelVersion: nlu.modelVersion, question: mask(question, [user.name]),
      heads: Object.fromEntries(Object.entries(nlu.heads).map(([k, v]) => [k, [v.label, +v.p.toFixed(3)]])), legacy: { mode: response.headers.get('X-Assistant-Mode'), outcome: response.headers.get('X-Assistant-Outcome'), intent: response.headers.get('X-Assistant-Intent') } }, user)).catch(() => {})
  }
  if (!cursor) recordQuery(db, user, question, response, performance.now() - began)
  return response
}

// 질문 기록은 응답을 막지 않습니다. 기록에 실패해도 사용자 응답에는 영향이 없습니다.
function recordQuery(db, user, question, response, duration) {
  if (process.env.ASSISTANT_QUERY_LOG === 'false' || !response.ok) return
  response.clone().json().then(data => {
    const routes = (data.sources ?? []).slice(0, 5).map(source => source.route)
    const personal = response.headers.has('X-Assistant-Private-Work') || routes.some(route => route.startsWith('personal-work/'))
    const score = Number(response.headers.get('X-Assistant-Score'))
    return query(db, `INSERT INTO assistant_query_log(user_id,question,mode,outcome,routes,top_score,clarified,duration_ms)
      VALUES (@user,@question,@mode,@outcome,@routes,@score,@clarified,@duration)`, {
      user: user.id, question: personal ? null : question, mode: response.headers.get('X-Assistant-Mode'),
      outcome: response.headers.get('X-Assistant-Outcome'), routes: JSON.stringify(routes),
      score: Number.isFinite(score) && response.headers.has('X-Assistant-Score') ? score : null,
      clarified: data.clarification ? 1 : 0, duration: Math.round(duration),
    })
  }).catch(() => {})
}

export const queryLogRetentionDays = Number(process.env.ASSISTANT_QUERY_LOG_DAYS ?? 90)

async function answerQuestion(db, request, user, input, question, allowInterpretation = true) {
  question = expandAliases(question)
  const timing = diagnostics()
  const context = validateWorkContext(input.context)
  const today = seoulToday()
  const expression = expressionSlots(question)
  const countOnly = expression.count || expression.compare
  const structured = (result, mode = 'structured', outcome) => timing.finish(result.workList
    ? workPage(result, input.workCursor, countOnly)
    : input.workCursor ? staleWorkPage() : Response.json(result), mode, outcome)
  const chat = await smallTalkReply(db, user, question, today)
  if (chat) return structured(chat, 'chat')
  if (helpQuestion(question)) return structured({ kind: 'help', sources: [], answer: helpText, unavailable: false }, 'help')
  if (weeklyReportQuestion.test(question)) {
    const reportQuestion = await timing.measure('scope', () => normalizeMentionedTeam(db, question))
    const result = await timing.measure('sql', () => readWeeklyReport(db, user, reportQuestion, today))
    if (result.answer.endsWith('보시겠어요?')) return structured(clarificationReply(question, 'team', result.answer), 'context', 'clarify')
    if (result.answer.endsWith('날짜를 알려주세요.')) return structured(clarificationReply(question, 'period', result.answer), 'context', 'clarify')
    return structured(result)
  }
  if (allReportsQuestion(question)) {
    const normalized = await timing.measure('scope', () => normalizeMentionedTeam(db, question))
    const { team, period } = extractConditions(normalized, { today })
    const selected = team ?? (user.teamId ? '우리팀' : null)
    if (!selected) return structured(clarificationReply(question, 'team'), 'context', 'clarify')
    const when = /^\d/u.test(period ?? '') ? period : periodLabel(period) ?? '이번 주'
    const [weekly, meetings] = await timing.measure('sql', () => Promise.all([
      readWeeklyReport(db, user, `${selected} ${when} 주간 업무보고`, today),
      readMeetings(db, user, `${selected} ${when} 회의`, today),
    ]))
    return structured({ kind: 'reports', unavailable: false,
      answer: [`${when} 열람 가능한 보고서입니다.`, weekly.answer, meetings?.answer].filter(Boolean).join('\n\n'),
      sources: [...weekly.sources, ...(meetings?.sources ?? [])],
    })
  }

  // 복수 의도·복수 대상("A랑 B 각각", "오늘 마감이랑 밀린 업무", "인원이랑 이번 주 업무")과 두 기간·팀 비교는
  // 부분별로 슬롯을 해석해 각각 실행한 뒤 합친다. 모든 부분이 구조화 조회로 해석될 때만 쓴다.
  const multi = context && isWorkCorrection(question) ? null
    : await timing.measure('scope', () => decomposeQuestion(db, user, question, today))
  if (multi) {
    const answered = await timing.measure('sql', () => answerParts(db, user, multi, timing, countOnly))
    if (answered) return structured(answered)
  }
  // First vertical slice, explicitly enabled at runtime. Unrecognized questions retain legacy routing.
  if (process.env.ASSISTANT_MEETING_COUNT_V1 === 'true' && !input.clarification) {
    const counted = await timing.measure('meeting_count', () => answerMeetingCount({ db, user, question, today, execute: executeMeetingCount }))
    if (counted) {
      timing.intent = counted.tool
      return structured(counted.result, 'structured', counted.outcome)
    }
  }
  if (process.env.ASSISTANT_MEETING_LIST_V1 === 'true' && !input.clarification) {
    const listed = await timing.measure('meeting_list', () => answerMeetingList({ db, user, question, today, execute: executeMeetingCount }))
    if (listed) {
      timing.intent = listed.tool
      return structured(listed.result, 'structured', listed.outcome)
    }
  }
  const countTarget = headcountTarget(question)
  if (countTarget) return structured(await headcountResult(db, user, rankedHeadcount(question, countTarget), timing))
  if (headcountRanking(question)) return structured(await headcountResult(db, user, { all: true, rank: headcountRanking(question) }, timing))

  // 앞서 나온 업무들의 마감일·담당자는 원문을 다시 읽어 바로 답한다.
  const prefix = question.match(referencePrefix)?.[0]
  const routes = referencesOf(input.references)
  if (prefix && routes.length && /마감|언제\s*까지|담당|누가|누구/u.test(question) && !/왜|이유|변경|미뤘|바뀌/u.test(question)) {
    const works = await timing.measure('reference', () => referencedWork(db, user, routes))
    if (works.length) {
      const owner = /담당|누가|누구/u.test(question)
      const line = item => owner ? item.title + ': 담당자 ' + item.assigneeName : item.title + ': 마감 ' + item.date + ' (' + dueText(item.date, today) + ')'
      const answer = works.length === 1
        ? owner ? works[0].title + ' 담당자는 ' + works[0].assigneeName + '입니다.' : works[0].title + '의 마감일은 ' + works[0].date + '(' + dueText(works[0].date, today) + ')입니다.'
        : ['앞서 나온 업무 ' + works.length + '건의 ' + (owner ? '담당자' : '마감일') + '입니다.', ...works.map(item => '· ' + line(item))].join('\n')
      return structured({ kind: 'assignment', unavailable: false, answer, context: context ?? undefined,
        sources: works.map(({ route, title, context: team, date, excerpt }) => ({ route, title, context: team, date, excerpt })) }, 'reference')
    }
  }

  // "다른 팀 업무도 볼 수 있어?"처럼 권한을 물으면 현재 계정의 열람 범위를 답하고, 함께 물은 업무 조회도 이어 붙인다.
  if (/(?:볼|조회할|열람할|확인할)\s*수\s*있|권한/u.test(question)) {
    const others = [canViewAll(user) && '업무', canViewMeetings(user) && '회의록', canViewReports(user) && '주간보고'].filter(Boolean).join('·')
    const note = others ? `현재 계정은 ${user.isAdmin ? '관리자' : '조회'} 권한이 있어 모든 팀의 ${others}까지 읽기 전용으로 볼 수 있습니다.`
      : '현재 계정은 소속 팀과 본인 개인 업무·회의만 볼 수 있습니다. 다른 팀 것은 관리자가 조회 권한을 준 사람만 볼 수 있습니다.'
    const rest = question.split(/[?？]/u).filter(part => !/(?:볼|조회할|열람할|확인할)\s*수\s*있|권한/u.test(part)).join(' ').trim()
    const filters = rest && workQuestion(rest, null, user.name, today)
    if (!filters) return structured({ sources: [], answer: note, unavailable: false }, 'structured', 'permission')
    const work = await timing.measure('sql', () => assignedWork(db, user, filters))
    return structured({ ...work, answer: note + '\n\n' + work.answer })
  }
  // 의도 분류: 먼저 맞는 정규식이 이기는 대신, 질문 전체의 단서 점수가 높은 순으로 실행기를 시도한다.
  // 실행기가 답하지 못하면(null) 다음 의도로 넘어간다. 권한·개체 확인은 각 실행기의 기존 SQL 경로를 그대로 쓴다.
  const assignee = assigneeWorkQuestion(question, context, user.name, today)
  const org = orgQuestion(question)
  const intents = classifyIntent(question, {
    assignee: Boolean(assignee), org: Boolean(org), meeting: Boolean(meetingQuestion(question)),
    approval: approvalQuestion(question) || draftMinutes.test(question),
    aggregate: aggregateAsk.test(question.replace(asksWhichTeam, ' ')),
  })
  timing.intent = intents.map(({ name }) => name).join(',')
  for (const { name } of intents) {
    if (name === 'assignee') {
      const normalized = assignee.filters?.team ? await timing.measure('scope', () => normalizeMentionedTeam(db, question)) : question
      const filters = normalized === question ? assignee.filters : assigneeWorkQuestion(normalized, context, user.name, today)?.filters
      if (!filters) return structured(clarificationReply(question, 'subject',
        '어느 팀이나 업체의 업무 담당자를 찾으시나요? 업무 제목으로도 확인할 수 있습니다.'), 'context', 'clarify')
      return structured(await timing.measure('sql', () => assignedWork(db, user, filters, { assignees: true, question, countOnly })))
    }
    if (name === 'org') {
      if (org.type === 'members' && !org.team && (canViewAll(user) || !user.teamId)) {
        return structured(clarificationReply(question, 'team', '어느 팀의 구성원을 볼까요?'), 'context', 'clarify')
      }
      return structured(await timing.measure('sql', () => readOrg(db, user, org)))
    }
    if (name === 'approval') return structured(await timing.measure('sql', () => readApprovals(db, user, question, today)))
    if (name === 'aggregate') return structured(await timing.measure('sql', () => aggregateWork(db, user, question, context)))
    if (name === 'meeting') {
      const meetings = await timing.measure('sql', () => readMeetings(db, user, question, today))
      if (meetings?.missingKeyword) {
        // 회의록에 없는 내용을 모델이 업무 메모로 꾸며 말하지 않도록, 없다고 밝히고 관련 업무를 보여준다.
        const work = await timing.measure('sql', () => assignedWork(db, user, { ...defaultScope, keyword: meetings.missingKeyword, status: 'all' }))
        if (work.sources.length) return structured({ ...work, answer: `‘${meetings.missingKeyword}’가 언급된 회의록은 찾지 못했습니다. 대신 관련 업무입니다.\n${work.answer}` })
      } else if (meetings) return structured(meetings)
    }
  }

  if (!context && /^그\s*중/u.test(question)) {
    return structured({ kind: 'assignment', sources: [], answer: '어떤 업무를 기준으로 볼까요? 담당자나 팀을 함께 알려주세요.', unavailable: false }, 'context', 'clarify')
  }
  const mention = extractConditions(question, { today })
  if ((mention.team && mention.words.length) || (!mention.team && /(?:팀|연구소|본부|센터|지사|실)(?:의)?(?:오늘|내일|어제|이번|다음|지난|미완료|완료|진행|대기|예정|업무)/u.test(question))) {
    question = await timing.measure('scope', () => normalizeMentionedTeam(db, question))
  }
  let searchScope = extractConditions(question, { today })
  const urgent = urgentWords.test(question)
  // 업무 Plan 경로: 정규화·턴 분류·Query Plan 검증을 거친 filters만 기존 업무 실행기(assignedWork)로 보낸다.
  // 검증에 실패한 Plan은 기존 경로로 우회하지 않고 다시 묻는다. 팀 권한은 실행기가 매 요청 다시 확인한다.
  let planned = null
  let filters
  if (workPlanEnabled()) {
    planned = await timing.measure('work_plan', () => planWorkQuestion(db, user, question, context, today))
    if (planned) timing.intent = [timing.intent, 'work_plan'].filter(Boolean).join(',')
    if (planned?.reply) return structured(planned.reply, 'context', 'clarify')
    filters = planned?.filters ?? null
  } else filters = workQuestion(question, context, user.name, today, 'all')
  // "제일 급한 거 뭐야?"처럼 조건 없이 물으면 내 미완료 업무에서 고른다.
  if (!filters && urgent) filters = context ?? { ...defaultScope, name: user.name }
  if (filters) {
    const result = await timing.measure('sql', () => assignedWork(db, user, filters, { urgent, question: planned?.question ?? question, today, countOnly }))
    if (planned?.pending.length && result.criteria) result.criteria = [...result.criteria, ...planned.pending.map(key => pendingNotes[key])]
    return structured(result)
  }
  if (input.workCursor) return staleWorkPage()
  if (incompleteWorkConditions(question, searchScope)) {
    const criteria = [searchScope.team, periodLabel(searchScope.period)].filter(Boolean)
    return structured(unclearWork(question, searchScope.words.join(' '), criteria), 'structured', 'clarify')
  }
  if (!filters && !prefix && (searchScope.team || searchScope.period)
    && searchScope.words.every(word => /^(?:자료|기록|내역|내용|정보|현황)$/u.test(word))) {
    return structured(clarificationReply(question, 'intent'), 'context', 'clarify')
  }
  let reference = null
  if (prefix) {
    reference = routes.length === 1 ? await timing.measure('reference', () => linkedSource(db, user, routes[0], searchScope.team)) : null
    if (!reference) {
      const answer = routes.length > 1 ? '앞서 나온 원문이 여러 건입니다. 어느 업무나 회의인지 제목이나 업무 번호를 알려주세요.'
        : '어느 업무나 회의를 말씀하시는지 제목이나 업무 번호를 알려주세요.'
      // 가리키는 대상을 정하지 못한 지시어는 확인 질문으로 답한다(응답 종류도 확인 질문).
      return structured({ ...clarificationReply(question, 'subject', answer), context: context ?? undefined }, 'reference', 'clarify')
    }
  }
  const requestedId = Number(question.match(/\bTSK-([0-9]{1,10})\b/i)?.[1])
  const workId = requestedId > 0 && requestedId <= 2147483647 ? requestedId : null
  if ((decisionHistoryQuestion(question) || (workId && historyAsk.test(question))) && (workId ||!reference?.route.startsWith('team-reports'))) {
    const result = await timing.measure('sql', () => readDecisionHistory(db, user, question, workId, reference))
    return timing.finish(Response.json(result), 'history', result.evidence ? 'answered' : 'clarify')
  }
  const searchQuestion = reference ? `${reference.title} ${question.slice(prefix.length).trim()}` : question
  const terms = [...new Set((searchQuestion.match(/[\p{L}\p{N}-]{2,}/gu) ?? [])
    .map(word => word.replace(/(?:에서는|에서|에게|으로|까지|부터|은|는|을|를|이|가)$/u, match => word.length - match.length >= 2 ? '' : match))
    .filter(word => !commonWords.has(word)))].slice(0, 12)
  // '데이터센터'처럼 부서 이름 꼴이지만 등록된 팀이 아닌 단어는 팀 조건이 아니라 검색 주제로 되돌린다.
  if (searchScope.team && searchScope.team !== '우리팀' && !await knownTeam(db, searchScope.team)) {
    searchScope = { ...searchScope, team: null, words: [searchScope.team, ...searchScope.words] }
  }
  // 질문에 기간이 있으면 그 기간의 원문만 남긴다(없으면 전체). 같은 규칙을 벡터 검색·재확인 결과에도 적용한다.
  const askedRange = workPeriod(searchScope.period, today)
  // 벡터 검색에는 팀·기간·사람 조건을 뺀 주제어만 넣습니다. 조건은 Qdrant·SQL 필터로 적용합니다.
  const topic = reference ? searchQuestion : searchScope.words.join(' ') || searchQuestion
  let hits
  const getHits = () => hits ??= timing.measure('vector', () => vectorHits(topic, user, request.signal, askedRange))
  const ranker = sourceRanker(searchQuestion, request.signal, timing)
  const prependReference = (source, sources) => source ? [source, ...sources.filter(item => item.route !== source.route)].slice(0, 5) : sources
  const inRange = items => askedRange ? items.filter(item => item.date >= askedRange[0] && item.date <= askedRange[1]) : items
  const sources = inRange(prependReference(reference, await timing.measure('retrieval', () =>
    findSources(db, user, terms, workId, getHits, timing, searchScope.team, askedRange, ranker))))
  timing.score = ranker.topScore
  if (!sources.length) {
    if (allowInterpretation && !workId && !reference && !filters && /\s|[가-힣]{2}/u.test(question)
      && !/왜|이유|경위|근거|언제/u.test(question)) {
      const intent = await timing.measure('interpretation', () => interpretQuestion(question, today, request.signal))
      if (intent?.question) return answerQuestion(db, request, user, input, intent.question, false)
      if (intent?.field) return structured(clarificationReply(question, intent.field), 'context', 'clarify')
    }
    if (askedRange) {
      return timing.finish(Response.json({ sources, unavailable: false,
        answer: `${askedRange[0]} ~ ${askedRange[1]} 기간에 해당하는 원문을 열람 범위에서 찾지 못했습니다.` }), 'rag', 'no-source')
    }
    // 관련성이 낮은 원문을 억지로 보여주지 않고, 무엇을 찾는지 한 번 더 묻습니다. 답하면 원래 질문과 합쳐 다시 찾습니다.
    return structured(clarificationReply(question, 'subject',
      '열람할 수 있는 기록에서 이 질문과 관련된 원문을 찾지 못했습니다. 업무 제목, 업체, 팀 중 하나를 더 알려주시면 다시 찾아보겠습니다.'),
    'rag', ranker.lowScore ? 'low-score' : 'no-source')
  }
  // 건수·비율·사람·결재처럼 정확한 값을 묻는데 위 조회로 답하지 못한 질문은 모델이 숫자·이름을 지어내지 않게 원문만 보여준다.
  // 담당자를 묻는 질문은 업무 원문의 담당자 값으로 바로 답한다(요약에 담당자가 들어감).
  const asksOwner = /누가|누구|담당/u.test(question) && sources.some(isWorkSource) && !/몇|비율|퍼센트|합계|평균/u.test(question)
  if (factQuestion.test(question) && !asksOwner) {
    return timing.finish(Response.json({ sources, unavailable: false,
      answer: '건수·비율 같은 정확한 값은 검색된 원문만으로 확인할 수 없어 관련 원문만 보여드립니다.\n' + recordEvidence(sources, today, question) }), 'rag', 'fact-guard')
  }
  if (sources.length === 1 || sources.some(isWorkSource) || conflictingDecisions(sources)) {
    return timing.finish(Response.json({ sources, answer: recordEvidence(sources, today, question), unavailable: false }), 'rag', 'record-evidence')
  }

  const supplied = evidenceFor(question, sources, terms)
  let selection = null
  try {
    selection = await timing.measure('generation', async () => {
      const result = await fetch(new URL('/generate', process.env.AI_SERVICE_URL ?? 'http://ai:8000'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
        body: JSON.stringify({ evidence_selection: true, prompt: JSON.stringify({
          question, environment: { date: seoulToday(), timeZone: 'Asia/Seoul' },
          ...(reference && { previousSubject: reference.title }),
          sources: supplied,
        }) }),
      })
      if (!result.ok) return null
      const data = await result.json()
      return data.response
    })
  } catch {
    // 모델을 기다리다 실패해도 사용자는 현재 원문을 확인할 수 있습니다.
  }

  const viewer = await requireUser(db, request)
  if (viewer.id !== user.id) throw new ApiError(403, 'FORBIDDEN', '질문을 다시 제출해 주세요.')
  const latest = await timing.measure('recheck', async () => {
    const freshReference = reference && await linkedSource(db, viewer, reference.route, searchScope.team)
    if (reference && !freshReference) return []
    return inRange(prependReference(freshReference, await findSources(db, viewer, terms, workId, getHits, undefined, searchScope.team, askedRange, ranker)))
  })
  const changed = JSON.stringify(latest) !== JSON.stringify(sources)
  const citations = !changed && verifiedCitations(selection, supplied, latest)
  const answer = citations ? ['다음 내용은 원문에서 확인했습니다.', ...citations.map(({ route, quote }) => {
    const source = latest.find(item => item.route === route)
    const state = approvalLabels[source.approvalStatus]
    return `· ${source.title} (${source.context}${state ? ', ' + state : ''}): “${quote}”`
  })].join('\n') : latest.length ? recordEvidence(latest, today, question)
    : '현재 열람 가능한 원문에서 답을 확인하지 못했습니다.'
  return timing.finish(Response.json({ sources: latest, answer, unavailable: false }), 'rag',
    changed ? 'sources-changed' : citations ? 'answered' : 'record-evidence')
}
