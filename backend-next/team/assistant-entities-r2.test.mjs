// R1·R2 공통 조건 해석: 기간 상한·기간 동의어, 업체 목록·접두어, 제외 대상, 개인 기록, 마감 시점 동사
import test from 'node:test'
import assert from 'node:assert/strict'
import { extractConditions } from './assistant-work-query.mjs'
import { searchTarget } from './assistant-frame.mjs'
import { deadlineVerb, statusSlot } from './assistant-slots.mjs'

const today = '2026-11-30'
const known = ['삼성전자', '현대자동차', '현대오토에버', '한화에어로스페이스', 'KT', 'SK텔레콤', '두산에너빌리티']
const nlu = { spans: [] }

test('지난 시점 "X까지"는 상한 기한 구간, 앞으로의 시점은 그날 마감이다', () => {
  assert.equal(extractConditions('어제까지였는데 아직 안 끝난 일', { today }).period, '~2026-11-29')
  assert.equal(extractConditions('지난주까지 끝냈어야 하는 업무', { today }).period, '~2026-11-29')
  assert.equal(extractConditions('11월 25일 까지 해야 했던 업무', { today }).period, '~2026-11-25')
  assert.equal(extractConditions('금요일까지 끝내야 하는 것들', { today }).period, '2026-12-04')
  assert.equal(extractConditions('내일까지 끝내야 하는 업무', { today }).period, 'tomorrow')
  assert.equal(extractConditions('오늘 마감 업무', { today }).period, 'today')
  assert.equal(extractConditions('11월 1일부터 15일까지 업무', { today }).period, '2026-11-01~2026-11-15')
})

test('업무 문서체 기간 표현을 같은 기간으로 인식한다', () => {
  for (const [q, p] of [['금일 업무 현황', 'today'], ['차주 마감 업무', 'nextWeek'], ['전월 완료 업무', 'lastMonth'], ['금주 진행 업무', 'thisWeek']]) {
    assert.equal(extractConditions(q, { today }).period, p, q)
    assert.deepEqual(extractConditions(q, { today }).words, [], q)
  }
})

test('나란히 말한 등록 업체는 목록 조건이고 앞부분만 말한 업체는 등록 업체로 해석한다', () => {
  assert.deepEqual(searchTarget('삼성전자 현대자동차 둘 다 진행 상황', nlu, known).companies.sort(), ['삼성전자', '현대자동차'])
  assert.equal(searchTarget('그 중에 한화 건만', nlu, known).company, '한화에어로스페이스')
  assert.deepEqual(searchTarget('현대 관련 업무', nlu, known).companies.sort(), ['현대오토에버', '현대자동차'])
  assert.equal(searchTarget('우리 팀 업무', nlu, known).source, null)
  assert.equal(searchTarget('이번 주 업무 건수', nlu, known).source, null)
})

test('제외 대상과 빼고 사이의 지시 명사를 허용하고 상태 제외는 검색어 제외로 보지 않는다', () => {
  assert.equal(extractConditions('기술영업 2팀 업무 중 삼성전자 건 빼고 남은 거', { today }).exclude, '삼성전자')
  assert.equal(extractConditions('KT 관련 업무 제외하고 보여줘', { today }).exclude, 'KT')
  assert.equal(extractConditions('완료된 거 빼고 이번 주 업무', { today }).exclude, null)
})

test('개인 업무·일정은 본인 개인 기록 조건이다', () => {
  assert.equal(extractConditions('내 개인 업무 보여줘', { today }).personal, 'only')
  assert.equal(extractConditions('우리 팀 진행 중 업무', { today }).personal, null)
})

test('끝나는·끝날은 마감 시점, 끝난은 완료다', () => {
  assert.equal(deadlineVerb.test('오늘 끝나는 업무'), true)
  assert.equal(deadlineVerb.test('어제 끝난 업무'), false)
  assert.equal(statusSlot('어제 끝난 업무'), 'done')
  assert.equal(statusSlot('오늘 끝나는 업무'), undefined)
})

test('후속 질문: 포함은 합집합, "그중 ~만"은 교집합, 상태 없는 제외는 이전 상태를 유지한다', async () => {
  const { mergeFollowup } = await import('./assistant-frame.mjs')
  const prev = { name: null, team: '기술영업 2팀', keyword: null, exclude: null, period: 'thisWeek', status: 'open', dateField: 'overlap', overdue: true }
  const frame = status => ({ status, overdue: 0, scope: 'none', date_field: 'none', target: null, intent: 'list' })
  const merge = (q, status) => mergeFollowup(prev, frame(status), extractConditions(q, { today }), null)
  assert.equal(merge('완료된 것도 포함해서 보여줘', 'done').status, 'all')
  assert.equal(merge('그중 대기만', 'waiting').status, 'waiting')
  const excluded = merge('포스코 건은 빼고', 'waiting')
  assert.equal(excluded.exclude, '포스코')
  assert.equal(excluded.status, 'open')
  assert.equal(excluded.overdue, true)
})
