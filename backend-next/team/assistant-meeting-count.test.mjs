import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMeetingCount, answerMeetingCount, parseMeetingDigestRequest } from './assistant-meeting-count.mjs'
import { createMeetingTools } from './assistant-meeting-tools.mjs'
const today = '2026-11-26'
const admin = { id: 1, teamId: 5, isAdmin: true }
const member = { id: 2, teamId: 5, isAdmin: false }
const parse = q => parseMeetingCount(q, today)

test('복합 회의록 요청은 범위·승인일·회의 종류·요청한 원문 필드를 함께 보존한다', () => {
  const question = '승인 날짜 기준 2026-10-02부터 10월 12일까지 저희 부서의 승인받은 주간회의록 건수와 안건 및 후속 조치를 알려주세요.'
  assert.deepEqual(parseMeetingDigestRequest(question, today), {
    status: 'APPROVED', outputs: ['followups', 'agenda'], range: ['2026-10-02', '2026-10-12'],
    basis: 'approved', kind: 'weekly', target: { kind: 'team', teamName: '우리팀' },
  })
})

test('회의록 건수와 결정을 물을 때 날짜가 잘못됐거나 본문 조건이 남으면 전체를 조회하지 않는다', () => {
  assert.deepEqual(parseMeetingDigestRequest('2026-10-12부터 10월 2일까지 승인 완료 회의록 건수와 결정 사항', today), { issue: 'period' })
  assert.deepEqual(parseMeetingDigestRequest('지난주 우리 팀 승인 완료 회의록 중 물류 관련 건수와 결정 사항', today), { issue: 'subject' })
  assert.deepEqual(parseMeetingDigestRequest('지난주 결재 대기와 승인 완료 회의록 건수와 결정 사항', today), { issue: 'status' })
})
const cases = [
  ['이번 달 우리 팀 회의 몇 건이야?', 'meeting','team','우리팀','2026-11-01','2026-11-30',null,null],
  ['전사 회의록 건수','meeting','company',null,null,null,null,null],
  ['작년 3월 회의 몇 건','meeting','authorized',null,'2025-03-01','2025-03-31',null,null],
  ['이번 주 승인 완료 회의 몇 건','approval','authorized',null,'2026-11-23','2026-11-29',null,'approved'],
  ['결재 대기 몇 건','approval','authorized',null,null,null,null,'pending'],
  ['우리팀 초안 결재 건수','approval','team','우리팀',null,null,null,'draft'],
  ['오늘 일일회의 몇 건','meeting','authorized',null,today,today,'daily',null],
  ['2026-11-26 회의 몇 건','meeting','authorized',null,today,today,null,null],
  ['11/26 회의 몇 건','meeting','authorized',null,today,today,null,null],
  ['경영지원팀 회의 건수','meeting','team','경영지원팀',null,null,null,null],
  ['솔루션개발2팀 지난 달 주간회의 건수 알려줘','meeting','team','솔루션개발2팀','2026-10-01','2026-10-31','weekly',null],
  ['회사 전체 결재 승인 완료 건수','approval','company',null,null,null,null,'approved'],
  ['회의 몇건있어','meeting','authorized',null,null,null,null,null],
  ['다음 주 월요일 회의 몇 건','meeting','authorized',null,'2026-11-30','2026-11-30',null,null],
  ['그저께 회의 건수','meeting','authorized',null,'2026-11-24','2026-11-24',null,null],
]
for (const [question,domain,scope,team,start,end,meetingKind,approvalStatus] of cases) test(`plan: ${question}`, () => {
  const result = parse(question); assert.ok(result?.plan)
  const p = result.plan; assert.equal(p.domain,domain); assert.equal(p.scope,scope); assert.equal(p.intent,'count')
  assert.equal(p.filters.team,team); assert.deepEqual(p.filters.period,start ? {start,end,field:'meeting'} : null)
  assert.equal(p.filters.meetingKind,meetingKind); assert.equal(p.filters.approvalStatus,approvalStatus)
  assert.equal(result.tool,domain === 'approval' ? 'count_approvals' : 'count_meetings')
})
for (const question of ['회의 목록 보여줘','회의 요약','회의 몇 명','삼성전자 회의 몇 건','이번 주와 지난 주 회의 몇 건','내가 참석한 회의 몇 건','회의 몇 건이고 업무 몇 건','회의 몇 건 말고 결재 몇 건','그중 회의 몇 건','지난 주 이번 주 회의 몇 건','회의 일일 주간 몇 건','승인 완료 빼고 결재 몇 건','미승인 몇 건','결재 대기 승인 완료 몇 건','전사 우리팀 회의 몇 건','회의 몇 건; DROP TABLE teams','회의 몇 건이야 이유도 알려줘','완료 회의 몇 건','이번 주 결재 승인일 기준 몇 건','팀별 회의 몇 건']) test(`not intercepted: ${question}`, () => assert.equal(parse(question),null))
test('missing approval status asks without querying', async () => {
  const r=await answerMeetingCount({db:{},user:admin,question:'결재 건수',today,execute:()=>assert.fail('no SQL')})
  assert.equal(r.outcome,'clarify');assert.match(r.result.answer,/초안.*결재 대기.*승인 완료/u)
})
function fixture(rows, fail = false) {
  const calls=[]
  const execute=createMeetingTools({canViewAll:u=>u.isAdmin,query:async (_db,sql,params)=>{
    calls.push({sql,params}); if(fail) throw Error('private SQL error')
    if(sql.startsWith('SELECT t.id')) return params.teamKey==='경영지원팀' && params.allTeams ? [{id:7}] : []
    return rows
  }})
  return {calls,execute}
}
for(const [question,user,total,expected] of [
  ['전사 회의 건수',admin,364,{allTeams:1,viewerTeam:5}],
  ['이번 달 우리팀 일일회의 몇 건',member,42,{allTeams:0,viewerTeam:5,selectedTeam:5,kind:'daily',from:'2026-11-01',to:'2026-11-30'}],
  ['작년 3월 승인 완료 건수',admin,0,{allTeams:1,viewerTeam:5,approval:'APPROVED',from:'2025-03-01',to:'2025-03-31'}],
  ['경영지원팀 결재 대기 건수',admin,17,{allTeams:1,viewerTeam:5,selectedTeam:7,approval:'PENDING'}],
]) test(`execution: ${question}`,async()=>{
  const {calls,execute}=fixture([{total}]);const r=await answerMeetingCount({db:{},user,question,today,execute})
  assert.equal(r.outcome,'answered');assert.match(r.result.answer,new RegExp(`총 ${total}건`));assert.deepEqual(r.result.sources,[])
  assert.match(calls.at(-1).sql,/SELECT COUNT\(\*\)/u);assert.deepEqual(calls.at(-1).params,expected)
})
for(const question of ['전사 회의 건수','경영지원팀 회의 건수']) test(`denied: ${question}`,async()=>{
  const {calls,execute}=fixture([{total:364}]);const r=await answerMeetingCount({db:{},user:member,question,today,execute})
  assert.equal(r.outcome,'permission');assert.doesNotMatch(r.result.answer,/\d+건/u);assert.ok(calls.every(c=>!c.sql.includes('COUNT(*)')))
})
for(const [rows,fail] of [[[],false],[[{total:-1}],false],[[{total:0}],true]]) test(`invalid result: ${JSON.stringify(rows)} ${fail}`,async()=>{
  const {calls,execute}=fixture(rows,fail);const r=await answerMeetingCount({db:{},user:admin,question:'회의 건수',today,execute})
  assert.equal(r.outcome,'unavailable');assert.equal(r.result.unavailable,true);assert.doesNotMatch(r.result.answer,/0건|private SQL/u);assert.equal(calls.length,1)
})

for (const question of ['2026년 2월 30일 회의 몇 건','13월 회의 몇 건','2026-13-05 회의 몇 건']) test(`invalid date clarification: ${question}`, async () => {
  const r=await answerMeetingCount({db:{},user:admin,question,today,execute:()=>assert.fail('no SQL')})
  assert.equal(r.outcome,'clarify'); assert.equal(r.result.kind,'meeting'); assert.match(r.result.answer,/날짜/u)
})
test('pending state with participle',()=>assert.equal(parse('결재 대기 중인 회의록 몇 건')?.plan?.filters.approvalStatus,'pending'))
