import assert from 'node:assert/strict'
import test from 'node:test'
import { notify, notifyWork, overdueNotices } from './team-notifications.mjs'

// 알림 센터(2026-12-11): 쿼리마다 바인딩을 모으는 가짜 DB.
function fakeDb(fail) {
  const inserts = []
  const db = { request: () => {
    const bindings = {}
    return { input: (name, _type, value) => { bindings[name] = value }, query: async () => {
      if (fail) { const error = new Error('dup'); error.number = fail; throw error }
      inserts.push(bindings); return { recordset: [] }
    } }
  } }
  return { db, inserts }
}
const actor = { id: 3, name: '김지우 (기술영업 1팀)' }
const work = { id: 9, title: '견적 검토', assigneeId: 4, dueDate: '2026-12-18', startDate: '2026-12-11', status: 'WAITING' }

test('overdue notices match the list they open: team work and personal work apart', () => {
  const both = overdueNotices({ id: 4, teamId: 1 }, '2026-12-30', 3, 2)
  assert.deepEqual(both.map(item => [item.title, item.link]), [['기한이 지난 내 담당 팀 업무 1건', 'smart-overdue'], ['기한이 지난 개인 업무 2건', 'personal-overdue']])
  assert.notEqual(both[0].key, both[1].key)
  assert.deepEqual(overdueNotices({ id: 4, teamId: 1 }, '2026-12-30', 0, 0), [])
  assert.deepEqual(overdueNotices({ id: 1 }, '2026-12-30', 2, 2).map(item => item.link), ['personal-overdue'])
})

test('assigning work to someone else notifies the assignee once, never the actor', async () => {
  const { db, inserts } = fakeDb()
  await notifyWork(db, actor, null, work)
  assert.deepEqual([inserts.length, inserts[0].userId, inserts[0].kind, inserts[0].title, inserts[0].link], [1, 4, 'ASSIGNED', '김지우님이 업무를 맡겼어요', 'work/9'])
  await notifyWork(db, actor, null, { ...work, assigneeId: 3 })
  assert.equal(inserts.length, 1)
})

test('changing status or dates of someone else’s work tells the assignee what changed', async () => {
  const { db, inserts } = fakeDb()
  await notifyWork(db, actor, work, { ...work, status: 'IN_PROGRESS', dueDate: '2026-12-19' })
  assert.equal(inserts[0].kind, 'CHANGED')
  assert.equal(inserts[0].body, '견적 검토 · 상태 대기 → 진행 중, 마감 2026-12-18 → 2026-12-19')
  await notifyWork(db, actor, work, { ...work, title: '제목만 바꿈' })
  await notifyWork(db, { id: 4, name: '이민준' }, work, { ...work, status: 'DONE' })
  assert.equal(inserts.length, 1)
})

test('moving work to a new assignee notifies the new assignee as an assignment', async () => {
  const { db, inserts } = fakeDb()
  await notifyWork(db, actor, work, { ...work, assigneeId: 5 })
  // 새 담당자에게는 배정, 전 담당자에게는 담당자가 바뀌었다고 알린다.
  assert.deepEqual(inserts.map(item => [item.userId, item.kind]).sort((a, b) => b[0] - a[0]), [[5, 'ASSIGNED'], [work.assigneeId, 'CHANGED']])
})

test('a notification already made today is skipped, other errors are not', async () => {
  await notify(fakeDb(2601).db, [{ userId: 4, kind: 'OVERDUE', title: 't', key: 'overdue:2026-12-11' }])
  await assert.rejects(notify(fakeDb(547).db, [{ userId: 4, kind: 'OVERDUE', title: 't' }]))
})
