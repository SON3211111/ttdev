// 정답 비교 공통 규칙(2026-12-04): 교차 정답 비교(compare-round.mjs)와 모델 채점(score-v2.mjs)이 같은 규칙을 쓴다.
// 요청은 기본값을 채우고, 우리 팀 이름·보고 내용의 output 같은 표기 차이를 지우고, 기간은 실제 날짜 범위(range = '시작~끝')로 바꿔 비교한다.
import { periodOf } from '../../../../../backend-next/team/assistant-llm-path.mjs'

export const TODAY = '2026-12-04'
export const OWN_TEAM = '평가검증팀'
export const D = { output: 'list', period: 'none', days: 0, meeting_kind: 'any', approval: 'any', keyword: '', team: '', group_by: 'none', sort: 'none', status: 'all', scope: 'my_team',
  report_target: 'none', org_target: 'none', person: '', include_companies: [], exclude_companies: [], overdue: false }
// 비교에 쓰는 칸(스키마 v2). 그 밖의 칸(모델이 덧붙인 것)은 버린다.
const KEYS = new Set(['action', ...Object.keys(D), 'date_field', 'period_range'])

export function norm(r) {
  const x = { ...D, ...Object.fromEntries(Object.entries(r).filter(([key]) => KEYS.has(key))) }
  if (x.team === OWN_TEAM) x.team = ''
  if (x.action === 'report' && x.report_target === 'content') x.output = 'detail'
  if (x.action === 'org' && x.org_target === 'teams') x.scope = 'my_team'
  // 업무가 아닌 요청의 업무 전용 칸은 실행에 쓰이지 않는다(모델이 아무 값이나 채워도 같은 조회)
  if (x.action !== 'work') { x.status = 'all'; x.overdue = false; delete x.date_field; if (x.action !== 'report') x.report_target = 'none'; if (x.action !== 'org') x.org_target = 'none'
    if (!['meeting'].includes(x.action)) { x.meeting_kind = 'any'; x.approval = 'any' } if (x.output !== 'group_count') x.group_by = 'none' }
  if (x.action === 'work' && x.output !== 'group_count') x.group_by = 'none'
  if (['ask', 'unsupported'].includes(x.action)) return { action: x.action }
  return x
}

// 요청 하나의 기간 → range 문자열. question을 주면 period_text를 서버처럼 읽는다(모델 출력), 없으면 토큰만(정답).
export function resolve(r, { prev = null, question = '', context = null } = {}) {
  const x = norm(r)
  if (['ask', 'unsupported'].includes(x.action)) return x
  let range = null
  if (x.period_range) range = { start: x.period_range[0] ?? undefined, end: x.period_range[1] ?? undefined }
  else if (question && r.period_text) { try { range = periodOf({ ...x, period_text: r.period_text }, { today: TODAY, context, question }) } catch { range = null } }
  if (!range) {
    if (x.period === 'previous') range = prev
    else if (x.period !== 'none') { try { range = periodOf({ period: x.period, days: x.days, period_text: '' }, { today: TODAY, context: null }) } catch { range = null } }
  }
  const out = { ...x, range: range ? `${range.start ?? ''}~${range.end ?? ''}` : (x.period === 'none' && !x.period_range ? '' : `?${x.period}`) }
  delete out.period; delete out.period_range; delete out.days
  return out
}

// 칸별 차이(date_field는 한쪽만 적었으면 비교하지 않음)
export const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .filter(k => !(k === 'date_field' && (a[k] === undefined || b[k] === undefined)) && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
export const sameRequests = (a, b) => a.length === b.length && a.every((r, j) => !diff(r, b[j]).length)
export const rangeObj = s => s && !s.startsWith('?') ? { start: s.split('~')[0] || undefined, end: s.split('~')[1] || undefined } : null
