import assert from 'node:assert/strict'
import test from 'node:test'
import { teamMeetings } from './team-meetings.mjs'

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
