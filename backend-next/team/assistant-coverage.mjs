// 요청 충족 검사: 수치 검산(실행 결과 대 독립 SQL)과 별개로, 답이 질문이 요구한 ‘형태’를 갖췄는지 대조한다.
// 원칙: 특정 표현 목록을 늘리지 않는다. 질문에서 필요한 결과 형태(담당자별·전달용 문장·원인·예측·소요 시간)를 뽑고,
// 실제 응답이 그 형태를 갖췄는지 응답 자체로 확인한다. 갖추지 못했으면 확정 답처럼 내보내지 않고 빠진 부분을 밝힌다.

const sentences = text => String(text ?? '').split(/[.?!\n]+/u).map(s => s.trim()).filter(Boolean)
const personTarget = /누가|누구|(?:어떤|어느)\s*(?:사람|직원|팀원|구성원|담당자)|(?:직원|팀원|구성원|담당자|사람)\s*(?:중|가운데)|(?:팀원|담당자|사람|직원|구성원)\s*별|(?:가장|제일)[^.?!]{0,12}(?:사람|직원|팀원|구성원|담당자)/u
const rankCue = /가장|제일|최고로|최저로|순위|1등|꼴찌|(?:팀원|담당자|사람|직원|구성원)\s*별|씩/u
const personNoun = /사람|직원|팀원|구성원|담당자|누구|누가/u
// 업무 기록으로 셀 수 있는 양(건수·상태·기한). ‘좋다·잘한다·높다’처럼 평가를 뜻하는 말은 넣지 않는다:
// 여기 없는 기준으로 사람을 줄 세우는 질문은 업무 기록으로 판단할 수 없는 평가로 본다.
const measurable = /많|적[게은어었다]|몇|건수|\d+\s*건|개수|밀[린려리렸]|지연|기한|마감|늦[게은어었]|완료|끝[냈낸내났]|마[친쳤]|마무리|처리[한했]|미완료|진행|대기|착수|업무량|바[쁘빠쁜빴]|쏠[린려렸]|몰[린려렸]|떠[안맡]|맡[은고았]|들고/u
const doneMeasure = /완료|끝[냈낸내났]|마[친쳤]|마무리|처리[한했]/u

// 사람을 기준으로 줄 세우거나 나누는 질문인지, 무엇을 기준으로 하는지 판단한다.
// 반환: null | { kind: 'evaluative', phrase } | { kind: 'measure', done }
export function personRanking(question) {
  for (const sentence of sentences(question)) {
    if (!personTarget.test(sentence)) continue
    const cue = rankCue.exec(sentence)
    if (!cue) continue
    const after = sentence.slice(cue.index + cue[0].length, cue.index + cue[0].length + 16)
    const stop = after.search(personNoun)
    const tail = stop >= 0 ? after.slice(0, stop) : after
    const head = sentence.slice(Math.max(0, cue.index - 8), cue.index)
    const scope = `${head}${cue[0]}${tail}`
    if (!measurable.test(scope)) return { kind: 'evaluative', phrase: `${cue[0]}${tail}`.trim().replace(/\s+/gu, ' ') }
    return { kind: 'measure', done: doneMeasure.test(scope) }
  }
  return null
}

// 결과에 담당자 정보를 함께 달라는 요청(“담당자도 같이”, “누가 맡았는지도”). 목록의 각 항목에 담당자가 있어야 한다.
export const asksAssignee = text => /담당자\s*(?:도|랑|와|하고|까지|이름|정보)|누가\s*(?:맡|담당)[^.?!]{0,8}(?:도|까지|같이|함께)/u.test(String(text ?? ''))
const draftCue = /(?:전달|공유|보고(?=할|드릴|하기|해야|용)|보낼|보내|올릴|붙여\s*넣)[^.?!]{0,12}(?:수\s*있게|용으로|용|하게)|보고문|(?:문장|메시지|메일|글|문서)\s*(?:로|으로)\s*(?:써|작성|정리)|작성해\s*(?:줘|주세요|줄래)|써\s*(?:줘|주세요|줄래)/u
const causeCue = /왜|원인|이유|사유/u
const forecastCue = /예측|전망|(?:늘어|줄어|증가|감소)[날할]지|(?:늘어|줄어)날까/u
const effortCue = /몇\s*시간|시간이?\s*(?:얼마나|몇)|(?:얼마나|며칠)\s*걸|소요\s*시간|공수|작업\s*시간|투입\s*시간/u

