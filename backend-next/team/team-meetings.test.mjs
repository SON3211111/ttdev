import assert from 'node:assert/strict'
import test from 'node:test'
import { progressOf, teamMeetings } from './team-meetings.mjs'

// 회의 보고서 목록(2026-12-10): 고른 팀·종류·달만 최근 날짜부터, 미리보기와 연결 업무 수만 돌려준다.
function listDb(rows) {
  const bindings = {}
  let statement
  const db = { request: () => ({
    input: (name, _type, value) => { bindings[name] = value },
    query: async sql => { statement = sql; return { recordset: rows } },
  }) }
  return { db, bindings, sql: () => statement }
}

test('meeting list returns one month of the chosen team and kind, newest first', async () => {
  const { db, bindings, sql } = listDb([{ day: '2026-12-09', author: '김지우', approvalStatus: 'PENDING', approvedBy: null, preview: '견적 일정', workJson: '[3,4]' }])
  const response = await teamMeetings(db, new Request('http://localhost/meetings/daily?month=2026-12'), ['daily'], { id: 1 }, 7)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), [{ day: '2026-12-09', author: '김지우', approvalStatus: 'PENDING', approvedBy: null, preview: '견적 일정', workCount: 2 }])
  assert.deepEqual([bindings.team, bindings.kind, bindings.start, bindings.end], [7, 'daily', '2026-12-01', '2027-01-01'])
  assert.match(sql(), /m\.team_id=@team AND m\.kind=@kind/u)
  assert.match(sql(), /ORDER BY m\.meeting_date DESC/u)
})

test('meeting list needs a valid month and ignores unknown kinds', async () => {
  await assert.rejects(teamMeetings(listDb([]).db, new Request('http://localhost/meetings/daily?month=2026-13'), ['daily'], { id: 1 }, 7), error => error.status === 400)
  await assert.rejects(teamMeetings(listDb([]).db, new Request('http://localhost/meetings/weekly'), ['weekly'], { id: 1 }, 7), error => error.status === 400)
  assert.equal(await teamMeetings(listDb([]).db, new Request('http://localhost/meetings/other?month=2026-12'), ['other'], { id: 1 }, 7), undefined)
})

// 회의 후속 업무(2026-12-11): 진행률은 완료 수/전체 수, 목록은 시간·장소·참석자 수·후속 업무 수를 함께 센다.
test('follow-up progress counts done work out of all linked work', () => {
  assert.deepEqual(progressOf([]), { total: 0, done: 0 })
  assert.deepEqual(progressOf([{ status: 'DONE' }, { status: 'WAITING' }, { status: 'IN_PROGRESS' }]), { total: 3, done: 1 })
})

test('meeting list also returns time, place and follow-up counts of the team only', async () => {
  const { db, sql } = listDb([{ day: '2026-12-09', author: '김지우', approvalStatus: 'DRAFT', approvedBy: null, preview: '', workJson: '[]', time: '09:30', place: '3층', attendeeCount: 3, followupTotal: 2, followupDone: 1 }])
  const [row] = await (await teamMeetings(db, new Request('http://localhost/meetings/daily?month=2026-12'), ['daily'], { id: 1 }, 7)).json()
  assert.deepEqual([row.time, row.place, row.attendeeCount, row.followupTotal, row.followupDone], ['09:30', '3층', 3, 2, 1])
  assert.match(sql(), /w\.team_id=m\.team_id AND w\.personal_owner_id IS NULL AND w\.deleted_at IS NULL AND w\.status='DONE'/u)
})

test('follow-up and meeting writes reject unknown sub paths', async () => {
  assert.equal(await teamMeetings(listDb([]).db, new Request('http://localhost/meetings/daily/2026-12-09/other', { method: 'POST' }), ['daily', '2026-12-09', 'other'], { id: 1 }, 7), undefined)
})

// 회의 제목(2026-12-30): 목록이 제목을 함께 돌려준다.
test('meeting list returns the title', async () => {
  const { db, sql } = listDb([{ day: '2026-12-30', title: '1월 납품 일정 점검', preview: '', workJson: '[]' }])
  const [row] = await (await teamMeetings(db, new Request('http://localhost/meetings/daily?month=2026-12'), ['daily'], { id: 1 }, 7)).json()
  assert.equal(row.title, '1월 납품 일정 점검')
  assert.match(sql(), /m\.title/u)
})

// 회의를 한 목록으로(2026-12-30): all은 일일·예전 주간회의를 함께, 종류를 붙여 돌려준다.
test('meeting list of all kinds keeps the team filter and returns the kind', async () => {
  const { db, sql } = listDb([{ day: '2026-12-28', kind: 'weekly', title: '', preview: '', workJson: '[]' }])
  const [row] = await (await teamMeetings(db, new Request('http://localhost/meetings/all?month=2026-12'), ['all'], { id: 1 }, 7)).json()
  assert.equal(row.kind, 'weekly')
  assert.match(sql(), /WHERE m\.team_id=@team AND m\.meeting_date>=@start/u)
  assert.equal(await teamMeetings(db, new Request('http://localhost/meetings/all/2026-12-28'), ['all', '2026-12-28'], { id: 1 }, 7), undefined)
})
