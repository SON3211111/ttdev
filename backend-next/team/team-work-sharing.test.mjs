import assert from 'node:assert/strict'
import test from 'node:test'
import { managesTeamWork, teamWork } from './team-work.mjs'
import { canViewAll, canViewMeetings, canViewReports } from './team-auth.mjs'
import { calendarTransaction } from './calendar-events.mjs'

const dateRange = 'from=2026-12-01&to=2026-12-31'
const listWork = (db, scope, params = dateRange, user = { id: 1 }) =>
  teamWork(db, new Request('http://localhost/work'), [], new URLSearchParams(params), user, scope)

function pendingLists() {
  const queries = []
  const db = {
    request: () => ({
      input() {},
      query() {
        const gate = Promise.withResolvers()
        queries.push(gate)
        return gate.promise
      },
    }),
    transaction: () => ({ begin: async () => {}, commit: async () => {}, rollback: async () => {} }),
  }
  const finish = (index, id) => queries[index].resolve({ recordset: [{ id, dueDate: '2026-12-31', alertJson: '[]' }] })
  return { db, queries, finish }
}

test('concurrent work lists share identical authorized SQL and bindings only', async () => {
  const { db, queries, finish } = pendingLists()
  const sameTeam = Array.from({ length: 30 }, (_, i) => listWork(db, { team: 2 },
    i % 2 ? `${dateRange}&status=WAITING&includeCompany=1` : `includeCompany=1&status=WAITING&${dateRange}`, { id: i + 1 }))
  // 다른 팀을 골라 보는 조회(관리자)도 그 팀 직원과 같은 조건이라 같은 쿼리를 나눠 쓴다.
  const otherTeamView = listWork(db, { team: 2, otherTeam: true }, `${dateRange}&status=WAITING&includeCompany=1`)
  assert.equal(queries.length, 1)
  const otherLists = [
    listWork(db, { team: 3 }, `${dateRange}&status=WAITING&includeCompany=1`),
    listWork(db, { team: 2 }, `${dateRange}&status=WAITING`),
    listWork(db, { team: 2 }, `${dateRange}&status=DONE&includeCompany=1`),
    listWork(db, { team: 2 }, 'from=2027-01-01&to=2027-01-31&status=WAITING&includeCompany=1'),
    listWork(db, { owner: 1 }),
    listWork(db, { owner: 2 }),
    listWork(db, { company: true, companyTeam: 2 }),
    listWork(db, { company: true, companyTeam: 3 }),
  ]
  assert.equal(queries.length, 9)
  queries.forEach((_, index) => finish(index, index + 1))
  const ids = requests => Promise.all(requests.map(async request => (await (await request).json())[0].id))
  assert.deepEqual(await ids([...sameTeam, otherTeamView]), Array(31).fill(1))
  assert.deepEqual(await ids(otherLists), [2, 3, 4, 5, 6, 7, 8, 9])
  const later = listWork(db, { team: 2 }, `${dateRange}&status=WAITING&includeCompany=1`)
  assert.equal(queries.length, 10)
  finish(9, 10)
  assert.deepEqual(await ids([later]), [10])
})

test('committed writes prevent new work lists from joining an older query', async () => {
  const { db, queries, finish } = pendingLists()
  const before = listWork(db, { team: 2 })
  await assert.rejects(calendarTransaction(db, async (_tx, changed) => {
    changed({ team: 2 }, { id: 2 })
    throw new Error('rollback')
  }), /rollback/)
  const duringRollback = listWork(db, { team: 2 })
  assert.equal(queries.length, 1)
  await calendarTransaction(db, async (_tx, changed) => changed({ team: 2 }, { id: 2 }))
  const after = listWork(db, { team: 2 })
  assert.equal(queries.length, 2)
  finish(0, 1)
  await Promise.all([before, duringRollback])
  const alsoAfter = listWork(db, { team: 2 })
  assert.equal(queries.length, 2)
  finish(1, 2)
  for (const request of [after, alsoAfter]) assert.equal((await (await request).json())[0].id, 2)
})

test('work list failures clear the shared request so the next read can retry', async () => {
  const { db, queries, finish } = pendingLists()
  const failing = [listWork(db, { team: 2 }), listWork(db, { team: 2 })]
  assert.equal(queries.length, 1)
  const settled = Promise.allSettled(failing)
  queries[0].reject(new Error('database unavailable'))
  assert.deepEqual((await settled).map(result => result.status), ['rejected', 'rejected'])
  const retry = listWork(db, { team: 2 })
  assert.equal(queries.length, 2)
  finish(1, 1)
  assert.equal((await retry).status, 200)
})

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
      if (sql.includes('FROM work_categories')) return { recordset: ['QUOTE', 'MEETING', 'DEVELOP', 'HR'].map(code => ({ code })) }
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
  assert.match(seen.statement, /w\.status<>'DONE' AND \(w\.due_date<@start/)
  // 다음 달에 시작해도 이번 주 안에 시작하거나 알림을 켠 업무(2026-12-30).
  assert.match(seen.statement, /w\.start_date>@end AND \(w\.start_date<=@weekEnd OR w\.reminder_offsets<>N'\[\]'\)/)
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

// 2026-12-17: 팀 업무도 담당자 본인만 고친다. 같은 팀 동료의 상태·메모·수정·삭제는 막힌다.
test('only the assignee may change team work; teammates, outsiders, unknown statuses and extra fields are refused', async () => {
  const own = await teamWork(notesDb(1).db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 })
  assert.equal(own.status, 200)
  await assert.rejects(teamWork(notesDb(2).db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 }),
    error => error.status === 403)
  await assert.rejects(teamWork(notesDb(2).db, put({ notes: 'x' }), ['5', 'notes'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 }),
    error => error.status === 403)
  await assert.rejects(teamWork(notesDb(2).db, new Request('http://localhost/work/5', { method: 'DELETE' }), ['5'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 }),
    error => error.status === 403)
  // 관리자도 다른 사람의 개인 업무(팀 없음)는 못 고친다.
  await assert.rejects(teamWork(notesDb(2).db, putStatus({ status: 'DONE' }), ['5', 'status'], new URLSearchParams(), { id: 1, isAdmin: true, teamId: null }, { team: 3 }),
    error => error.status === 403)
  await assert.rejects(teamWork(notesDb(1).db, putStatus({ status: 'LOST' }), ['5', 'status'], new URLSearchParams(), { id: 1 }, { owner: 1 }),
    error => error.status === 400)
  await assert.rejects(teamWork(notesDb(1).db, putStatus({ status: 'DONE', title: 'x' }), ['5', 'status'], new URLSearchParams(), { id: 1 }, { owner: 1 }),
    error => error.status === 400)
})

