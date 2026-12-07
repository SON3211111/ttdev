// 확정 사실·조건 표시(v3 A5)
import test from 'node:test'
import assert from 'node:assert/strict'
import { conditionText, rangeText, workFacts, workHead } from './assistant-facts.mjs'

const plan = (filters, extra = {}) => ({ version: 1, domain: 'work', intent: 'list', scope: 'team', filters: { team: '우리팀', person: null, keyword: null, excludeKeywords: [], status: 'all', overdue: false, period: null, ...filters }, groupBy: null, sort: null, ...extra })
const src = (title, status, company = 'KT') => ({ route: `/w/${title}`, title, context: '평가검증팀', date: '2026-12-07', excerpt: `${company} · 담당자 강도윤 · 기간 2026-12-01 ~ 2026-12-07 · ${status}` })

test('조건 표시는 적용한 조건을 빠짐없이 밝힌다: 업체·제외 업체·검색어·실제 날짜와 기준·상태·기한 초과', () => {
  const f = workFacts(plan({ companies: ['KT'], excludeCompanies: ['네이버'], keyword: '점검', status: 'open', overdue: true, period: { start: '2026-12-01', end: '2026-12-31', field: 'due' } }),
    { sources: [src('a', '대기'), src('b', '진행 중')] }, { teamName: '평가검증팀', today: '2026-12-04' })
  const head = workHead(f)
  for (const word of ['평가검증팀', '‘KT’ 관련', '‘네이버’ 제외', '‘점검’ 포함', '12월 1일~12월 31일 마감', '기한 초과', '미완료', '2건']) assert.ok(head.includes(word), `${word} 없음: ${head}`)
  assert.deepEqual(f.result.byStatus, { progress: 1, waiting: 1, done: 0 })
  assert.equal(f.result.items[0].assignee, '강도윤')
})

test('0건이면 어떤 조건으로 찾았는지 밝히고 0건이라고 말한다', () => {
  const head = workHead(workFacts(plan({ person: '한지민', status: 'done', period: { start: '2026-11-01', end: '2026-11-30', field: 'completed' } }), { sources: [] }, { teamName: '평가검증팀', today: '2026-12-04' }))
  assert.match(head, /평가검증팀 · 한지민님 · 11월 1일~11월 30일 완료 · 완료 업무를 열람 범위에서 찾지 못했습니다\(0건\)/u)
})

test('기간 표시: 하루·열린 범위·다른 해', () => {
  assert.equal(rangeText({ start: '2026-12-04', end: '2026-12-04' }, '2026-12-04'), '12월 4일')
  assert.equal(rangeText({ start: '2027-01-01', end: null }, '2026-12-04'), '2027년 1월 1일 이후')
  assert.equal(rangeText({ start: null, end: '2026-12-09' }, '2026-12-04'), '12월 9일까지')
  assert.equal(conditionText({ scope: 'company', status: 'all', range: { start: '2026-12-01', end: '2026-12-07' }, dateField: 'overlap' }, '2026-12-04'), '회사 전체 · 12월 1일~12월 7일 기간에 걸친 · 모든 상태')
})

test('범위와 담당자는 둘 다 밝히고, 회사 범위는 실제 열람 범위대로 쓴다', async () => {
  const { conditionText } = await import('./assistant-facts.mjs')
  assert.equal(conditionText({ scope: 'company', person: '한지민', status: 'all', viewAll: true }), '회사 전체 · 한지민님 · 모든 상태')
  assert.equal(conditionText({ scope: 'company', status: 'all', viewAll: false }), '회사 전체 중 열람 가능한 팀 · 모든 상태')
})

test('비교: 대상마다 다른 기간은 대상 옆에, 같은 조건은 한 번만', async () => {
  const { compareText } = await import('./assistant-facts.mjs')
  const a = plan({ companies: ['KT'], status: 'open', period: { start: '2026-11-09', end: '2026-11-09', field: 'due' } })
  const b = plan({ companies: ['대한항공'], status: 'open', period: { start: '2026-11-10', end: '2026-11-10', field: 'due' } })
  const text = compareText(['KT', '대한항공'], [a, b], { today: '2026-12-04' })
  assert.match(text, /KT\(11월 9일 마감\) · 대한항공\(11월 10일 마감\)의 우리 팀 · 미완료/u)
})

test('자료 범위 사실은 계획 모양(담당자별·기한 초과)에서 나온다', async () => {
  const { recordScopeFacts } = await import('./assistant-facts.mjs')
  assert.equal(recordScopeFacts({ byPerson: true }).length, 1)
  assert.equal(recordScopeFacts({ overdue: true }).length, 1)
  assert.equal(recordScopeFacts({}).length, 0)
})
