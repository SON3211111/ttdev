import { createHash } from 'node:crypto'
import { query } from '../db/db.mjs'
import { ApiError, body, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'
import { canViewAll, requireUser } from './team-auth.mjs'
import { fuseRankings, mergeAssistantSources, rerankScores, sourceFingerprint, vectorHits } from './assistant-vector.mjs'
import { asksWhichTeam, assigneeWorkQuestion, expandAliases, companyWorkScope, dateFields, defaultScope, extractConditions, incompleteWorkConditions, periodLabel, statuses, urgentWords, validateWorkContext, workPeriod, workQuestion, workStatusLabel } from './assistant-work-query.mjs'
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
import { answerMeetingCount, answerMeetingList } from './assistant-meeting-count.mjs'
import { filtersFromWorkPlan, independentWorkQuestion, isWorkCorrection, normalizeWorkText, pendingNotes, planWorkQuestion, workPlanFromFilters } from './assistant-work-plan.mjs'
import { QueryPlanError, validateQueryPlan } from './assistant-query-plan.mjs'
import { applyPlanEdits, periodKeys, planFields, planView, validatePlanEdits } from './assistant-plan-edit.mjs'
import { assignCandidates, briefing, delayRisk, generatedReport, meetingDigest, monthRange, plannerSkill, weekRange, weekSchedule, workload, workPlan } from './assistant-planner.mjs'
import { analyzeText } from '../nlu/runtime/analyze.mjs'
import { clarificationTurn, contentWord, describeStatus, stateLock, effectiveStatus, interpretation, mergeFollowup, nluEngine, overrideText, relatedTarget, removalOps, renumberTeam, resolveWorkScope, searchTarget, statusKeyOf, stripCorrection, thresholds, unexplainedWords, validateOverride, workFiltersFromFrame, workTitleModifier } from './assistant-frame.mjs'
import { isClarificationAnswer, llmRoles, selectCandidate } from './assistant-llm-roles.mjs'
import { accessDecision, mentionsPersonalRecord, personalWorkOwner } from './assistant-access.mjs'
import { logTrace, mask, newTraceId, recordFeedback, traceChain } from './assistant-nlu-log.mjs'
import { nearestVerified } from './assistant-verified.mjs'
import { enforceContract } from './assistant-contract.mjs'

// 업무 Plan 경로(PHASE 1). ASSISTANT_WORK_PLAN_V1=false로 기존 workQuestion 경로로 되돌린다.
const workPlanEnabled = () => process.env.ASSISTANT_WORK_PLAN_V1 !== 'false'

const executeMeetingCount = createMeetingTools({ query, canViewAll })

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
  const [target] = await visibleTeamCounts(db, user, selected)
  if (!target) return reply('열람 가능한 팀에서 요청하신 팀을 찾지 못했습니다.')
  const title = `${target.name} 주간 업무보고`
  const report = await publishedTeamReport(db, week, target.id)
  if (!report) return reply(`${week} ~ ${end} 주차에 게시된 ${title}가 없습니다.`)
  const lines = [['주요 성과', report.accomplishments], ['이슈·지원 요청', report.issues], ['다음 주 계획', report.nextPlan]]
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
      WHERE w.team_id IS NOT NULL OR w.personal_owner_id IS NOT NULL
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

const visibleTo = '(v.owner=@owner OR (v.owner IS NULL AND ((@allTeams=1 AND v.team IS NOT NULL) OR v.team=@team)))'
const viewerScope = user => ({ owner: user.id, team: user.teamId, allTeams: canViewAll(user) ? 1 : 0 })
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

function workPage(result, cursor, countOnly) {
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
  const page = countOnly ? [] : sources.slice(offset, offset + workPageSize)
  const next = offset + page.length
  return Response.json({ ...answer, sources: page, workSummary: {
    total: sources.length, byStatus, displayed: page.length, nextCursor: !countOnly && next < sources.length ? { offset: next, snapshot } : null,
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
  const note = lead.work?.notes && lead.work.due === lead.source.date ? ` 메모: ${lead.work.notes.slice(0, 120)}` : ''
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
function workFilter(user, filters, today, { ignoreStatus = false, dateFieldOverride = null, entities = {}, periodBounds = null } = {}) {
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
  const [from, to] = range ?? []
  const column = { due: 'v.[date]', start: 'v.starts', completed: 'v.completed' }[dateField]
  const dateSql = dateField === 'overlap'
    ? [to && 'v.starts<=@to', from && 'v.[date]>=@from'].filter(Boolean).join(' AND ')
    : from && to ? `${column} BETWEEN @from AND @to` : from ? `${column}>=@from` : `${column}<=@to`
  const keywords = keyword ? keyword.split(' ').slice(0, 2) : []
  const containsKeywords = keywords.map((_, i) => `(CHARINDEX(@kw${i},v.title)>0 OR CHARINDEX(@kw${i},v.excerpt)>0)`).join(' AND ')
  // 열람 가능한 업무에 등록된 정확한 업체명이면 업체 필드로 보고, 메모에 그 이름이 언급된 다른 업체는 제외한다.
  const matchKeyword = entities.company ? "AND REPLACE(v.company,N' ',N'')=@companyKey" : keyword ? `AND (REPLACE(v.company,N' ',N'')=@companyKey OR (
    NOT EXISTS (SELECT 1 FROM team_work c WHERE REPLACE(c.company,N' ',N'')=@companyKey
      AND (c.personal_owner_id=@owner OR (c.personal_owner_id IS NULL AND ((@allTeams=1 AND c.team_id IS NOT NULL) OR c.team_id=@team))))
    AND ${containsKeywords}))` : ''
  const assignee = entities.person ? 'v.assigneeId=@assigneeId' : assigneeMatch
  const team = entities.team ? 'v.team=@resolvedTeam AND v.owner IS NULL'
    : entities.teamIds ? "v.team IN (SELECT id FROM OPENJSON(@resolvedTeams) WITH (id int '$')) AND v.owner IS NULL"
      : company ? 'v.owner IS NULL' : teamMatch
  const sql = `${visibleTo} AND v.workId IS NOT NULL AND ${assignee} AND ${team}
    ${filters.companies?.length ? 'AND v.company IN (SELECT value FROM OPENJSON(@companies))' : ''}
    ${filters.personal === 'only' ? 'AND v.owner=@owner' : ''}
    ${matchKeyword}
    ${exclude ? 'AND CHARINDEX(@exclude,v.title)=0 AND CHARINDEX(@exclude,v.excerpt)=0' : ''}
    AND ${ignoreStatus ? '1=1' : stateClause}${range ? ' AND ' + dateSql : ''}`
  const params = { ...viewerScope(user), name, teamKey: company ? null : teamName?.replace(/\s/gu, '') ?? null, today, exclude,
    ...(filters.companies?.length && { companies: JSON.stringify(filters.companies) }),
    ...(workStates && !ignoreStatus ? { workStates } : {}),
    ...(entities.person ? { assigneeId: entities.person.id } : {}), ...(entities.team ? { resolvedTeam: entities.team.id } : {}),
    ...(entities.teamIds ? { resolvedTeams: JSON.stringify(entities.teamIds) } : {}),
    ...(keyword ? { companyKey: keyword.replace(/\s/gu, '') } : {}),
    ...Object.fromEntries(keywords.map((word, i) => ['kw' + i, word])), ...(from && { from }), ...(to && { to }) }
  const dates = from && to ? from === to ? from : `${from} ~ ${to}` : from ? `${from}부터` : `${to}까지`
  const rangeLabel = range && `${periodLabel(period)} ${dateFields[dateField]} (${dates})`
  const criteria = [name, teamName, filters.personal === 'only' && '개인 업무', filters.companies?.join(' 또는 '), keyword && `‘${keyword}’ 포함`, exclude && `‘${exclude}’ 제외`, rangeLabel,
    !ignoreStatus && workStatusLabel(status), !ignoreStatus && filters.overdue && status !== 'overdue' && '기한 초과'].filter(Boolean)
  return { sql, params, range, criteria, period, dateField }
}

// 기간·상태 밖에서도 검색어가 같은 열람 범위의 업무와 일치하는지 확인한다.
async function recognizedWorkKeyword(db, user, filters, today, entities) {
  if (entities.company) return true
  const { sql, params } = workFilter(user, { ...filters, period: null, status: 'all' }, today, { entities })
  const [match] = await query(db, `SELECT TOP (1) 1 AS matched FROM ${assistantSourceRows} v WHERE ${sql}`, params)
  return Boolean(match)
}

async function prepareWork(db, user, filters, question, companyOnlyOverride = null) {
  const scoped = filters.team && !['우리팀', companyWorkScope].includes(filters.team)
    ? await resolveTeam(db, user, filters.team) : {}
  if (scoped.denied) return { reply: { kind: 'assignment', sources: [], unavailable: false,
    answer: '열람 권한이 없는 팀입니다. 소속 팀과 본인 개인 업무만 볼 수 있습니다.' } }
  if (scoped.issue) return { reply: clarificationReply(question, 'team', scoped.issue === 'ambiguous'
    ? '여러 부서가 일치합니다. 번호를 포함한 부서 이름을 알려주세요.' : '열람 범위에서 그 이름과 일치하는 부서를 확인하지 못했습니다. 부서 이름을 확인해 주세요.') }
  const companyOnly = companyOnlyOverride ?? (/업체|고객사|거래처/u.test(question) && !!filters.keyword && !filters.name)
  const selectedTeam = filters.team === '우리팀' ? user.teamId : scoped.team?.id
  const teamIds = selectedTeam ? [selectedTeam] : scoped.teamIds
  const self = filters.name && extractConditions(question, { viewerName: user.name }).self
  const subject = self ? { person: { id: user.id } }
    : await resolveWorkSubject(db, user, { ...filters, teamIds }, { companyOnly })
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

async function assignedWork(db, user, filters, { urgent = false, assignees = false, question = null, today = seoulToday(), countOnly = false, companyOnly = null, freeText = false } = {}) {
  const prepared = question ? await prepareWork(db, user, filters, question, companyOnly) : { filters, entities: {} }
  if (prepared.reply) return prepared.reply
  const { entities } = prepared
  const { periodBounds, ...context } = prepared.filters
  filters = context
  const { name, keyword, status } = filters
  const { sql, params, range, criteria: rawCriteria, period, dateField } = workFilter(user, filters, today, { entities, periodBounds })
  const teamName = entities.team?.name ?? await teamLabel(db, user, filters.team)
  const criteria = rawCriteria.map(item => item === filters.team ? teamName : item)
  const rows = await query(db, `SELECT v.route,v.title,v.context,v.[date],v.excerpt${assignees ? ',v.assigneeName' : ''}
    FROM ${assistantSourceRows} v WHERE ${sql} ORDER BY v.[date],v.workId`, params)
  const sources = assignees ? rows.map(({ assigneeName, ...source }) => source) : rows
  const validSources = sources.filter(source => workEvidenceMatches(source, status, range, dateField, today))
  const uniqueSources = [...new Map(validSources.map(source => [source.route, source])).values()]
  if (uniqueSources.length !== rows.length) return inconsistentSql('assignment', criteria, uniqueSources)
  if (!sources.length) {
    const denied = await otherTeamOnly(db, user, filters.team)
    if (question && !denied && keyword && !await recognizedWorkKeyword(db, user, filters, today, entities)) {
      // 자유 검색어(학습 NLU 경로): 읽기 전용 검색이므로 확인 질문 대신 "찾지 못함"으로 답한다.
      if (freeText) return { kind: 'assignment', sources, criteria, context: filters, unavailable: false, workList: true,
        answer: `‘${keyword}’와 일치하는 업무를 열람 범위의 업체·제목·메모에서 찾지 못했습니다(0건).` }
      return unclearWork(question, keyword, criteria)
    }
    return { kind: 'assignment', sources, criteria, context: filters, unavailable: false, workList: !denied,
      answer: denied ? `${teamName}${topic(teamName)} 열람 권한이 없는 팀입니다. 소속 팀과 본인 개인 업무만 볼 수 있습니다.` : '선택한 조건에 맞는 업무를 열람 범위에서 찾지 못했습니다.' }
  }
  const resolvedName = entities.person?.name ?? name
  // 첫 줄은 실제 실행 조건(업체 목록·개인 기록·기한 초과 포함)을 그대로 밝힌다.
  const subject = filters.companies?.length ? `‘${filters.companies.join('·')}’ 관련 ` : keyword ? `‘${keyword}’ 관련 ` : ''
  const stateText = status === 'overdue' && !range ? '현재 기한 초과' : `${filters.overdue && status !== 'overdue' ? '기한 초과 ' : ''}${workStatusLabel(status)}`
  const head = `${resolvedName ? resolvedName + '님의 ' : ''}${teamName ? teamName + ' ' : ''}${subject}${range ? periodLabel(period) + ' ' : ''}${filters.personal === 'only' ? '개인 ' : ''}${stateText} 업무 ${sources.length}건을 찾았습니다.`
  if (countOnly) return { kind: 'assignment', sources, criteria, context: filters, unavailable: false, answer: head, workList: true }
  if (assignees) {
    const groups = Object.groupBy(rows, row => `${row.context} · ${row.assigneeName || '담당자 미지정'}`)
    const lines = Object.entries(groups).map(([owner, items]) => `· ${owner} (${items.length}건): ${items.slice(0, 3).map(item => item.title).join(', ')}`)
    return { kind: 'assignment', sources, criteria, context: filters, unavailable: false, answer: [head, ...lines].join('\n'), workList: true }
  }
  const pending = sources.filter(source => {
    const state = source.excerpt.match(workExcerpt)?.groups.status
    return state === statuses.waiting || state === statuses.progress
  })
  const earliest = pending[0]
  const lines = urgent
    ? earliest
      ? [`가장 급한 업무는 ${earliest.title}(${earliest.context}, 마감 ${earliest.date}, ${dueText(earliest.date, today)})입니다.`,
        ...pending.slice(1, 3).map(item => `· 다음: ${item.title} (마감 ${item.date}, ${dueText(item.date, today)})`)]
      : []
    : [...(() => {
      const teams = Object.entries(Object.groupBy(sources, item => item.context)).map(([team, items]) => `${team} ${items.length}건`)
      return teams.length > 1 ? [`· 팀별: ${teams.join(' · ')}`] : []
    })(), ...(earliest ? [`· 가장 이른 마감: ${earliest.title} (${earliest.date}, ${dueText(earliest.date, today)})`] : [])]
  return { kind: 'assignment', sources, criteria, context: filters, unavailable: false, answer: [head, ...lines].join('\n'), workList: true }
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
  const pieces = splitCompound(question)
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
  if (countTarget?.all) {
    const [listed, unassigned] = await timing.measure('sql', () => Promise.all([
      visibleTeamCounts(db, user, null), canViewAll(user) ? unassignedActiveCount(db) : null]))
    const teams = countTarget.rank ? [...listed].sort((a, b) => (countTarget.rank === 'least' ? 1 : -1) * (a.memberCount - b.memberCount)) : listed
    const members = teams.reduce((sum, team) => sum + team.memberCount, 0)
    const lines = teams.map(team => `· ${team.name} ${team.memberCount}명`)
    if (countTarget.rank && teams.length) {
      const edge = teams[0].memberCount
      const tied = teams.filter(team => team.memberCount === edge)
      const answer = [`열람할 수 있는 부서 중 인원이 가장 ${countTarget.rank === 'least' ? '적은' : '많은'} 부서는 ${tied.map(team => team.name).join(', ')}(${edge}명)입니다.`,
        ...lines].join('\n')
      return { sources: [], answer, unavailable: false, criteria: ['활성 소속 구성원 기준', '부서 미소속 제외'] }
    }
    // 직책 제외: 같은 열람 범위의 활성 계정 중 해당 직책 인원을 SQL로 세어 뺀다.
    if (countTarget.excludeTitles?.length) {
      const [{ n } = { n: null }] = await timing.measure('sql', () => query(db, `SELECT COUNT(*) AS n FROM team_users u
        WHERE u.is_active=1 AND (@allTeams=1 OR u.team_id=@team)
          AND (u.title IN (SELECT value FROM OPENJSON(@titles)) OR (@lead=1 AND u.managed_team_id IS NOT NULL))`,
      { allTeams: canViewAll(user) ? 1 : 0, team: user.teamId, titles: JSON.stringify(countTarget.excludeTitles), lead: countTarget.excludeTitles.includes('팀장') ? 1 : 0 }))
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
    let teams = await timing.measure('sql', () => visibleTeamCounts(db, user, countTarget.name))
    // 정확한 이름이 없으면 P0-2 개체 해석기(약칭·오타·유일한 부분 일치)로 한 부서를 확정해 다시 센다.
    if (!teams.length && countTarget.name !== '우리팀') {
      const resolved = await timing.measure('scope', () => resolveTeam(db, user, countTarget.name))
      if (resolved.team) teams = await timing.measure('sql', () => visibleTeamCounts(db, user, resolved.team.name))
    }
    // '솔루션개발팀'처럼 정확히 같은 부서가 없으면 이름 앞부분이 같은 부서 묶음(솔루션개발 1팀·2팀)을 합산한다.
    const stem = countTarget.name.replace(/팀$/u, '')
    if (!teams.length && stem !== countTarget.name && stem.length >= 2 && stem !== '우리') {
      const group = await timing.measure('sql', () => visibleTeamGroup(db, user, stem))
      if (group.length) {
        const total = group.reduce((sum, team) => sum + team.memberCount, 0)
        const scope = canViewAll(user) ? '' : '열람할 수 있는 '
        const answer = [`${stem}팀 전체(${scope}${group.length}개 부서)의 현재 활성 구성원은 총 ${total}명입니다.`,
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
  const rows = await query(db, `SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL AND LEN(company)>=2`)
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
  return { n: r.sources.length, criteria: r.criteria ?? [] }
}
const pct = (a, b) => b ? Math.round(10000 * a / b) / 100 : null
function periodsIn(question, today) {
  const parts = question.split(/(?<=\S)(?:과|와|이랑|랑|하고)\s+|\s+(?:대비|vs\.?|보다|에\s*비해|및)\s*/u)
  const found = []
  for (const part of parts) { const p = extractConditions(part, { today }).period; if (p && !found.includes(p)) found.push(p) }
  return found
}
function statusMembers(value) { try { return workStatusMembers(value) } catch { return [] } }
async function workStats(db, user, question, filters, frame, today) {
  const scope = [filters.team === companyWorkScope ? '회사 전체' : filters.team === '우리팀' ? '우리 팀' : filters.team, filters.name && `${filters.name}님`, filters.keyword && `‘${filters.keyword}’`].filter(Boolean).join(' ') || '열람 가능한 전체'
  const periods = periodsIn(question, today)
  if (periods.length >= 2) {
    const status = filters.overdue ? filters.status : filters.status === 'all' ? 'done' : filters.status
    const dateField = status === 'done' ? 'completed' : filters.overdue ? 'due' : 'overlap'
    const counts = []
    for (const period of periods.slice(0, 2)) {
      const r = await countWork(db, user, { ...filters, status, period, dateField }, question, today)
      if (r.reply) return r.reply
      counts.push({ period, n: r.n })
    }
    const [a, b] = counts, diff = b.n - a.n, rate = pct(Math.abs(diff), a.n)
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
  return { kind: 'stats', sources: [], unavailable: false, context: filters,
    answer: value == null ? `${scope} ${desc}: 분모가 0건이라 비율을 계산할 수 없습니다.` : `${scope} ${desc}는 ${value}%입니다(${m.n}/${d.n}건).`,
    criteria: [scope, filters.period ? `기간: ${periodLabel(filters.period) ?? filters.period}` : '기간 제한 없음', `분모 ${d.n}건 · 분자 ${m.n}건`] }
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
    ORDER BY m.meeting_date DESC, t.name`, { allTeams: canViewAll(user) ? 1 : 0, team: user.teamId ?? -1, dates: JSON.stringify([...new Set(refs.map(r => r.date))]), teams: JSON.stringify([...new Set(refs.map(r => r.team))]), anyTeam: new Set(refs.map(r => r.team)).size > 1 ? 1 : 0 })
  const label = { APPROVED: '승인 완료', PENDING: '결재 대기', DRAFT: '초안' }
  const sources = rows.map(r => ({ route: r.route, title: `${r.day} ${r.kind === 'weekly' ? '주간회의' : '일일회의'}`, context: r.teamName, date: r.day, excerpt: '', approvalStatus: r.approvalStatus }))
  return { kind: 'meeting', unavailable: false, sources, criteria: ['앞 답변의 회의와 같은 날짜·팀'],
    answer: rows.length ? [`앞 답변의 회의 중 결재가 끝나지 않은 회의는 ${rows.length}건입니다.`, ...rows.map(r => `· ${r.day} ${r.teamName} ${r.kind === 'weekly' ? '주간' : '일일'}회의 (${label[r.approvalStatus] ?? r.approvalStatus})`)].join('\n')
      : '앞 답변의 회의 중 결재가 끝나지 않은 회의는 없습니다(0건).' }
}

async function trainedAnswer(db, request, user, input, rawQuestion, clarification, timing) {
  const today = seoulToday()
  const traceId = newTraceId()
  const override = validateOverride(input.override)
  const context = validateWorkContext(input.context)
  // 결정론 정규화: 별칭·기간 오타(기존 normalizeWorkText)·'모레'를 실제 날짜로. 의미 해석은 모델이 한다.
  const dayAfter = shiftDay(today, 2)
  let question = normalizeWorkText(expandAliases(rawQuestion)).replace(/모레/gu, `${+dayAfter.slice(5, 7)}월 ${+dayAfter.slice(8, 10)}일`)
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
  let turn = clarificationTurn(question, nlu, clarification, extractConditions(stripCorrection(question), { viewerName: user.name, today }))
  if (turn === 'unsure' && roles.has('clarify')) {
    const judged = await timing.measure('llm_clarify', () => isClarificationAnswer(clarification.question, question, { signal: request.signal }))
    llm.push({ role: 'clarify', result: judged.kind ?? judged.error ?? judged.skipped, ms: Math.round(judged.ms ?? 0) })
    turn = judged.kind === 'answer' ? 'answer' : 'new'
  } else if (turn === 'unsure') turn = 'new'
  let forcedTarget = null, forcedTeam = null
  if (turn === 'answer') {
    if (clarification.field === 'team') forcedTeam = extractConditions(stripCorrection(question), { viewerName: user.name, today }).team ?? nlu.spans.find(s => s.label === 'team')?.text ?? null
    if (clarification.field === 'subject') forcedTarget = question.split(/\s+/u).map(contentWord).filter(w => w && !/^(?:업체명?|업체\s*이름|회사|회사명|이름|제목|업무명|고객사|거래처)$/u.test(w)).join(' ').slice(0, 40) || null
    question = clarification.field === 'subject' ? clarification.question : `${clarification.question} ${forcedTeam ?? question}`
    nlu = await timing.measure('nlu', () => analyzeText(question, { signal: request.signal }))
  }

  const frame = frameOf(nlu, override)
  const h = nlu.heads
  // 개인 기록 판정은 확신이 높을 때만 조건으로 쓴다(낮으면 배정 업무 기준을 유지).
  if (h.personal && !(h.personal.label === 1 && h.personal.p >= 0.8)) frame.personal = 0
  // 2) 후속 발화(조건 변경·정정): 검증된 이전 조건(context)이 있을 때만 업무 조회로 이어 간다.
  // 후속 판정: 모델의 대화 행위 + 결정론 신호(“그중”, 문맥이 있을 때 조건만 담은 짧은 말)
  const pre = extractConditions(stripCorrection(question), { viewerName: user.name, today })
  const compact = question.replace(/\s+/gu, '')
  const referenceCue = /^(?:그\s*중|그중|거기서|이\s*중|그\s*팀|그\s*사람|그\s*업체)/u.test(question.trim())
  const shortCondition = compact.length <= 12 && Boolean(pre.team || pre.person || pre.period || nlu.spans.length || h.status.label !== 'none' || h.overdue.label === 1 || h.scope.label !== 'none')
    && !/회의|결재|보고서|인원|구성원|명단|몇\s*명/u.test(question)
  const modelFollowup = h.dialogue.label !== 'new' && h.dialogue.p >= 0.5
  const removals = context ? removalOps(question) : []
  const statusCorrection = context && /(?:라는|다는)\s*뜻이/u.test(question) && stateLock(question)
  // 모델이 새 질문으로 확신하는 문장("우리 팀 업무 몇 건이야?")은 짧아도 이전 조건을 잇지 않는다. 지시어("그중")·제외·정정은 그대로 후속이다.
  // 단, 모델이 업무 질문으로도 확신할 때만 적용한다("업체명이 오픈AI야"처럼 문맥 없이는 뜻이 없는 말은 계속 후속으로 본다).
  const modelNew = h.dialogue.label === 'new' && h.dialogue.p >= 0.9 && h.domain.label === 'work' && h.domain.p >= 0.9
  let followup = turn !== 'answer' && (modelFollowup || Boolean(removals.length) || (context && (referenceCue || (shortCondition && !modelNew) || statusCorrection)))
  // 문맥이 없는데 조건이 충분한 문장은 새 질문으로 처리한다(불필요한 되묻기 방지).
  if (followup && !context && (pre.team || pre.period || nlu.spans.length || h.scope.label !== 'none' || h.status.label !== 'none') && compact.length > 8) followup = false
  // 이어 갈 조건이 없는 짧은 말에서 사용자가 조회 대상을 직접 골랐으면 새 질문으로 실행한다.
  if (followup && !context && override?.domain) followup = false
  if (followup) {
    if (!context) return { traceId, nlu, frame, decision: 'clarify', result: { ...clarificationReply(rawQuestion, 'intent', '어떤 내용을 찾으시나요? 아래에서 고르시거나 조건을 넣어 다시 질문해 주세요.'),
      choices: [...new Set(['work', h.domain.label, ...h.domain.alternatives.map(c => c.label)])].filter(d => ['work', 'meeting', 'report', 'approval'].includes(d)).slice(0, 3)
        .map(d => ({ text: domainChoiceText[d], override: { domain: d } })) } }
    if (h.dialogue.label === 'pagination') return { traceId, nlu, frame, decision: 'execute', result: { kind: 'help', sources: [], unavailable: false, context, answer: '이전 목록은 답변 아래의 ‘더 보기’로 이어서 볼 수 있습니다.' } }
    if (removals.length || !(h.domain.label !== 'work' && h.domain.p >= 0.85 && modelFollowup && h.dialogue.p < 0.8)) {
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
  if (!override?.domain && !explicitApproval && !explicitWorkSearch && h.domain.p < thresholds.domain && !followup) {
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
  // 4) 도메인별 실행
  if (explicitApproval) frame.domain = 'approval'
  if (explicitWorkSearch) frame.domain = 'work'
  if (frame.domain === 'chat' && plannerSkill(frame.domain, frame.intent, question) === 'plan') { frame.domain = 'work'; frame.intent = 'priority' }
  if (frame.domain === 'chat') {
    if (frame.intent === 'help') return done({ kind: 'help', sources: [], unavailable: false, answer: supportedHelp }, 'execute')
    const chat = ['greeting', 'thanks'].includes(frame.intent) ? await smallTalkReply(db, user, question, today) : null
    return done(chat ?? { kind: 'help', sources: [], unavailable: false, answer: chatReplies[frame.intent] ?? chatReplies.out_of_scope }, frame.intent === 'out_of_scope' || frame.intent === 'action' ? 'unsupported' : 'execute')
  }
  // 접근 판단: 해석된 요청 범위와 인증 사용자의 권한을 비교한다. SQL 열람 조건은 그대로 최종 보호 계층이다.
  const access = accessDecision(user, { scope: frame.domain === 'work' ? resolveWorkScope(frame.scope, question, override?.scope) : null, personalOwner: personalWorkOwner(question, user.name, mentionsPersonalRecord(question) ? await knownPeople(db) : []) })
  if (access.decision === 'deny') return done({ kind: 'assignment', answer: access.answer, sources: [], unavailable: false }, 'execute', { outcome: 'permission' })  // P1·P2 업무 지원(브리핑·자동 보고서·계획 추천·업무량·지연 위험): 읽기 전용, 수치는 SQL 집계, 추천은 추천으로 표시
  const skill = plannerSkill(frame.domain, frame.intent, question)
  if (skill) {
    if (['plan', 'workload', 'risk'].includes(skill)) { frame.domain = 'work'; frame.intent = skill === 'plan' ? 'priority' : 'aggregate' }
    if (skill === 'report') { frame.domain = 'report'; frame.intent = 'summary' }
    const cond = extractConditions(question, { viewerName: user.name, today })
    const teamName = cond.team ?? nlu.spans.find(s => s.label === 'team')?.text ?? null
    const target = frame.scope === 'self' || cond.self ? { kind: 'self' } : frame.scope === 'company' ? { kind: 'company' }
      : teamName || frame.scope === 'my_team' ? { kind: 'team', teamName: teamName ?? '우리팀' }
      : canViewAll(user) && !user.teamId ? { kind: 'company' } : user.teamId ? { kind: 'team', teamName: '우리팀' } : { kind: 'self' }
    const run = () => {
      if (skill.startsWith('briefing')) return briefing(db, user, { kind: skill === 'briefing-evening' ? 'evening' : 'morning', today })
      if (skill === 'plan') return workPlan(db, user, { horizon: /이번\s*주|주간|금주/u.test(question) ? 'week' : 'today', today })
      if (skill === 'workload') return workload(db, user, { target: target.kind === 'self' ? (user.teamId ? { kind: 'team' } : { kind: 'company' }) : target, today })
      if (skill === 'risk') return delayRisk(db, user, { target, today })
      const period = /일간|일일|오늘|어제|하루/u.test(question) ? 'day' : /월간|월별|이번\s*달|지난\s*달|\d{1,2}\s*월/u.test(question) ? 'month' : 'week'
      const anchor = cond.period ? workPeriod(cond.period, today) : null
      const range = period === 'day' ? (anchor ? [anchor[0], anchor[0]] : [today, today]) : period === 'month' ? monthRange(anchor?.[0] ?? today) : weekRange(anchor?.[0] ?? today)
      return generatedReport(db, user, { period, range, target, today })
    }
    const result = await timing.measure('sql', run)
    const skillNote = skill === 'report' ? '자동 보고서는 DB 집계와 원문 인용으로 만들었습니다(LLM 생성 문장 없음).' : skill === 'plan' || skill === 'workload' ? '추천은 참고용이며 실제 업무·일정은 바꾸지 않습니다.' : null
    if (skillNote && result.kind !== 'clarification') notes.push(skillNote)
    return done(result, result.kind === 'clarification' ? 'clarify' : 'execute', { skill })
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
  if (!coordinated && !followup && !override && /(?:랑|이랑|하고|그리고|및|각각|둘\s*다|\S(?:와|과)\s|,)/u.test(question)) {
    const multi = await timing.measure('scope', () => decomposeQuestion(db, user, question, today))
    const answered = multi && await timing.measure('sql', () => answerParts(db, user, multi, timing, countOnlyOf(frame)))
    if (answered && !answered.clarification) return done(answered, 'execute', { countOnly: countOnlyOf(frame) })
  }
  // 완료율·비율·기간 비교는 아래 통계 실행기가 계산한다. 그룹 집계(팀별·담당자별)는 기존 집계 실행기.
  const wantsRate = !followup && rateAsk.test(question)
  // 그룹 집계(팀별·부서별·담당자별, "팀 줄 세워봐")는 완료율·비교를 포함해 기존 집계 실행기가 계산한다.
  const grouped = /팀\s*별|부서\s*별|담당자\s*별|팀원\s*별|사람\s*별|인원\s*별/u.test(question) || (expressionSlots(question).sort && /팀|부서|담당자/u.test(question))
  if (!followup && !override && grouped && ['aggregate', 'compare', 'list', 'count'].includes(frame.intent)) {
    return done(await timing.measure('sql', () => aggregateWork(db, user, question, context)), 'execute')
  }
  if (frame.intent === 'aggregate' && !wantsRate) {
    if (frame.group_by !== 'none' || aggregateAsk.test(question.replace(asksWhichTeam, ' '))) {
      return done(await timing.measure('sql', () => aggregateWork(db, user, question, context)), 'execute')
    }
    frame.intent = [h.intent, ...h.intent.alternatives].map(x => x.label).find(label => ['list', 'count'].includes(label)) ?? 'list'
  }
  const normalized = await timing.measure('scope', () => normalizeMentionedTeam(db, followup ? stripCorrection(question) : question))
  const conditions = extractConditions(normalized, { viewerName: user.name, today })
  // 결정론 추출이 놓친 팀·담당자는 CRF span으로 보조한다(실제 존재·권한은 prepareWork가 DB로 확인).
  if (forcedTeam) conditions.team = forcedTeam
  if (!conditions.team) conditions.team = nlu.spans.find(s => s.label === 'team')?.text ?? null
  if (!conditions.person && !conditions.self) conditions.person = (await knownPeople(db)).filter(name => normalized.includes(name)).sort((a, b) => b.length - a.length)[0]
    ?? nlu.spans.find(s => s.label === 'person')?.text ?? null
  if (followup) conditions.team = renumberTeam(conditions.team ?? normalized.match(/(?:^|\s)(\d{1,2}\s*팀)(?=\s|[?!.]|$|[은는이가을를만])/u)?.[1] ?? null, context?.team)
  // "우리 회사", "회사 전체", "전사"는 회사 범위(모델이 '우리'를 우리 팀으로 읽어도 결정론 표현이 우선).
  if (!conditions.team) frame.scope = resolveWorkScope(frame.scope, normalized, override?.scope)
  const target = searchTarget(normalized, nlu, companies, conditions.exclude)
  const wantsTarget = h.has_target.label === 1 && h.has_target.p >= 0.6
  // 업체와 주제가 함께 있으면 둘 다 조건으로 쓴다("SK텔레콤 현장 지원").
  const combined = [target.company, target.keyword].filter(Boolean).join(' ') || null
  const targetText = override && 'keyword' in override ? override.keyword : forcedTarget ?? combined
  frame.target = override && 'keyword' in override ? override.keyword : forcedTarget ?? (wantsTarget || target.source === 'dictionary' || target.keyword ? targetText : null)
  const leftover = unexplainedWords(normalized, nlu, conditions, target)
  if (!followup && !forcedTarget && !(override && 'keyword' in override)) {
    const candidate = workTitleModifier(normalized, [...leftover, ...(target.keyword?.split(/\s+/u) ?? [])], conditions.words.map(contentWord).filter(Boolean))
    if (candidate && candidate !== target.keyword && (!target.keyword || candidate.includes(target.keyword))) {
      const [match] = await query(db, `SELECT TOP (1) 1 AS matched FROM ${assistantSourceRows} v
        WHERE ${visibleTo} AND v.workId IS NOT NULL AND CHARINDEX(@candidate,v.title)>0`, { ...viewerScope(user), candidate })
      if (match) {
        target.keyword = candidate
        frame.target = [target.company, candidate].filter(Boolean).join(' ')
      } else if (!frame.target) {
        return done(clarificationReply(rawQuestion, 'subject', '열람 가능한 제목에서 검색 대상을 확인하지 못했습니다. 업무 제목이나 검색 주제를 확인해 주세요.'), 'clarify')
      }
    }
  }
  const freeText = Boolean(forcedTarget) || target.source !== 'dictionary' && Boolean(frame.target)
  // 대상 신호가 이미 해석된 팀·담당자 개체로 설명되면 검색 대상을 되묻지 않는다.
  if (wantsTarget && !frame.target && !followup && !conditions.exclude && !conditions.team && !conditions.person) {
    return done(clarificationReply(rawQuestion, 'subject', '어떤 업체나 업무를 찾으시는지 업체명이나 업무 제목을 알려주세요.'), 'clarify')
  }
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
    if (!within || locked === 'open') frame.status = locked
  }
  // 결과를 바꾸는 상태 의미가 불확실하면 실행 전에 확인한다(정책 기본값이 있는 '상태 미지정'은 제외).
  // 상태 확신이 낮으면(규칙으로 확정된 상태 표현도 없으면) 실행하지 않고 후보 상태를 선택지로 묻는다.
  // 후보: 모델의 상위 상태 중 확률 0.1 이상이고 실제 조회 결과가 달라지는 것(같은 의미는 하나로 합친다).
  if (!override?.status && !followup && !wantsRate && !locked && h.status.p < thresholds.status) {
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
      if (!resolved) return done({ ...clarificationReply(rawQuestion, 'status', `어떤 상태의 업무를 찾으시나요? ${texts.join(', ')} 중에서 골라 주세요.`),
        choices: options.map((c, i) => ({ text: texts[i], override: { status: c.label } })) }, 'clarify')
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
  if (coordinated && target.companies.length > 1 && !(override && 'keyword' in override)) frame.target = target.keyword
  let filters = followup ? mergeFollowup(context, frame, conditions, user.name, removals) : workFiltersFromFrame(frame, conditions, user.name)
  if (coordinated && target.companies.length > 1 && !(override && 'keyword' in override)) filters.companies = target.companies
  if (filters.team === '우리팀' && !user.teamId) return done(clarificationReply(rawQuestion, 'team', '소속 팀이 없는 계정입니다. 어느 팀을 확인할까요?'), 'clarify')
  if (wantsRate || frame.intent === 'compare') {
    const stats = await timing.measure('sql', () => workStats(db, user, normalized, filters, frame, today))
    if (stats) return done(stats, stats.clarification ? 'clarify' : 'execute')
    if (frame.intent === 'compare') {
      const multi = await timing.measure('scope', () => decomposeQuestion(db, user, question, today))
      const answered = multi && await timing.measure('sql', () => answerParts(db, user, multi, timing, true))
      if (answered) return done(answered, 'execute')
      // 비교로 읽었지만 두 기간을 찾지 못했다. 비교가 아니라 조회를 원했을 수 있으므로 조회 방식도 선택지로 준다.
      return done({ ...clarificationReply(rawQuestion, 'period', '비교할 두 기간을 알려주세요. 예: “지난달과 이번 달 완료 업무 비교”. 비교가 아니라면 아래에서 조회 방식을 골라 주세요.'),
        choices: [{ text: '업무 목록으로 보기', override: { intent: 'list' } }, { text: '건수만 보기', override: { intent: 'count' } }] }, 'clarify')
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
  // 조건 출처: 사용자 확정(user) · AI 해석(ai) · 시스템 기본값(default) · 이전 대화 상속(inherited). 화면 칩에 표시한다.
  const sources = conditionSources(plan, { context: followup ? context : null, confirmed, defaultStatus: frame.status === 'none' && !frame.overdue && !locked && !override?.status })
  // 실행 전 확인(Plan 구조 기준): 제외 조건과 AI가 정한 상태가 함께 있거나, AI가 해석한 주요 조건이 3개 이상이면 먼저 확인한다.
  // 상태를 질문의 명시 표현(규칙 잠금)이나 사용자가 정한 경우, 후속 질문·확인 응답은 확인하지 않는다.
  // 기한 초과는 미완료를 뜻하므로 '기한 초과 + 미완료'는 조건 하나로 센다.
  const impliedOpen = plan.filters.overdue && plan.filters.status === 'open'
  // 의미가 뒤집히거나 빠질 수 있는 조건만 센다. 담당자·업체(DB 확인)와 기간(결정론 계산)은 넣지 않는다.
  const aiConditions = ['status', 'overdue', 'exclude', 'keyword', 'personal'].filter(field => sources[field] === 'ai' && !(field === 'status' && impliedOpen))
  const needsConfirm = !override && turn !== 'answer' && !followup && (((plan.filters.excludeKeywords?.length ?? 0) > 0 && sources.status === 'ai' && !locked) || aiConditions.length >= 3)
  if (needsConfirm) {
    return done({ kind: 'assignment', sources: [], unavailable: false, answer: '다음 조건으로 조회할까요? 조건이 다르면 아래 조회 조건에서 바꾼 뒤 실행해 주세요.',
      choices: [{ text: '이 조건으로 조회', edit: [{ field: 'intent', op: 'set', value: plan.intent === 'priority' ? 'list' : plan.intent }] }] }, 'confirm', { filters, plan, sources, preconfirm: true })
  }
  if (/예정|계획|잡혀/u.test(normalized) && frame.status === 'none' && !frame.overdue) notes.push(pendingNotes['scheduled-status'])
  const result = await timing.measure('sql', () => assignedWork(db, user, filters, { urgent: frame.intent === 'priority', assignees: frame.intent === 'assignee', question: normalized, today, countOnly: countOnlyOf(frame), companyOnly: Boolean(target.source === 'dictionary' && !target.keyword && !freeText), freeText }))
  const low = Math.min(h.domain.p, h.intent.p, h.scope.p, frame.status === 'none' ? 1 : h.status.p) < thresholds.confirm
  // 놓친 조건 후보: 조건으로 쓰지 못한 말 중 실제 조건이 될 수 있는 말만 남긴다(부사·서술어 같은 일반 표현은 확인 안내를 띄우지 않는다).
  const unexplained = await missedConditionWords(db, user, leftover, h.has_target, filters)
  const decision = result.clarification ? 'clarify' : low || unexplained.length ? 'confirm' : 'execute'
  // 조건 보존: 질문에서 찾았지만 실행 조건에 반영하지 못한 말은 숨기지 않고 답변 첫머리에 밝힌다.
  const appliedText = [filters.keyword, filters.exclude, filters.team, filters.name, ...(filters.companies ?? [])].filter(Boolean).join(' ').replace(/\s+/gu, '')
  const dropped = unexplained.filter(word => !appliedText.includes(word.replace(/\s+/gu, '')))
  if (dropped.length && typeof result.answer === 'string' && !result.clarification) {
    result.answer = `‘${dropped.slice(0, 3).join('’, ‘')}’은(는) 조회 조건으로 확인하지 못해 적용하지 않았습니다.\n${result.answer}`
  }
  return done(result, decision, { filters, unexplained, countOnly: countOnlyOf(frame), plan, sources })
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
  const applied = [filters?.keyword, filters?.exclude, filters?.team, filters?.name, ...(filters?.companies ?? [])].filter(Boolean).join(' ').replace(/\s+/gu, '')
  const left = words.filter(word => !applied.includes(word.replace(/\s+/gu, '')))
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
  for (const edit of edits.filter(e => e.field === 'company' && e.op !== 'remove')) {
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
  stats: '업무 통계', compare: '기간 비교', report: '자동 보고서', briefing: '업무 브리핑', priority: '업무 우선순위',
  workload: '업무량 분석', risk: '지연 위험', schedule: '스마트 일정', meetings: '회의 요약', assign: '업무 배정 참고',
}
const runScopes = ['self', 'my_team', 'team', 'company']
const runStatuses = ['all', 'open', 'done', 'progress', 'waiting']
const runGroups = ['none', 'team', 'person', 'status']
function runParams(feature, raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const pick = (key, values, fallback) => p[key] == null ? fallback : values.includes(p[key]) ? p[key] : validate(`params.${key}`)
  const textOf = (key, max) => p[key] == null || p[key] === '' ? null : text(p[key], `params.${key}`, max)
  const scope = pick('scope', runScopes, feature === 'priority' || feature === 'schedule' ? 'self' : 'my_team')
  const team = scope === 'team' ? textOf('team', 60) ?? validate('params.team') : null
  return {
    scope, team,
    period: pick('period', periodKeys, null), periodB: pick('periodB', periodKeys, null),
    status: pick('status', runStatuses, feature === 'compare' ? 'done' : 'all'), groupBy: pick('groupBy', runGroups, 'none'),
    metric: pick('metric', ['count', 'completionRate'], 'count'), unit: pick('unit', ['day', 'week', 'month'], 'week'),
    kind: pick('kind', ['morning', 'evening'], 'morning'), horizon: pick('horizon', ['today', 'week'], 'today'), week: pick('week', ['this', 'next'], 'this'),
    company: textOf('company', 80),
  }
}
const runTarget = p => p.scope === 'self' ? { kind: 'self' } : p.scope === 'company' ? { kind: 'company' } : { kind: 'team', teamName: p.scope === 'team' ? p.team : '우리팀' }

// 통계·비교의 업무 범위: 자연어 경로와 같은 prepareWork(팀 확인·권한)·workFilter(열람 조건)를 쓴다.
async function runWorkScope(db, user, p, extra = {}) {
  const filters = { ...defaultScope, team: p.scope === 'company' ? companyWorkScope : p.scope === 'my_team' ? '우리팀' : p.scope === 'team' ? p.team : null, ...extra }
  if (p.scope === 'self') return { filters, entities: { person: { id: user.id, name: user.name } } }
  return prepareWork(db, user, filters, '', false)
}
const statusCountSql = `COUNT(*) AS total, SUM(CASE WHEN v.workStatus='DONE' THEN 1 ELSE 0 END) AS done,
  SUM(CASE WHEN v.workStatus='IN_PROGRESS' THEN 1 ELSE 0 END) AS progress, SUM(CASE WHEN v.workStatus='WAITING' THEN 1 ELSE 0 END) AS waiting`
async function runStats(db, user, p, today) {
  const rate = p.metric === 'completionRate'
  const prepared = await runWorkScope(db, user, p, { period: p.period, status: rate ? 'all' : p.status, dateField: p.period ? (rate ? 'due' : 'overlap') : 'overlap' })
  if (prepared.reply) return prepared.reply
  const { sql, params, criteria } = workFilter(user, prepared.filters, today, { entities: prepared.entities, ...(rate && { ignoreStatus: true }) })
  const label = { team: 'v.context', person: 'v.assigneeName', status: 'v.workStatus' }[p.groupBy]
  const rows = await query(db, `SELECT ${label ? `${label} AS label,` : ''}${statusCountSql} FROM ${assistantSourceRows} v WHERE ${sql}${label ? ` GROUP BY ${label} ORDER BY total DESC, label` : ''}`, params)
  if (!rows.every(r => validCount(r.total))) return inconsistentSql('stats', criteria)
  const pctOf = r => r.total ? `${Math.round(r.done / r.total * 100)}% (${r.done}/${r.total}건)` : '대상 없음'
  const describe = r => rate ? pctOf(r) : `${r.total}건 (완료 ${r.done ?? 0} · 진행 중 ${r.progress ?? 0} · 대기 ${r.waiting ?? 0})`
  const statusName = { DONE: '완료', IN_PROGRESS: '진행 중', WAITING: '대기' }
  const scopeText = criteria.slice(0, 1).join('') || '열람 가능한 업무'
  const lines = label
    ? [`${rate ? '완료율' : '업무 건수'} — ${{ team: '팀별', person: '담당자별', status: '상태별' }[p.groupBy]}`, ...rows.map(r => `· ${p.groupBy === 'status' ? statusName[r.label] ?? r.label : r.label ?? '-'}: ${describe(r)}`)]
    : [`${rate ? '완료율' : '업무 건수'}: ${describe(rows[0] ?? { total: 0 })}`]
  if (!rows.length || (rows.length === 1 && !rows[0].total)) lines.push('· 조건에 맞는 업무가 없습니다.')
  return { kind: 'stats', sources: [], unavailable: false, answer: lines.join('\n'), context: prepared.filters,
    criteria: [...criteria.filter(Boolean), rate ? '완료율 = 완료 / 전체(마감일 기준 기간)' : '건수는 열람 가능한 업무 기준'].filter((x, i, a) => a.indexOf(x) === i), _scope: scopeText }
}
async function runCompare(db, user, p, today) {
  if (!p.period || !p.periodB || p.period === p.periodB) return { kind: 'clarification', sources: [], unavailable: false, answer: '비교할 두 기간을 서로 다르게 선택해 주세요.' }
  const dateField = p.status === 'done' ? 'completed' : 'overlap'
  const counts = []
  for (const period of [p.period, p.periodB]) {
    const prepared = await runWorkScope(db, user, p, { period, status: p.status, dateField })
    if (prepared.reply) return prepared.reply
    const { sql, params, criteria } = workFilter(user, prepared.filters, today, { entities: prepared.entities })
    const [row] = await query(db, `SELECT COUNT(*) AS n FROM ${assistantSourceRows} v WHERE ${sql}`, params)
    if (!validCount(row?.n)) return inconsistentSql('stats', criteria)
    counts.push({ period, n: row.n, criteria })
  }
  const [a, b] = counts, diff = b.n - a.n
  return { kind: 'stats', sources: [], unavailable: false,
    answer: `${workStatusLabel(p.status)} 업무 비교(${dateFields[dateField]} 기준): ${periodLabel(a.period)} ${a.n}건 → ${periodLabel(b.period)} ${b.n}건, ${diff === 0 ? '변화 없음' : `${Math.abs(diff)}건 ${diff > 0 ? '증가' : '감소'}${a.n ? ` (${Math.round(Math.abs(diff) / a.n * 1000) / 10}%)` : ''}`}`,
    criteria: [...new Set([...a.criteria.filter(c => !c.includes('(')), `${dateFields[dateField]} 기준`])] }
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
  const input = await body(request, ['feature', 'params'])
  if (!Object.hasOwn(runFeatures, input.feature)) validate('feature')
  const feature = input.feature
  const p = runParams(feature, input.params)
  // 소속 팀이 없는 계정의 '우리 팀'은 회사 관리자면 회사 전체, 아니면 본인 업무로 본다(조건 칩·결과의 범위 표시로 드러난다).
  if (p.scope === 'my_team' && !user.teamId) p.scope = canViewAll(user) ? 'company' : 'self'
  // 범위 판단은 자연어 경로와 같은 accessDecision(회사 전체 = 관리자). 세부 열람 조건은 각 실행기가 다시 적용한다.
  const access = accessDecision(user, { scope: p.scope === 'company' ? 'company' : null })
  const run = async () => {
    if (access.decision === 'deny') return { kind: 'assignment', answer: access.answer, sources: [], unavailable: false }
    const target = runTarget(p)
    if (feature === 'stats') return runStats(db, user, p, today)
    if (feature === 'compare') return runCompare(db, user, p, today)
    if (feature === 'report') return generatedReport(db, user, { period: p.unit, range: reportRange(p, today), target, today })
    if (feature === 'briefing') return briefing(db, user, { kind: p.kind, today })
    if (feature === 'priority') return workPlan(db, user, { horizon: p.horizon, today })
    if (feature === 'workload') return workload(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, today })
    if (feature === 'risk') return delayRisk(db, user, { target, today })
    if (feature === 'schedule') return weekSchedule(db, user, { target, week: p.week, today })
    if (feature === 'meetings') return meetingDigest(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, range: p.period ? workPeriod(p.period, today) : null, today })
    return assignCandidates(db, user, { target: target.kind === 'self' ? { kind: 'team', teamName: '우리팀' } : target, company: p.company, today })
  }
  const { _scope, ...result } = await timing.measure('sql', run)
  // 직접 실행은 사용자가 고른 기능·조건이 실행 기준이다. 화면은 같은 조건으로 다시 실행하거나 바꿀 수 있다.
  const payload = { ...result, run: { feature, title: runFeatures[feature], params: p } }
  delete payload.clarification
  const response = timing.finish(Response.json(payload), 'structured', result.kind === 'clarification' ? 'clarify' : access.decision === 'deny' ? 'permission' : 'answered')
  response.headers.set('X-Assistant-Engine', 'direct')
  recordQuery(db, user, `[기능] ${runFeatures[feature]}`, response, performance.now() - began)
  return response
}

export async function assistantFeedback(db, request, user) {
  const input = await body(request, ['traceId', 'rating', 'field', 'comment'])
  const { status, body: payload } = await recordFeedback(user, input)
  return Response.json(payload, { status })
}

// 모든 응답(학습 NLU·기존 경로·확인 질문·오류)은 공통 응답 계약을 거쳐 나간다(assistant-contract.mjs).
export async function assistant(db, request, user) {
  const response = await assistantRoute(db, request, user)
  return enforceContract(response, issues => console.warn('assistant contract', JSON.stringify(issues)))
}

async function assistantRoute(db, request, user) {
  const input = await body(request, ['question', 'context', 'references', 'clarification', 'workCursor', 'override', 'plan', 'edit', 'origin'])
  const cursor = input.workCursor
  if (cursor != null && (!Number.isSafeInteger(cursor.offset) || cursor.offset < workPageSize
    || cursor.offset % workPageSize !== 0 || typeof cursor.snapshot !== 'string' || !/^[a-f0-9]{64}$/u.test(cursor.snapshot))) validate('workCursor')
  const question = text(input.question, 'question', 500, true)
  if (input.origin != null && !(typeof input.origin === 'string' && /^[0-9a-f-]{36}$/u.test(input.origin))) validate('origin')
  // 조건 칩 직접 수정: 질문을 다시 해석하지 않고 수정된 Query Plan을 검증해 실행한다(엔진과 무관).
  if (input.plan != null) return editedPlanAnswer(db, user, input, question, cursor)
  const clarification = validateClarification(input.clarification)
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
  if (engine === 'trained') {
    const timing = diagnostics()
    const routed = await trainedAnswer(db, request, user, input, question, clarification, timing)
    if (routed) {
      const { traceId, nlu, frame, decision, result, llm = [], notes = [], filters = null, unexplained = [], countOnly = false, outcome = null, plan = null, suggestions = [], signal = null, confirmed = [], sources = {}, preconfirm = false } = routed
      if (result.clarification && clarification && result.clarification.field === clarification.field) {
        delete result.clarification
        result.kind = 'help'
        result.answer = `같은 확인을 반복하지 않겠습니다. 입력하신 내용으로는 ${{ team: '팀', period: '기간', status: '상태', subject: '찾을 대상', intent: '조회 종류' }[clarification.field] ?? '조건'}을 확인하지 못했습니다. 조건을 한 문장으로 다시 질문해 주세요. 예: “솔루션개발 2팀 이번 달 완료 업무 몇 건이야?”`
      }
      // 실행 Plan이 있으면 조건은 Plan의 조건 칩으로 보여주고, 해석 칩에는 대상·요청(다시 해석이 필요한 항목)만 둔다.
      const view = interpretation(frame, nlu, plan ? null : filters, seoulToday(), { unexplained, decision, notes, suggestions })
      const decorated = { ...result, interpretation: { traceId, modelVersion: nlu.modelVersion, ...view },
        ...(plan && !result.clarification && { plan, conditions: planView(plan, sources) }),
        ...(decision === 'confirm' && !preconfirm && result.answer && { answer: '다음과 같이 이해하고 조회했습니다. 다르면 아래 해석에서 바꿔 주세요.\n' + result.answer }) }
      // 모드·결과 헤더는 기존 계약(structured/chat/help, answered/clarify)을 유지하고, 신규 판정은 별도 헤더로 보낸다.
      const mode = frame.domain === 'chat' ? (frame.intent === 'help' ? 'help' : 'chat') : decision === 'clarify' ? 'context' : 'structured'
      const response = timing.finish(decorated.workList ? workPage(decorated, input.workCursor, countOnly)
        : input.workCursor ? staleWorkPage() : Response.json(decorated), mode, outcome ?? (decision === 'clarify' ? 'clarify' : result.unavailable ? 'unavailable' : 'answered'))
      response.headers.set('X-Assistant-Engine', `trained;${nlu.modelVersion}`)
      response.headers.set('X-Assistant-Decision', decision)
      // 처음 질문과의 연결(확정 후보의 짝)은 사용자 확정 행동이 있을 때만 이어 간다. 조건만 더한 후속 질문은 새 기준이 된다.
      void logTrace({ traceId, sources, origin: signal ? input.origin : null, ...(plan && !cursor && signal && { signal, plan, confirmed, planFields: planFields(plan) }), engine, modelVersion: nlu.modelVersion, embed: nlu.embedStatus, question: mask(question, [user.name, ...nlu.spans.filter(s => s.label === 'person').map(s => s.text)]),
        frame: { ...frame, target: frame.target ? '<target>' : null }, heads: Object.fromEntries(Object.entries(nlu.heads).map(([k, v]) => [k, [v.label, +v.p.toFixed(3)]])),
        decision, verified: frame.verified ?? null, llm, unexplained: unexplained.length, timings: { ...nlu.timings, total: Math.round(performance.now() - began) },
        status: response.status, sources: (await response.clone().json().catch(() => ({}))).workSummary?.total ?? null }, user)
      if (!cursor) recordQuery(db, user, question, response, performance.now() - began)
      return response
    }
  }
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
    const note = canViewAll(user) ? '현재 계정은 관리자 권한이 있어 모든 팀의 업무·회의를 읽기 전용으로 볼 수 있습니다.'
      : '현재 계정은 소속 팀과 본인 개인 업무·회의만 볼 수 있습니다. 다른 팀 업무는 관리자만 볼 수 있습니다.'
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
      return structured({ sources: [], answer, unavailable: false, context: context ?? undefined }, 'reference', 'clarify')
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
