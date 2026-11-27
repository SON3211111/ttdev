import test from 'node:test'
import assert from 'node:assert/strict'
import { createLegacyWorkRules } from './assistant-legacy-rules.mjs'
import { analyzeQuestion } from './assistant-nlu.mjs'
const today = '2026-11-26'
const rules = createLegacyWorkRules({ viewerName: '테스트사용자', viewerTeamName: '기술영업 1팀' })
const ask = question => rules({ question, today })
function plan(question) {
  const result = ask(question)
  assert.equal(result.outcome, 'planned', JSON.stringify(result))
  assert.equal(result.complete, false)
  return result.plans[0]
}
test('기존 팀 파서와 주간 기간을 Query Plan으로 연결', () => {
  const p = plan('솔루션개발2팀 이번주 업무')
  assert.equal(p.scope, 'team'); assert.equal(p.filters.team, '솔루션개발2팀')
  assert.deepEqual(p.filters.period, { start: '2026-11-23', end: '2026-11-29', field: 'overlap' })
})
test('기존 기본 상태 all/open을 명시 조건으로 바꾸지 않음', () => {
  assert.equal(plan('솔루션개발2팀 이번주 업무').filters.status, null)
  assert.equal(plan('오늘 업무').filters.status, null)
})
test('명시적인 전체 상태와 미완료 상태 보존', () => {
  assert.equal(plan('이번주 모든 상태 업무').filters.status, 'all')
  assert.equal(plan('이번주 미완료 업무').filters.status, 'open')
})
test('모레 마감일과 조회 건수 보존', () => {
  const p = plan('모레 마감 업무 몇 건')
  assert.equal(p.intent, 'count')
  assert.deepEqual(p.filters.period, { start: '2026-11-28', end: '2026-11-28', field: 'due' })
})
test('지연 상태와 명시 기간은 분리하고 누적 기간은 미지정', () => {
  const p = plan('이번주 지연 업무')
  assert.equal(p.filters.status, 'overdue'); assert.equal(p.filters.period.start, '2026-11-23')
  assert.equal(plan('지연 업무').filters.period, null)
})
test('업체 또는 사람일 수 있는 검색어를 고객사로 확정하지 않음', () => {
  const p = plan('삼성전자 이번주 업무')
  assert.equal(p.filters.keyword, '삼성전자'); assert.equal(p.filters.company, null)
})
test('담당자 이름은 후보로 보존하며 본인은 이름 없이 표현', () => {
  assert.equal(plan('김지우 팀장 업무 뭐야').filters.person, '김지우')
  const p = plan('이번주 내 업무')
  assert.equal(p.scope, 'self'); assert.equal(p.filters.person, null)
})
test('우리팀은 서버에서 전달받은 팀 이름만 사용', () => {
  assert.equal(plan('우리팀 이번주 업무').filters.team, '기술영업 1팀')
  assert.equal(createLegacyWorkRules()({ question:'우리팀 이번주 업무', today }).outcome, 'unknown')
})
test('전사 범위는 후보에 보존하되 권한을 부여하지 않음', () => {
  const p = plan('회사 전체 오늘 업무')
  assert.equal(p.scope, 'company'); assert.equal(p.filters.team, null)
  assert.equal(Object.hasOwn(p,'permissions'), false)
})
test('다른 도메인과 복합 조건은 단일 업무 조회로 축소하지 않음', () => {
  for (const q of ['작년 3월 회의록 보여줘','작년 3월 업무','오늘 마감이랑 밀린 업무 같이','어제까지 미완료 업무','삼성전자 빼고 이번주 업무','팀별 업무 순위','그 팀 이번주 업무는?','오늘도 수고했어','이번주 주간보고서 업무','11/27 업무','가장 급한 업무']) assert.equal(ask(q).outcome,'unknown',q)
})
test('명시된 상태와 기간은 잠그되 기본 상태와 날짜 필드는 잠그지 않음', () => {
  const paths = ask('솔루션개발2팀 이번주 지연 업무').locks.map(x=>x.path)
  for(const path of ['scope','filters.team','filters.status','filters.period.start','filters.period.end']) assert.ok(paths.includes(path),path)
  assert.ok(!paths.includes('filters.period.field'))
  assert.ok(!ask('오늘 업무').locks.some(x=>x.path==='filters.status'))
})
test('실제 NLU에 연결해도 모델 없이는 불완전한 계획을 실행하지 않음', async () => {
  const result = await analyzeQuestion({ question:'오늘 업무',today,rules })
  assert.equal(result.outcome,'unresolved'); assert.deepEqual(result.plans,[])
})
test('실제 NLU에서 명시 팀 변경 모델 후보를 거부', async () => {
  const result = await analyzeQuestion({ question:'솔루션개발2팀 이번주 업무',today,rules, model: async ({hints})=>{
    hints[0].filters.team='다른팀'
    return { outcome:'planned', plans:hints }
  }})
  assert.equal(result.outcome,'unresolved'); assert.equal(result.reason,'explicit condition conflict')
})