// 2026-12-29: 팀원 업무 수정·삭제·업무 조회 권한
test('a team work manager covers only the own team, never personal work or another team', () => {
  const user = { id: 1, teamId: 3, canManageTeamWork: true }
  assert.equal(managesTeamWork(user, { workTeamId: 3 }), true)
  assert.equal(managesTeamWork(user, { workTeamId: 4 }), false)
  assert.equal(managesTeamWork(user, { workTeamId: null, companyTeamId: null }), false)
  assert.equal(managesTeamWork(user, { companyVisible: true, workTeamId: null, companyTeamId: 3 }), true)
  assert.equal(managesTeamWork(user, { companyVisible: true, workTeamId: null, companyTeamId: 4 }), false)
  assert.equal(managesTeamWork({ id: 1, teamId: 3 }, { workTeamId: 3 }), false)
  assert.equal(managesTeamWork({ id: 1, teamId: null, canManageTeamWork: true }, { workTeamId: null }), false)
  const admin = { id: 9, isAdmin: true, teamId: null }
  assert.deepEqual([{ workTeamId: 3 }, { workTeamId: 4 }, { companyVisible: true, companyTeamId: null }, { companyVisible: false, workTeamId: null }].map(work => managesTeamWork(admin, work)), [true, true, true, false])
  assert.deepEqual([{ isAdmin: true }, { canViewAllTeams: true }, { canManageTeamWork: true }, {}].map(canViewAll), [true, true, false, false])
  // 업무·회의록·주간보고 조회는 서로를 열지 않는다(2026-12-30).
  assert.deepEqual([canViewAll, canViewMeetings, canViewReports].map(can => [{ canViewAllTeams: true }, { canViewAllMeetings: true }, { canViewAllReports: true }, { isAdmin: true }].map(can)),
    [[true, false, false, true], [false, true, false, true], [false, false, true, true]])
  assert.deepEqual([canViewAll, canViewMeetings, canViewReports].map(can => can({ canApproveReports: true })), [false, false, true])
})

// 업무 구분 통합·여러 개(2026-12-17): 첫 번째가 대표(category), 전부는 categories(쉼표). 대표만 보내는 예전 요청은 추가 구분을 지우지 않는다.
const putWork = value => new Request('http://localhost/work/5', { method: 'PUT', body: JSON.stringify({ title: '구분 시험', startDate: '2026-12-01', dueDate: '2026-12-31', status: 'WAITING', baseVersion: originalVersion, ...value }) })

test('work keeps every picked category in order, the first one is the primary', async () => {
  const { db, bindings } = notesDb(1)
  const response = await teamWork(db, putWork({ categories: ['DEVELOP', 'QUOTE', 'DEVELOP'] }), ['5'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(response.status, 200)
  assert.equal(bindings.category, 'DEVELOP')
  assert.equal(bindings.categories, 'DEVELOP,QUOTE')
})

test('any team may pick any category; empty or unknown categories are refused', async () => {
  const { db, bindings } = notesDb(1)
  await teamWork(db, putWork({ categories: ['HR', 'MEETING'] }), ['5'], new URLSearchParams(), { id: 1, teamId: 3 }, { team: 3 })
  assert.equal(bindings.categories, 'HR,MEETING')
  for (const categories of [[], ['LOST'], 'QUOTE']) {
    await assert.rejects(teamWork(notesDb(1).db, putWork({ categories }), ['5'], new URLSearchParams(), { id: 1 }, { owner: 1 }), { status: 400 })
  }
})

test('an old client sending only the same primary category keeps the extra categories', async () => {
  const { db, bindings } = notesDb(1)
  await teamWork(db, putWork({ category: 'MEETING' }), ['5'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(bindings.categories, 'MEETING')
  const changed = notesDb(1)
  await teamWork(changed.db, putWork({ category: 'QUOTE' }), ['5'], new URLSearchParams(), { id: 1 }, { owner: 1 })
  assert.equal(changed.bindings.categories, 'QUOTE')
})

test('category filter matches any picked category, not only the primary', async () => {
  const { db, seen } = captureDb([])
  await teamWork(db, new Request('http://localhost/work'), [], new URLSearchParams('category=QUOTE'), { id: 1 }, { team: 2 })
  assert.match(seen.statement, /CHARINDEX\(','\+@category\+',',','\+COALESCE\(w\.categories,w\.category\)\+','\)>0/)
  assert.equal(seen.bindings.category, 'QUOTE')
})