// 질문이 요구하는 결과 형태. label은 사용자에게 그대로 보이는 말이다.
export function requiredOutputs(question) {
  const text = String(question ?? '')
  const out = []
  const person = personRanking(text)
  if (person?.kind === 'measure') out.push({ shape: 'byPerson', done: person.done, label: person.done ? '담당자별 완료 건수' : '담당자별 비교',
    hint: person.done ? '“우리 팀 담당자별 지난달 완료 건수 알려줘”처럼 물어보시면 담당자별로 셉니다.' : '“우리 팀 담당자별 업무량 알려줘”처럼 물어보시면 담당자별로 셉니다.' })
  if (asksAssignee(text) && !person) out.push({ shape: 'assignee', label: '담당자', hint: '“담당자별로 보여줘”처럼 물어보시면 담당자를 함께 표시합니다.' })
  if (draftCue.test(text)) out.push({ shape: 'draft', label: '전달용 문장', hint: '전달용 문장은 “이번 주 우리 팀 주간 보고서 써줘”처럼 요청하시면 보고서 형식으로 만들어 드립니다.' })
  if (causeCue.test(text)) out.push({ shape: 'cause', label: '원인', hint: '업무 기록에는 지연·문제의 사유가 남아 있지 않아 원인은 확인할 수 없습니다.' })
  if (forecastCue.test(text)) out.push({ shape: 'forecast', label: '앞으로의 예측', hint: '등록된 업무 기록만 보여 드리며, 앞으로의 변화는 예측하지 않습니다.' })
  if (effortCue.test(text)) out.push({ shape: 'effort', label: '소요 시간', hint: '업무 기록에는 실제 작업 시간이 없어 시간은 계산할 수 없습니다.' })
  // 업무와 회의록을 한 문장에 함께 요청(H01 유형): 두 쪽이 모두 처리돼야 한다(2026-12-02, 4단계 전 차단).
  if (compoundWorkAndMeeting(text)) {
    out.push({ shape: 'workPart', label: '업무 건수·목록', hint: '업무와 회의록을 따로 물어보시면 각각 정확히 답합니다.' })
    out.push({ shape: 'meetingPart', label: '회의록 건수·목록', hint: '업무와 회의록을 따로 물어보시면 각각 정확히 답합니다.' })
  }
  return out
}

// 업무 쪽 말과 회의록 쪽 말이 접속어로 함께 나온 문장. ‘결재 대기’의 대기는 업무 상태가 아니므로 업무 쪽 말에 넣지 않는다.
const workPartCue = /업무|할\s*일|해야\s*할\s*일|미\s*완료|마감/u
const meetingPartCue = /회의록|회의|미팅|결재/u
const joinCue = /(?:랑|이랑|하고|그리고|및|와|과|,)\s|둘\s*다|각각|함께|같이/u
export const compoundWorkAndMeeting = text => workPartCue.test(text) && meetingPartCue.test(text) && joinCue.test(text)
const workTools = ['work', 'multi', 'briefing', 'risk', 'workload', 'schedule', 'stats', 'priority']
const meetingTools = ['meetings', 'meetingSearch', 'approvals', 'multi', 'briefing', 'meeting_count']

// 응답이 실제로 담당자별로 나뉘어 있는가(응답 자체로 확인).
function perPerson(payload) {
  const columns = payload.display?.table?.columns ?? payload.display?.columns ?? []
  return /^담당자별/u.test(String(payload.answer ?? '').trim()) || (Array.isArray(columns) && columns.includes('담당자'))
}

function satisfied(need, payload, tool) {
  if (need.shape === 'byPerson') {
    if (need.done) return perPerson(payload) && /완료/u.test(String(payload.answer ?? '').split('\n')[0])
    return tool === 'workload' || perPerson(payload)
  }
  if (need.shape === 'assignee') return tool === 'workload' || perPerson(payload) || /^· .+ · .+ \(\d+건\)/mu.test(String(payload.answer ?? ''))
  if (need.shape === 'draft') return tool === 'report'
  if (need.shape === 'workPart') return workTools.includes(tool)
  if (need.shape === 'meetingPart') return meetingTools.includes(tool)
  // 원인·예측·소요 시간은 제공하는 기능이 없다(지연 위험은 현재 상태 기준이라 예측으로 보지 않는다).
  return false
}

