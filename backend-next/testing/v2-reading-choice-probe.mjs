// 두 해석 고르기 확인(2026-12-09, 읽기 전용, ttech_eval). 모델 답은 고정하고(가짜 fetch) 서버 경로·DB 조회는 실제로 한다.
// 사용: docker exec -e SQLSERVER_DATABASE=ttech_eval -e NODE_ENV=development dev-backend node testing/v2-reading-choice-probe.mjs
// ① 두 해석의 결과가 다르면 되묻고(두 조건·건수), ‘두 번째’는 모델 없이 두 번째 해석으로 조회한다(독립 SQL 대조).
// ② 두 해석이 달라도 결과가 같으면 경고 없이 답한다.
import assert from 'node:assert/strict'
import { database, query } from '../db/db.mjs'
import { BASE_V2 } from '../team/assistant-llm-v2.mjs'
import { llmV2Answer } from '../team/assistant-llm-v2-answer.mjs'
import { clarificationReply } from '../team/assistant-dialogue.mjs'
import { createMeetingTools } from '../team/assistant-meeting-tools.mjs'
import { canViewMeetings } from '../team/team-auth.mjs'

assert.equal(process.env.SQLSERVER_DATABASE, 'ttech_eval')
const db = await database()
const [user] = await query(db, `SELECT TOP 1 id,name,team_id AS teamId,title,is_admin AS isAdmin FROM team_users WHERE email='eval.member1@example.test'`)
user.isAdmin = !!user.isAdmin
const today = '2026-12-04'
const realFetch = globalThis.fetch
let answers = [], calls = 0
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('/api/chat')) return realFetch(url, init)
  calls++
  const next = answers.length > 1 ? answers.shift() : answers[0]
  return { ok: true, json: async () => ({ message: { content: JSON.stringify({ requests: [next] }) } }) }
}
const work = r => ({ ...BASE_V2, action: 'work', ...r })
const helpers = { arch: true, knownCompanies: async () => (await query(db, 'SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL')).map(r => r.company),
  knownPeople: async () => (await query(db, 'SELECT name FROM team_users WHERE is_active=1')).map(r => r.name), clarificationReply,
  executeMeetingTool: createMeetingTools({ query, canViewAll: canViewMeetings }), workPage: result => Response.json(result), planView: () => null, unconfirmedResult: () => ({ kind: 'help', sources: [] }) }
