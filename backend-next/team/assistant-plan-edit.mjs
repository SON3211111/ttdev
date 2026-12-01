// 사용자가 조건 칩에서 바꾼 내용을 실행된 업무 Query Plan에 직접 적용한다(질문을 다시 해석하지 않는다).
// 결과 Plan은 validateQueryPlan으로 다시 검증하고, 실행은 기존 업무 실행기(assignedWork)가 맡는다.
// 권한은 여기서 판단하지 않는다. 범위 판단(accessDecision)과 SQL 열람 조건이 매 요청 다시 확인한다.
import { QueryPlanError, validateQueryPlan } from './assistant-query-plan.mjs'
import { periodLabel, workPeriod } from './assistant-work-query.mjs'
import { describeStatus, statusKeyOf } from './assistant-frame.mjs'

export const periodKeys = ['today', 'tomorrow', 'yesterday', 'thisWeek', 'nextWeek', 'lastWeek', 'thisMonth', 'nextMonth', 'lastMonth']
const compoundStates = { 'done+progress': ['done', 'progress'], 'done+waiting': ['done', 'waiting'] }
const statusValues = ['open', 'progress', 'waiting', 'done', 'all', ...Object.keys(compoundStates)]
const dateFieldText = { overlap: '업무 기간', due: '마감일', start: '시작일', completed: '완료일' }
const intentValues = { list: '목록', count: '건수' }
const intentText = { ...intentValues, priority: '우선순위' }
const editFields = ['intent', 'scope', 'person', 'company', 'excludeCompany', 'exclude', 'keyword', 'status', 'overdue', 'period', 'dateField', 'personal']
const ops = ['set', 'add', 'remove']

// 요청 본문의 편집 목록 형식만 검사한다. 값의 허용 여부는 적용 뒤 Query Plan 검증이 판단한다.
export function validatePlanEdits(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new QueryPlanError('edit', 'expected 1 to 5 edits')
  return value.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new QueryPlanError(`edit[${i}]`, 'expected object')
    if (!editFields.includes(item.field) || !ops.includes(item.op)) throw new QueryPlanError(`edit[${i}]`, 'invalid field or op')
    const v = item.value
    if (item.op !== 'remove' && !(typeof v === 'string' && v.trim() && v.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(v))) throw new QueryPlanError(`edit[${i}].value`, 'invalid value')
    return { field: item.field, op: item.op, value: typeof v === 'string' ? v.trim() : null }
  })
}

function periodOf(key, field, today) {
  const range = workPeriod(key, today)
  if (!range) throw new QueryPlanError('filters.period', 'invalid period')
  return { start: range[0], end: range[1], field, key }
}

// 편집 결과 Plan. 상대 기간(이번 주 등)은 오늘 기준으로 다시 계산한다.
export function applyPlanEdits(input, edits, today) {
  const plan = structuredClone(validateQueryPlan(input))
  if (plan.domain !== 'work') throw new QueryPlanError('domain', 'only work plans can be edited')
  const f = plan.filters
  for (const { field, op, value } of edits) {
    const remove = op === 'remove'
    if (field === 'intent') {
      if (!Object.hasOwn(intentValues, value)) throw new QueryPlanError('intent', 'invalid value')
      plan.intent = value
      plan.sort = null
    } else if (field === 'scope') {
      if (remove || value === 'authorized') { plan.scope = 'authorized'; f.team = null }
      else if (value === 'company') { plan.scope = 'company'; f.team = null }
      else if (value === 'my_team') { plan.scope = 'team'; f.team = '우리팀' }
      else { plan.scope = 'team'; f.team = value }
    } else if (field === 'person') f.person = remove ? null : value
    else if (field === 'company') {
      const list = (f.companies ?? []).filter(name => name !== value)
      f.companies = remove ? list : [...list, value]
    } else if (field === 'excludeCompany') {
      const list = f.excludeCompanies.filter(name => name !== value)
      f.excludeCompanies = remove ? list : [...list, value]
    } else if (field === 'exclude') f.excludeKeywords = remove ? [] : [value]
    else if (field === 'keyword') f.keyword = remove ? null : value
    else if (field === 'status') {
      if (remove || !statusValues.includes(value)) throw new QueryPlanError('filters.status', 'invalid value')
      f.status = compoundStates[value] ? { include: compoundStates[value] } : value
    } else if (field === 'overdue') f.overdue = !remove
    else if (field === 'period') {
      if (!remove && !periodKeys.includes(value)) throw new QueryPlanError('filters.period', 'invalid value')
      f.period = remove ? null : periodOf(value, f.period?.field ?? 'overlap', today)
    } else if (field === 'dateField') {
      if (!f.period || remove || !Object.hasOwn(dateFieldText, value)) throw new QueryPlanError('filters.period.field', 'invalid value')
      f.period = { ...f.period, field: value }
    } else if (field === 'personal') {
      if (remove) delete f.personal
      else f.personal = 'only'
    }
  }
  if (f.period?.key && periodKeys.includes(f.period.key)) f.period = periodOf(f.period.key, f.period.field, today)
  if (!f.companies?.length) delete f.companies
  return validateQueryPlan(plan)
}