// 데이터를 보여 주는 확정 답에만 적용한다(확인 질문·안내·권한 거절·오류는 이미 확정 답이 아니다).
export function executedTool(payload) {
  return payload.run?.feature ?? payload.agent?.tool ?? (payload.workSummary || payload.workList || payload.plan ? 'work'
    : { stats: 'stats', approval: 'approvals', meeting: 'meetingSearch', weeklyReport: 'report', reports: 'report' }[payload.kind] ?? null)
}

// ignore: 이미 다른 경로가 처리한 형태(순차 하위 요청의 ‘가장 … 담당자’는 담당자별 비교 요청이 아니라 첫 하위 요청이다).
export function coverageOf(question, payload, { ignore = [] } = {}) {
  if (!payload || typeof payload !== 'object' || typeof payload.answer !== 'string' || payload.unavailable) return null
  if (['clarification', 'help', 'chat', 'org'].includes(payload.kind) || payload.clarification) return null
  // 실행 없이 확인만 묻는 응답(“…보여 드릴까요?”)은 제외한다. 자동 복구 뒤 대안 선택지(state)가 붙은 실행 결과는 검사한다.
  if (payload.agent?.state && !payload.workSummary && !(payload.run && payload.run.executed !== false)) return null
  if (['CLARIFY', 'DENIED', 'UNSUPPORTED', 'ERROR'].includes(payload.agent?.status)) return null
  const tool = executedTool(payload)
  if (!tool) return null
  const needs = requiredOutputs(question).filter(need => !ignore.includes(need.shape))
  if (!needs.length) return null
  const missing = needs.filter(need => !satisfied(need, payload, tool))
  return missing.length ? { status: 'unmet', missing: missing.map(need => need.label), hints: missing.map(need => need.hint) } : { status: 'met', missing: [] }
}

// 응답에 요청 충족 결과를 붙인다. 빠진 형태가 있으면 답 끝에 밝히고, 수치 검산 표시는 ‘수치’에 한정됨을 표시한다.
export function applyCoverage(question, payload, options = {}) {
  const coverage = coverageOf(question, payload, options)
  if (!coverage) return payload
  if (coverage.status === 'met') return { ...payload, coverage: { status: 'met', missing: [] } }
  const last = coverage.missing.at(-1)
  const code = last.charCodeAt(last.length - 1) - 0xac00
  const topic = code >= 0 && code <= 11171 && code % 28 ? '은' : '는'
  // 일부만 처리한 답에 기간 조건이 붙어 있으면, 그 기간을 어느 요청에 적용했는지 밝힌다(“지난주”가 회의록에만 걸리는지 확인하지 못함).
  const period = payload.plan?.filters?.period
  const periodNote = period && coverage.missing.some(label => /회의록|업무/u.test(label))
    ? ` 이번 답의 수치에는 기간 ${period.start ?? ''} ~ ${period.end ?? ''}을(를) 적용했습니다. 이 기간이 다른 요청에만 해당한다면 따로 물어봐 주세요.` : ''
  const notice = `※ 요청하신 내용 중 ${coverage.missing.map(label => `‘${label}’`).join('·')}${topic} 이 답에 포함하지 못했습니다. ${[...new Set(coverage.hints)].join(' ')}${periodNote}`
  // 요청의 일부만 처리한 답에는 확답 표시를 붙이지 않는다(수치가 맞아도 ‘일부 정보 확인’).
  const verification = payload.verification && ['verified', 'repaired', 'counted'].includes(payload.verification.status)
    ? { ...payload.verification, status: 'partial', note: `요청 일부(${coverage.missing.join('·')})를 처리하지 못했습니다. 처리한 부분의 수치만 독립 조회와 대조했습니다.` } : payload.verification
  return { ...payload, answer: `${payload.answer}\n${notice}`,
    ...(payload.display?.summary && { display: { ...payload.display, summary: `${payload.display.summary}\n${notice}` } }),
    ...(verification && { verification }),
    coverage: { status: 'unmet', missing: coverage.missing } }
}

// 업무 기록으로 셀 수 없는 기준으로 사람을 평가하는 질문에 대한 안내(조회하지 않는다).
export function evaluativeAnswer(phrase) {
  return `업무 기록으로는 ‘${phrase}’처럼 직원 개인을 평가하는 판단을 할 수 없습니다. 기록에는 업무 건수·상태·기한만 있고 난이도나 노력은 없기 때문입니다. `
    + '대신 담당자별 미완료·기한 초과 건수(“우리 팀 담당자별 업무량”)나 담당자별 완료 건수(“담당자별 지난달 완료 건수”)는 확인할 수 있어요.'
}