const ask = async (text, turnV2) => {
  calls = 0
  const res = await llmV2Answer(db, user, { turnV2 }, text, today, 'ttech-planner-v2-e2', helpers)
  return { data: await res.json(), decision: res.headers.get('x-assistant-decision'), calls }
}
const ids = sources => sources.map(s => Number(s.route.split(/[/?]/u)[1])).sort((a, b) => a - b)
try {
  // ① 미완료 vs 모든 상태(우리 팀, KT)
  answers = [work({ status: 'open', include_companies: ['KT'] }), work({ status: 'all', include_companies: ['KT'] })]
  const first = await ask('KT 업무 보여줘')
  assert.equal(first.decision, 'clarify', JSON.stringify(first.data).slice(0, 300))
  assert.match(first.data.answer, /① .*\n② .*\n어느 쪽/u)
  console.log(first.data.answer)
  assert.equal(first.data.turnV2.readingChoices.length, 2)
  const picked = await ask('두 번째', first.data.turnV2)
  assert.equal(picked.calls, 0)
  assert.ok(['answered', 'answered-with-warning'].includes(picked.decision), picked.decision)
  const truth = (await query(db, `SELECT id FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND company=N'KT' ORDER BY id`, { t: user.teamId })).map(r => Number(r.id))
  assert.deepEqual(ids(picked.data.sources), truth, '두 번째 해석(모든 상태) = 독립 SQL')
  console.log('두 번째 →', picked.data.answer.split('\n')[0], `(${truth.length}건, 독립 SQL 일치, 모델 호출 0)`)
  // ② 정렬만 다름 → 결과 같음 → 경고 없음
  answers = [work({ include_companies: ['KT'], sort: 'due_asc' }), work({ include_companies: ['KT'], sort: 'due_desc' })]
  const same = await ask('KT 업무 마감 순으로')
  assert.equal(same.decision, 'answered', `${same.decision} ${JSON.stringify(same.data.warnings)}`)
  console.log('결과 같음 → 경고 없이 답함')
  // ③ 부서 후보(R3-049 유형): ‘영업팀’ → 후보를 보이고, ‘서울지사’로 고르면 모델 없이 그 부서로 조회
  const report = { ...BASE_V2, action: 'report', report_target: 'missing', team: '영업팀', period_text: '10월 19일 주' }
  answers = [report]
  const teamAsk = await ask('10/19 주 영업팀 업무보고 안 낸 사람')
  assert.equal(teamAsk.decision, 'clarify', JSON.stringify(teamAsk.data).slice(0, 300))
  console.log(teamAsk.data.answer)
  const seoul = await ask('서울지사', teamAsk.data.turnV2)
  assert.equal(seoul.calls, 0)
  assert.match(seoul.data.answer, /기술영업팀\(서울지사\) 2026-10-19 ~ 2026-10-25 주/u)
  console.log('서울지사 →', seoul.data.answer.split('\n')[0])
  assert.deepEqual(teamAsk.data.followups, ['기술영업 1팀', '기술영업 2팀', '기술영업팀(서울지사)'])
  assert.deepEqual(first.data.followups, ['첫 번째', '두 번째'])
  // ④ 기본값 바꾸기 버튼(후속 4·5): 기간만 있고 기준 말이 없으면 걸친 일정(overlap) → ‘마감일 기준으로 다시 보기’ 버튼, 누르면 모델 없이 due로
  answers = [work({ period_text: '12월', date_field: 'overlap' })]
  const overlap = await ask('12월 우리 팀 업무')
  assert.ok(overlap.data.followups?.includes('마감일 기준으로 다시 보기'), JSON.stringify(overlap.data.followups))
  const due = await ask('마감일 기준으로 다시 보기', overlap.data.turnV2)
  assert.equal(due.calls, 0)
  assert.equal(due.data.plan.filters.period.field, 'due')
  assert.deepEqual([due.data.plan.filters.period.start, due.data.plan.filters.period.end], ['2026-12-01', '2026-12-31'])
  const dueTruth = (await query(db, `SELECT COUNT(*) AS n FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND due_date BETWEEN '20261201' AND '20261231'`, { t: user.teamId }))[0].n
  assert.equal(due.data.sources.length, dueTruth, '마감일 기준 = 독립 SQL')
  console.log('기준 바꾸기:', overlap.data.answer.split('\n')[0], '→', due.data.answer.split('\n')[0], '| 다음 버튼', JSON.stringify(due.data.followups))
  // ⑤ ‘곧 마감’(2026-12-09): 모델이 기간·상태를 빼도(F2 e3) 미완료 · 오늘부터 7일 안 마감으로 찾고 밝힌다. ‘마감 지난 업무도 보기’는 모델 없이 기간을 뺀다
  answers = [work({ status: 'all', date_field: 'overlap' })]
  const soon = await ask('곧 마감되는 업무 있어?')
  const sp = soon.data.plan?.filters
  console.log('곧 마감:', soon.decision, '|', String(soon.data.answer).split('\n')[0], '| 기간', JSON.stringify(sp?.period), sp?.status, '| 버튼', JSON.stringify(soon.data.followups))
  assert.equal(sp.status, 'open')
  assert.equal(sp.period.field, 'due')
  assert.equal(sp.period.start, today)
  const soonTruth = (await query(db, `SELECT COUNT(*) AS n FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND status<>N'done' AND due_date BETWEEN @s AND @e`, { t: user.teamId, s: sp.period.start, e: sp.period.end }))[0].n
  assert.equal(soon.data.sources.length, soonTruth, '곧 마감 = 독립 SQL')
  assert.match(soon.data.answer, /곧 마감/u)
  assert.ok(soon.data.followups?.includes('마감 지난 업무도 보기'))
  const all = await ask('마감 지난 업무도 보기', soon.data.turnV2)
  assert.equal(all.calls, 0)
  assert.equal(all.data.plan.filters.period, null)
  assert.equal(all.data.plan.filters.status, 'open')
  console.log('마감 지난 업무도 보기 →', all.data.answer.split('\n')[0])
  // ⑥ 업무 검색어로만 0건(2026-12-09): 기간이 함께 있으면 검색어를 뺀 같은 조건 건수를 밝히고, 버튼은 모델 없이 검색어를 뺀다
  answers = [work({ period_text: '12월', date_field: 'due', keyword: '연동장애' })]
  const kw = await ask('12월 마감 업무 중에 연동장애 들어간 거 있어?')
  console.log('검색어 0건:', kw.decision, '|', String(kw.data.answer).replace(/\n/gu, ' / '), '| 버튼', JSON.stringify(kw.data.followups))
  assert.equal(kw.data.sources.length, 0)
  const dueDec = (await query(db, `SELECT COUNT(*) AS n FROM team_work WHERE team_id=@t AND personal_owner_id IS NULL AND due_date BETWEEN '20261201' AND '20261231'`, { t: user.teamId }))[0].n
  assert.match(kw.data.answer, new RegExp(`검색어를 빼면 같은 조건의 업무 ${dueDec}건`, 'u'))
  assert.ok(kw.data.followups?.includes('검색어 빼고 다시 보기'))
  const loose = await ask('검색어 빼고 다시 보기', kw.data.turnV2)
  assert.equal(loose.calls, 0)
  assert.equal(loose.data.sources.length, dueDec, '검색어 뺀 결과 = 독립 SQL')
  console.log('검색어 빼고 다시 보기 →', loose.data.answer.split('\n')[0])
  // 검색어만 있고 다른 조건이 없으면 예전처럼 0건만
  answers = [work({ keyword: '연동장애' })]
  const bare = await ask('연동장애 업무 있어?')
  assert.doesNotMatch(String(bare.data.answer), /검색어를 빼면/u)
  // 같은 부서 이름이 회의록 건수·업무에서는 어떻게 되는지(기록용)
  for (const r of [{ ...BASE_V2, action: 'meeting', team: '영업팀', output: 'count' }, work({ team: '영업팀' })]) {
    answers = [r]
    const got = await ask(`영업팀 ${r.action}`)
    console.log(r.action, got.decision, '|', String(got.data.answer).split('\n')[0])
  }
} finally {
  globalThis.fetch = realFetch
  await db.close()
}
