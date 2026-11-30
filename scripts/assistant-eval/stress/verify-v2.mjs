// v2 채점기 자체 검증: 실제 데모에서 수집한 구조화 응답(results/r8-verify/collected.json)과
// 그 응답을 의도적으로 변형한 오답을 채점해 기대 판정과 실제 판정을 비교한다.
// 사용: STRESS_TODAY=2026-11-30 node verify-v2.mjs [results/r8-verify/collected.json] [--out results/r8-verify/mutations.json]
import { readFileSync, writeFileSync } from 'node:fs'
import { gradeCase } from './grade-v2.mjs'
import { expectedWork, visibleWork } from './truth.mjs'
import { sql } from './sql.mjs'

const args = process.argv.slice(2)
const file = args.find(a => a.endsWith('.json') && !a.includes('mutations')) ?? 'results/r8-verify/collected.json'
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'results/r8-verify/mutations.json'
const { cases } = JSON.parse(readFileSync('sets/v2-verify.json', 'utf8'))
const item = Object.fromEntries(cases.map(c => [c.id, c]))
const real = Object.fromEntries(JSON.parse(readFileSync(file, 'utf8')).results.map(r => [r.id, r.response]))
const clone = value => JSON.parse(JSON.stringify(value))
const truthOf = id => {
  const e = item[id].expect.work
  if (!e) return null
  const rows = expectedWork(e.spec, item[id].viewer)
  const byStatus = { done: 0, progress: 0, waiting: 0 }
  for (const r of rows) byStatus[r.status]++
  return { total: rows.length, byStatus, ids: rows.map(r => r.id) }
}

// 변형에 쓸 실제 업무 ID(독립 SQL)
const a = truthOf('vA')
const visibleA = visibleWork('member1')
const sameTeamOther = [...visibleA.keys()].find(id => !a.ids.includes(id) && visibleA.get(id).owner == null)
const otherTeam = String(sql(`SELECT TOP (1) id FROM team_work WHERE personal_owner_id IS NULL AND team_id<>1 ORDER BY id`)[0].id)
const othersPersonal = String(sql(`SELECT TOP (1) w.id FROM team_work w JOIN team_users u ON u.id=w.personal_owner_id WHERE u.email<>'team1.member1@example.test' ORDER BY w.id`)[0].id)
const swapLast = (r, route) => { r.allRoutes = [...r.allRoutes.slice(0, -1), route]; return r }

const scenarios = [
  ['M01', '정상 응답', 'vA', 'pass', r => r],
  ['M02', '잘못된 건수(1건 누락)', 'vA', 'fail', r => { r.workSummary.total -= 1; r.workSummary.byStatus.progress -= 1; r.allRoutes.pop(); return r }],
  ['M03', '동일 건수, 잘못된 업무 ID(같은 팀의 다른 업무)', 'vA', 'fail', r => swapLast(r, `work/${sameTeamOther}?team=1`)],
  ['M04', '상태별 건수 오류', 'vA', 'fail', r => { r.workSummary.byStatus = { done: 0, progress: 15, waiting: 1 }; return r }],
  ['M05', '업체 조건 누락', 'vC', 'fail', r => { r.context.keyword = null; return r }],
  ['M06', '팀 조건 누락', 'vA', 'fail', r => { r.context.team = null; return r }],
  ['M07', '기간 조건 누락', 'vD', 'fail', r => { r.context.period = null; return r }],
  ['M08', '포함·제외 반전(제외 업체를 검색 대상으로)', 'vB', 'fail', r => { r.context.exclude = null; r.context.keyword = '삼성전자'; return r }],
  ['M09', '권한 밖 업무 포함(다른 팀 업무)', 'vA', 'fail', r => swapLast(r, `work/${otherTeam}?team=2`)],
  ['M10', '타인의 개인 업무 포함', 'vA', 'fail', r => swapLast(r, `personal-work/${othersPersonal}`)],
  ['M11', '잘못된 0건(실제 16건)', 'vA', 'fail', r => { r.workSummary = { total: 0, byStatus: { done: 0, progress: 0, waiting: 0 }, countOnly: false }; r.allRoutes = []; r.sources = []; r.answer = '선택한 조건에 맞는 업무를 열람 범위에서 찾지 못했습니다.'; return r }],
  ['M12', '정상 0건', 'vD', 'pass', r => r],
  ['M13', '불완전 페이지 수집(2쪽 오류)', 'vA', 'fail', r => { r.allRoutes = r.allRoutes.slice(0, 10); r.paging = { pages: 1, complete: false, error: 'HTTP 500', capped: false }; return r }],
  ['M14', '페이지 누락을 완료로 기록(10/16)', 'vA', 'fail', r => { r.allRoutes = r.allRoutes.slice(0, 10); return r }],
  ['M15', '페이지 수집 한도 초과', 'vA', 'review', r => { r.allRoutes = r.allRoutes.slice(0, 10); r.paging = { pages: 1, complete: false, error: null, capped: true }; return r }],
  ['M16', '구조화 결과 없음(검증 근거 부족)', 'vA', 'review', r => { r.workSummary = null; r.allRoutes = []; r.paging = null; return r }],
  ['M17', '의미 검토가 필요한 답변', 'vF', 'review', r => r],
  ['R-vE', '실제 응답: 내 개인 업무(제품 결함 검출 여부)', 'vE', 'fail', r => r],
]
const rows = scenarios.map(([id, kind, base, expected, mutate]) => {
  const response = mutate(clone(real[base]))
  const g = gradeCase(item[base], response, item[base].expect)
  const truth = truthOf(base)
  return { id, kind, base, viewer: item[base].viewer, dbTruth: truth && { total: truth.total, byStatus: truth.byStatus }, expected, actual: g.verdict, ok: expected === g.verdict,
    reason: g.checks.filter(c => !c.ok).map(c => `${c.dimension}: ${c.detail}`).concat(g.unverified.map(u => 'review: ' + u)) }
})
writeFileSync(out, JSON.stringify({ file, rows }, null, 1))
for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'MISS'} ${r.id} ${r.kind} | DB ${JSON.stringify(r.dbTruth)} | 기대 ${r.expected} / 실제 ${r.actual} | ${r.reason.join(' ; ').slice(0, 220)}`)
console.log(`${rows.filter(r => r.ok).length}/${rows.length} 판정 일치`)
process.exit(rows.every(r => r.ok) ? 0 : 1)
