import assert from 'node:assert/strict'
import test from 'node:test'
import { meetingLines, reportWeeks } from './team-reports.mjs'

// 주간보고 주차 목록(2026-12-11): 쿼리 순서대로 결과를 돌려주는 가짜 DB.
function fakeDb(...results) {
  const statements = []
  const db = { request: () => {
    const bindings = {}
    return { input: (name, _type, value) => { bindings[name] = value }, query: async sql => { statements.push({ sql, bindings }); return { recordset: results.shift() ?? [] } } }
  } }
  return { db, statements }
}
const rows = [
  { week: '2026-11-02', kind: 'personal', userId: 2, submittedAt: '2026-11-06T01:00:00Z' },
  { week: '2026-11-02', kind: 'personal', userId: 3, submittedAt: null },
  { week: '2026-11-02', kind: 'team', userId: 1, submittedAt: null },
  { week: '2026-11-09', kind: 'team', userId: 1, submittedAt: '2026-11-13T01:00:00Z' },
]
const members = [{ id: 1, name: '김지우 (1팀)' }, { id: 2, name: '이민준 (1팀)' }, { id: 3, name: '박서연 (1팀)' }]

test('an admin sees every week of the month newest first with submission counts and missing members', async () => {
  const { db, statements } = fakeDb(rows, members)
  const weeks = await reportWeeks(db, '2026-11', { id: 1, teamId: 7, isAdmin: true }, 7)
  assert.deepEqual(weeks.map(item => item.week), ['2026-11-23', '2026-11-16', '2026-11-09', '2026-11-02'])
  const first = weeks.at(-1)
  assert.deepEqual([first.submitted, first.total, first.missing, first.team], [1, 3, ['김지우 (1팀)', '박서연 (1팀)'], 'DRAFT'])
  assert.equal(weeks.at(-2).team, 'PUBLISHED')
  assert.deepEqual(statements[0].bindings, { team: 7, first: '2026-11-02', last: '2026-11-23' })
})

// 2026-12-11: 같은 팀 구성원은 팀 보고 초안도 같이 본다(함께 고치는 한 장).
test('member sees own report state, submission status and the shared team report draft', async () => {
  const { db, statements } = fakeDb(rows, members)
  const weeks = await reportWeeks(db, '2026-11', { id: 3, teamId: 7, role: 'MEMBER' }, 7)
  const first = weeks.at(-1)
  assert.deepEqual(first, { week: '2026-11-02', current: false, mine: { submittedAt: null }, team: 'DRAFT', submitted: 1, total: 3, missing: ['김지우 (1팀)', '박서연 (1팀)'] })

  assert.equal(weeks.at(-2).team, 'PUBLISHED')
  assert.equal(weeks.at(-3).mine, null)
  assert.equal(statements.length, 2)
})

test('week list rejects a bad month and stops at the current week', async () => {
  await assert.rejects(reportWeeks(fakeDb().db, '2026-13', { id: 1, teamId: 7 }, 7), error => error.status === 400)
  assert.deepEqual(await reportWeeks(fakeDb().db, '2099-01', { id: 1, teamId: 7 }, 7), [])
})

test('a week belongs to the month of its Thursday', async () => {
  const weeks = await reportWeeks(fakeDb([]).db, '2026-12', { id: 3, teamId: 7 }, 7)
  assert.equal(weeks.at(-1).week, '2026-11-30')
})

test('an admin outside the team sees only published team reports', async () => {
  const weeks = await reportWeeks(fakeDb(rows, members).db, '2026-11', { id: 99, teamId: null, isAdmin: true }, 7)
  assert.equal(weeks.at(-1).team, null)
  assert.equal(weeks.at(-2).team, 'PUBLISHED')
})

// 주간보고 설명(2026-12-30): 회의록에서 그 업무를 말한 줄만 고른다.
test('meeting lines pick only what clearly talks about one linked work', () => {
  const works = [{ id: 1, title: '유지보수 계약 견적', company: 'LG화학' }, { id: 2, title: '2호기 납품', company: '삼성전자' }, { id: 3, title: '정기 점검', company: '삼성전자' }]
  const found = meetingLines(['LG화학, 삼성전자 진행 상황', '- LG화학 유지보수 계약 견적 (이민준, ~12/31)', '- LG화학 유지보수 견적은 연내 발송한다.',
    '- 삼성전자 담당자와 일정을 다시 맞춘다.', '- 2호기 납품 때 하차에 입회한다.'].join('\n'), works)
  assert.deepEqual([...found], [[1, ['LG화학 유지보수 견적은 연내 발송한다.']], [2, ['2호기 납품 때 하차에 입회한다.']]])
})
