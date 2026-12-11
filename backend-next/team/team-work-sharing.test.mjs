import assert from 'node:assert/strict'
import test from 'node:test'
import { teamWork } from './team-work.mjs'

test('shared department calendars query only public work from the requested department', async () => {
  const bindings = {}
  let statement
  const db = { request: () => ({
    input: (name, _type, value) => { bindings[name] = value },
    query: async sql => { statement = sql; return { recordset: [] } },
  }) }
  const response = await teamWork(db, new Request('http://localhost/work'), [],
    new URLSearchParams('scope=summary'), { id: 1 }, { company: true, companyTeam: 7 })
  assert.equal(response.status, 200)
  assert.match(statement, /w\.company_visible=1 AND w\.company_team_id=@companyTeam/)
  assert.equal(bindings.companyTeam, 7)
})

// 메모 자동 저장(2026-12-10): 메모만 바꾸고, 담당자·팀장이 아니면 막는다.
function notesDb(assigneeId) {
  const statements = []
  const bindings = {}
  const request = () => ({
    input: (name, _type, value) => { bindings[name] = value },
    query: async sql => { statements.push(sql); return { recordset: /^\s*SELECT/u.test(sql) ? [{ id: 5, assigneeId, status: 'WAITING', dueDate: '2026-12-31', alertJson: '[]' }] : [] } },
  })
  const tx = { request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }
  return { db: { transaction: () => tx }, statements, bindings }
}
const put = value => new Request('http://localhost/work/5/notes', { method: 'PUT', body: JSON.stringify(value) })

test('work notes autosave updates only the notes column for the assignee', async () => {
  const { db, statements, bindings } = notesDb(1)
  const response = await teamWork(db, put({ notes: '# 회의\n- [ ] 견적 확인' }), ['5', 'notes'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { notes: '# 회의\n- [ ] 견적 확인' })
  assert.equal(statements.at(-1), 'UPDATE team_work SET notes=@notes WHERE id=@id')
  assert.equal(bindings.notes, '# 회의\n- [ ] 견적 확인')
})

test('work notes autosave refuses other people and other fields', async () => {
  await assert.rejects(teamWork(notesDb(2).db, put({ notes: 'x' }), ['5', 'notes'], new URLSearchParams(), { id: 1, role: 'MEMBER', teamId: 3 }, { team: 3 }),
    error => error.status === 403)
  await assert.rejects(teamWork(notesDb(1).db, put({ notes: 'x', status: 'DONE' }), ['5', 'notes'], new URLSearchParams(), { id: 1 }, { owner: 1 }),
    error => error.status === 400)
})

// 업체 관리(2026-12-11): 업무 전체 대신 업체별 한 줄을 서버에서 세고, 같은 공간 조건을 쓴다.
function captureDb(recordset) {
  const seen = { bindings: {}, statement: '' }
  const db = { request: () => ({
    input: (name, _type, value) => { seen.bindings[name] = value },
    query: async sql => { seen.statement = sql; return { recordset } },
  }) }
  return { db, seen }
}

test('company list is aggregated per company inside the team scope', async () => {
  const { db, seen } = captureDb([{ name: 'KT', total: 3, openCount: 1, recentMeeting: '2026-12-01', ownerName: '김영업', openCategories: 'QUOTE,DELIVERY' }])
  const response = await teamWork(db, new Request('http://localhost/work/companies'), ['companies'], new URLSearchParams(), { id: 1 }, { team: 2 })
  assert.deepEqual(await response.json(), [{ name: 'KT', total: 3, openCount: 1, recentMeeting: '2026-12-01', ownerName: '김영업', openCategories: ['QUOTE', 'DELIVERY'] }])
  assert.match(seen.statement, /w\.team_id=@workspaceTeam AND w\.personal_owner_id IS NULL/)
  assert.match(seen.statement, /GROUP BY s\.company/)
  assert.equal(seen.bindings.workspaceTeam, 2)
  await assert.rejects(teamWork(db, new Request('http://localhost/work/companies?x=1'), ['companies'], new URLSearchParams('x=1'), { id: 1 }, { team: 2 }), { status: 400 })
})

test('one company history is read by exact company name', async () => {
  const { db, seen } = captureDb([])
  await teamWork(db, new Request('http://localhost/work'), [], new URLSearchParams('scope=all&company=KT'), { id: 1 }, { owner: 1 })
  assert.match(seen.statement, /w\.company=@company/)
  assert.equal(seen.bindings.company, 'KT')
})

// 지연 업무(2026-12-11): 이번 달 현황에도 지난달 이전에 마감한 미완료 업무를 넣는다.
test('monthly summary also reads unfinished work that was due before this month', async () => {
  const { db, seen } = captureDb([])
  await teamWork(db, new Request('http://localhost/work'), [], new URLSearchParams('scope=summary'), { id: 1 }, { team: 2 })
  assert.match(seen.statement, /w\.status<>'DONE' AND w\.due_date<@start/)
})
