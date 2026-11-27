// Exercises the real assistant handler and db.query binding against an in-memory request double.
// Not an authenticated HTTP or live SQL Server test.
import test from 'node:test'
import assert from 'node:assert/strict'
import { assistant } from './team-assistant.mjs'
import { seoulToday } from '../lib/validation.mjs'
const user = { id: 2, teamId: 5, isAdmin: false, name: '테스트' }
const admin = { ...user, isAdmin: true }
process.env.ASSISTANT_QUERY_LOG = 'false'
function dbDouble({ total = 364, fail = false } = {}) {
  const calls = []
  return { calls, db: { request() {
    const params = {}
    return { input(name, _type, value) { params[name] = value }, async query(sql) {
      calls.push({ sql, params }); if (fail) throw Error('mock DB error')
      return { recordset: sql.includes('COUNT(*) AS total') ? [{ total }] : [] }
    } }
  } } }
}
async function ask(t, question, who, { enabled = true, total, fail } = {}) {
  const prior = process.env.ASSISTANT_MEETING_COUNT_V1
  if (enabled) process.env.ASSISTANT_MEETING_COUNT_V1 = 'true'; else delete process.env.ASSISTANT_MEETING_COUNT_V1
  t.after(() => { if (prior === undefined) delete process.env.ASSISTANT_MEETING_COUNT_V1; else process.env.ASSISTANT_MEETING_COUNT_V1 = prior })
  const fetch = t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected model call')})
  const { db, calls } = dbDouble({ total, fail })
  const response = await assistant(db, new Request('http://localhost/api/team/assistant',{method:'POST',body:JSON.stringify({question})}),who)
  assert.equal(fetch.mock.calls.length,0)
  return {response, result:await response.json(),calls}
}
test('actual assistant handler uses new count and explicit filters when enabled',async t=>{
  const {response,result,calls}=await ask(t,'오늘 우리 팀 일일회의 몇 건이야?',user,{total:12})
  assert.equal(response.headers.get('X-Assistant-Intent'),'count_meetings');assert.equal(response.headers.get('X-Assistant-Outcome'),'answered')
  assert.match(result.answer,/총 12건/u);assert.equal(calls.length,1);assert.match(calls[0].sql,/COUNT\(\*\)/u)
  assert.deepEqual(calls[0].params,{allTeams:0,viewerTeam:5,selectedTeam:5,kind:'daily',from:seoulToday(),to:seoulToday()})
})
test('approved counts use approval state',async t=>{
  const {response,result,calls}=await ask(t,'전사 승인 완료 건수',admin,{total:80})
  assert.equal(response.headers.get('X-Assistant-Intent'),'count_approvals');assert.match(result.answer,/총 80건/u)
  assert.equal(calls[0].params.approval,'APPROVED');assert.equal(calls[0].params.allTeams,1)
})
test('company denial terminates selected route',async t=>{
  const {response,result,calls}=await ask(t,'전사 회의 건수',user)
  assert.equal(response.headers.get('X-Assistant-Outcome'),'permission');assert.equal(calls.length,0);assert.doesNotMatch(result.answer,/364/u)
})
test('DB failure does not fall back or fabricate zero',async t=>{
  const {response,result,calls}=await ask(t,'회의 건수',admin,{fail:true})
  assert.equal(response.headers.get('X-Assistant-Outcome'),'unavailable');assert.equal(result.unavailable,true);assert.equal(calls.length,1);assert.doesNotMatch(result.answer,/0건/u)
})
test('default off keeps legacy meeting route',async t=>{
  const {response,calls}=await ask(t,'오늘 회의 몇 건',admin,{enabled:false})
  assert.notEqual(response.headers.get('X-Assistant-Intent'),'count_meetings');assert.ok(calls.some(c=>/SELECT TOP \(/u.test(c.sql)));assert.ok(calls.every(c=>!c.sql.includes('COUNT(*) AS total')))
})
test('meeting summary is not intercepted when enabled',async t=>{
  const {response,calls}=await ask(t,'오늘 회의 내용',admin)
  assert.notEqual(response.headers.get('X-Assistant-Intent'),'count_meetings');assert.ok(calls.some(c=>/SELECT TOP \(/u.test(c.sql)))
})
