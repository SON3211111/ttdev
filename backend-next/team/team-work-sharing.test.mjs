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
const originalVersion = '3ad35349-d2e0-4afa-94b2-645b58063fed'
const nextVersion = 'cf0aa43c-7803-4bba-a9a8-9f276bef95b3'

function notesDb(assigneeId) {
  const statements = []
  const bindings = {}
  let version = originalVersion
  const request = () => ({
    input: (name, _type, value) => { bindings[name] = value },
    query: async sql => {
      statements.push(sql)
      if (sql.includes('edit_version=NEWID()')) version = nextVersion
      if (sql.includes('OUTPUT inserted.edit_version')) return { recordset: [{ version }] }
      if (sql.includes('FROM teams')) return { recordset: [{ kind: 'SALES' }] }
      return { recordset: /^\s*SELECT/u.test(sql) ? [{ id: 5, assigneeId, version, category: 'MEETING', status: 'WAITING', dueDate: '2026-12-31', alertJson: '[]' }] : [] }
    },
  })
  const tx = { request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }
  return { db: { transaction: () => tx }, statements, bindings }
}
const put = value => new Request('http://localhost/work/5/notes', { method: 'PUT', body: JSON.stringify(value) })

test('work notes autosave updates only the notes column for the assignee', async () => {
  const { db, statements, bindings } = notesDb(1)
  const response = await teamWork(db, put({ notes: '# 회의\n- [ ] 견적 확인', baseVersion: originalVersion }), ['5', 'notes'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { notes: '# 회의\n- [ ] 견적 확인', version: nextVersion })
  assert.match(statements.at(-1), /SET notes=@notes,\s*edit_version=NEWID\(\)/u)
  assert.equal(bindings.notes, '# 회의\n- [ ] 견적 확인')
})

// 2026-12-11: 같은 팀 구성원은 서로의 업무를 고칠 수 있고, 팀이 없는 관리자(조회 전용)는 막힌다.
test('work notes autosave refuses people outside the team and other fields', async () => {
  await assert.rejects(teamWork(notesDb(2).db, put({ notes: 'x' }), ['5', 'notes'], new URLSearchParams(), { id: 1, isAdmin: true, teamId: null }, { team: 3 }),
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
  const { db, seen } = captureDb([{ name: 'KT', total: 3, openCount: 1, waiting: 1, inProgress: 0, done: 2, overdue: 1, quotesDone: 1, quotesDelivered: 1,
    recentMeeting: '2026-12-01', nextMeeting: '2026-12-20', lastStart: '2026-12-01', lastDone: '2026-12-09', ownerName: '김영업', openCategories: 'QUOTE,DELIVERY', categoryCounts: 'QUOTE:1,MEETING:1,DELIVERY:1' }])
  const response = await teamWork(db, new Request('http://localhost/work/companies'), ['companies'], new URLSearchParams(), { id: 1 }, { team: 2 })
  assert.deepEqual(await response.json(), [{ name: 'KT', total: 3, openCount: 1, waiting: 1, inProgress: 0, done: 2, overdue: 1, quotesDone: 1, quotesDelivered: 1,
    recentMeeting: '2026-12-01', nextMeeting: '2026-12-20', ownerName: '김영업', openCategories: ['QUOTE', 'DELIVERY'], categories: { QUOTE: 1, MEETING: 1, DELIVERY: 1 }, lastActivity: '2026-12-09' }])
  assert.match(seen.statement, /source_quote_id=w\.id/)
  assert.match(seen.bindings.companyToday, /^\d{4}-\d{2}-\d{2}$/)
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

// 상태만 바꾸기(2026-12-11): 칸반 이동·완료 체크가 다른 필드를 덮어쓰지 않도록 status·완료일만 고친다.
const putStatus = value => new Request('http://localhost/work/5/status', { method: 'PUT', body: JSON.stringify(value) })

test('status change updates only status and completion date for the assignee', async () => {
  const { db, statements, bindings } = notesDb(1)
  const response = await teamWork(db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(response.status, 200)
  const update = statements.find(sql => /^\s*UPDATE team_work/u.test(sql))
  assert.match(update, /SET status=@status/u)
  assert.match(update, /edit_version=NEWID\(\)/u)
  assert.doesNotMatch(update, /title|notes|due_date|assignee_id/u)
  assert.equal(bindings.status, 'DONE')
})

test('work detail refuses missing or stale revisions after a teammate changes only the status', async () => {
  const { db, statements } = notesDb(1)
  const user = { id: 1, teamId: 3 }
  const scope = { team: 3 }
  const params = new URLSearchParams()
  const detail = baseVersion => teamWork(db, put({ baseVersion, title: '편집한 업무', category: 'MEETING',
    startDate: '2026-12-01', dueDate: '2026-12-31', status: 'WAITING' }), ['5'], params, user, scope)
  await teamWork(db, putStatus({ status: 'DONE' }), ['5', 'status'], params, user, scope)
  for (const version of [undefined, originalVersion]) {
    await assert.rejects(detail(version), { code: 'EDIT_CONFLICT', status: 409 })
  }
  await assert.rejects(teamWork(db, put({ notes: '오래된 메모', baseVersion: originalVersion }), ['5', 'notes'], params, user, scope),
    { code: 'EDIT_CONFLICT', status: 409 })
  assert.equal(statements.filter(sql => /^\s*UPDATE team_work/u.test(sql)).length, 1)
  const response = await detail(nextVersion)
  assert.equal(response.status, 200)
  assert.match(statements.find(sql => sql.includes('SET title=')), /edit_version=NEWID\(\)/u)
})

test('a teammate may change status; outsiders, unknown statuses and extra fields are refused', async () => {
  const teammate = await teamWork(notesDb(2).db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 })
  assert.equal(teammate.status, 200)
  await assert.rejects(teamWork(notesDb(2).db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1, isAdmin: true, teamId: null }, { team: 3 }),
    error => error.status === 403)
  await assert.rejects(teamWork(notesDb(1).db, putStatus({ status: 'LOST' }), ['5', 'status'], new URLSearchParams(), { id: 1 }, { owner: 1 }),
    error => error.status === 400)
  await assert.rejects(teamWork(notesDb(1).db, putStatus({ status: 'DONE', title: 'x' }), ['5', 'status'], new URLSearchParams(), { id: 1 }, { owner: 1 }),
    error => error.status === 400)
})