const statusLabel = status => typeof status === 'object' && status ? describeStatus(statusKeyOf(status.include) ?? 'all') : describeStatus(status ?? 'open')

// 화면의 조건 칩. 화면은 이 목록을 그대로 그리고, 바꾼 값은 edit 형식으로 다시 보낸다.
export function planView(plan, sources = {}) {
  const f = plan.filters
  const items = []
  items.push({ field: 'intent', label: '요청', text: intentText[plan.intent] ?? plan.intent, value: plan.intent,
    options: Object.entries(intentValues).map(([value, text]) => ({ value, text })) })
  const scopeText = plan.scope === 'company' ? '회사 전체' : plan.scope === 'team' ? (f.team === '우리팀' ? '우리 팀' : f.team) : '열람 가능한 전체'
  items.push({ field: 'scope', label: '범위', text: scopeText, value: plan.scope === 'team' ? f.team : plan.scope, removable: plan.scope !== 'authorized',
    options: [['company', '회사 전체'], ['my_team', '우리 팀'], ['authorized', '열람 가능한 전체']].map(([value, text]) => ({ value, text })), input: '팀 이름' })
  if (f.person) items.push({ field: 'person', label: '담당', text: f.person, value: f.person, removable: true, input: '담당자 이름' })
  for (const name of f.companies ?? []) items.push({ field: 'company', label: '업체', text: name, value: name, removable: true })
  for (const name of f.excludeCompanies) items.push({ field: 'excludeCompany', label: '제외 업체', text: name, value: name, removable: true })
  if (f.excludeKeywords?.length) items.push({ field: 'exclude', label: '제외', text: `${f.excludeKeywords[0]} 제외`, value: f.excludeKeywords[0], removable: true, input: '제외할 업체·단어' })
  if (f.keyword) items.push({ field: 'keyword', label: '검색어', text: f.keyword, value: f.keyword, removable: true, input: '업무 제목·메모 검색어' })
  items.push({ field: 'status', label: '상태', text: f.status == null ? '선택 필요' : statusLabel(f.status), value: typeof f.status === 'string' ? f.status : null,
    options: statusValues.map(value => ({ value, text: describeStatus(value) })) })
  if (f.overdue) items.push({ field: 'overdue', label: '기한', text: '기한 초과만', value: 'true', removable: true })
  if (f.notOverdue) items.push({ field: 'notOverdue', label: '기한', text: '마감 전(오늘 포함)만', value: 'true' })
  if (f.period) {
    items.push({ field: 'period', label: '기간', text: `${periodLabel(f.period.key ?? '') ?? '지정 기간'} (${f.period.start} ~ ${f.period.end})`, value: f.period.key ?? null, removable: true,
      options: periodKeys.map(value => ({ value, text: periodLabel(value) })) })
    items.push({ field: 'dateField', label: '날짜 기준', text: dateFieldText[f.period.field] ?? f.period.field, value: f.period.field,
      options: Object.entries(dateFieldText).map(([value, text]) => ({ value, text })) })
  }
  if (f.personal === 'only') items.push({ field: 'personal', label: '구분', text: '개인 업무만', value: 'only', removable: true })
  const addable = [
    { field: 'company', label: '업체 추가', input: '업체 이름' },
    { field: 'excludeCompany', label: '제외 업체', input: '제외할 업체 이름' },
    !f.excludeKeywords?.length && { field: 'exclude', label: '제외 조건', input: '제외할 업체·단어' },
    !f.keyword && { field: 'keyword', label: '검색어', input: '업무 제목·메모 검색어' },
    !f.person && { field: 'person', label: '담당자', input: '담당자 이름' },
    !f.period && { field: 'period', label: '기간', options: periodKeys.map(value => ({ value, text: periodLabel(value) })) },
    !f.overdue && { field: 'overdue', label: '기한 초과만', value: 'true' },
    f.personal !== 'only' && { field: 'personal', label: '개인 업무만', value: 'only' },
  ].filter(Boolean)
  // 조건 출처(user·ai·default·inherited). 날짜 기준은 기간과 같은 출처, 업체 칩은 업체 조건의 출처.
  for (const item of items) item.source = sources[item.field === 'dateField' ? 'period' : item.field] ?? 'ai'
  return { items, addable }
}

// 확정 후보 기록용: 사용자가 직접 정한 조건과 시스템이 추론한 조건을 구분한다.
const editFieldOfPlan = { intent: 'intent', scope: 'scope', person: 'person', companies: 'company', excludeCompanies: 'excludeCompany', excludeKeywords: 'exclude', keyword: 'keyword', status: 'status', overdue: 'overdue', period: 'period', personal: 'personal' }
export function planFields(plan) {
  const f = plan.filters
  return Object.entries(editFieldOfPlan).filter(([key]) => key === 'intent' || key === 'scope' || key === 'status'
    || (Array.isArray(f[key]) ? f[key].length : f[key] != null && f[key] !== false)).map(([, field]) => field)
}
