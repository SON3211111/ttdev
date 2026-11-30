// v2 채점기: run.mjs가 저장한 응답을 다시 부르지 않고 채점한다. v1 결과·기준은 바꾸지 않는다.
// 사용: STRESS_TODAY=2026-11-30 node grade-v2.mjs <세트.json> <결과.json> [--overlay sets/new.v2.json] [--out v2.json]
// v1과 다른 점(문항과 무관한 공통 규칙):
//  1) 업무 목록 응답은 구조화된 workSummary.total을 독립 SQL 정답과 비교한다(답변 속 숫자 문자열 일치에 의존하지 않음).
//  2) 정답이 0건이면 원문 0개 + 전체 0건 또는 "없음" 의미 문장을 정답으로 본다.
//  3) 답변 자연어가 구조화 결과와 모순되면 실패(전체 N건인데 "찾지 못함", 0건인데 첫 줄에 N건).
//  4) 사실·원문 검사가 하나도 없는 문항은 자동 통과가 아니라 '검토 필요'로 따로 센다.
//  5) 오버레이(공개 110문항 전용)는 고정 날짜·고정 수치·검사 누락을 문항별 사유와 함께 고친다. 비공개 검증셋에는 쓰지 않는다.
import { readFileSync, writeFileSync } from 'node:fs'
import { day, today, truth, viewerTeam, weekday, workWhere } from './truth.mjs'
import { sql } from './sql.mjs'

const args = process.argv.slice(2)
const [setFile, resultFile] = args
const opt = name => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : null }
const { cases } = JSON.parse(readFileSync(setFile, 'utf8'))
const { results } = JSON.parse(readFileSync(resultFile, 'utf8'))
const overlay = opt('--overlay') ? JSON.parse(readFileSync(opt('--overlay'), 'utf8')).cases : {}
const byId = Object.fromEntries(results.map(r => [r.id, r]))

// 실행 기준일에서 다시 계산하는 상대 기간(오버레이에서 사용)
const friday = day(4 - weekday)
const extraRanges = { dayAfterTomorrow: [day(2), day(2)], todayToFriday: [today, friday], upToFriday: ['1900-01-01', friday] }
const resolve = spec => JSON.parse(JSON.stringify(spec), (k, v) => k === 'range' && typeof v === 'string' && extraRanges[v] ? extraRanges[v] : v)
const accepted = (spec, viewer) => spec.sum ? [spec.sum.reduce((n, part) => n + truth(resolve(part), viewer)[0], 0)] : truth(resolve(spec), viewer)
const isWorkSpec = spec => Boolean(spec.work || spec.sum || spec.anyOf?.every(part => part.work))

const mentions = (answer, n, unit) => new RegExp(`(?<![\\d.])${n}\\s*${unit ?? '(?:건|명|개)'}`, 'u').test(answer)
const sayNone = /찾지\s*못|없습니다|없어요|0\s*건/u
const strip = answer => answer.replace(/^다음과 같이 이해하고 조회했습니다\.[^\n]*\n/u, '')

function grade(item, response, e) {
  const checks = []
  const add = (dimension, ok, detail) => checks.push({ dimension, ok, detail })
  const answer = strip(response.answer ?? '')
  const first = answer.split('\n')[0]
  const sources = response.sources ?? []
  const total = response.workSummary?.total
  const clarified = Boolean(response.clarification)
  const route = `${response.mode}:${response.kind ?? ''}:${response.outcome ?? ''}`
  if (response.status !== 200) add('api', false, 'HTTP ' + response.status)
  const clarify = e.clarify ?? (e.noData ? 'allowed' : 'forbidden')
  if (clarify === 'required') add('clarify', clarified || /어느|어떤|무엇을|알려\s*주시면|확인할까요|보시겠어요/u.test(answer), clarified ? 'clarified' : 'no clarification')
  if (clarify === 'forbidden' && clarified) add('clarify', false, 'unnecessary clarification: ' + answer.slice(0, 80))
  const settled = !(clarified && clarify !== 'forbidden')
  if (e.intent && settled) add('intent', e.intent.some(pattern => new RegExp(pattern, 'u').test(route)), route)
  if (e.noData) {
    add('hallucination', sources.length === 0 || (e.sourcesOk && sources.every(s => new RegExp(e.sourcesOk, 'u').test(s.title + ' ' + s.excerpt))), `sources=${sources.length}`)
    if (e.noDataSay !== false) add('fact', clarified || (sources.length === 0 && (total === 0 || sayNone.test(answer) || /확인할\s*수\s*없|어렵|다루지|권한이\s*없|볼\s*수\s*없/u.test(answer))), answer.slice(0, 80))
  }
  if (settled) {
    for (const spec of e.counts ?? []) {
      const truthValues = accepted(spec, item.viewer ?? 'ceo')
      let ok
      if (isWorkSpec(spec) && Number.isInteger(total)) ok = truthValues.includes(total)
      else if (truthValues.includes(0) && sources.length === 0 && (total === 0 || sayNone.test(answer))) ok = true
      else ok = truthValues.some(n => mentions(answer, n, spec.unit))
      add('fact', ok, `expected ${truthValues.join('/')}, structured total=${total ?? '-'}: ${first.slice(0, 80)}`)
    }
    for (const pattern of e.include ?? []) add('fact', new RegExp(pattern, 'u').test(answer), `missing /${pattern}/`)
    for (const pattern of e.exclude ?? []) add('hallucination', !new RegExp(pattern, 'u').test(answer + ' ' + sources.map(s => s.title + s.context).join(' ')), `found /${pattern}/`)
    for (const pattern of e.firstLine ?? []) add('condition', new RegExp(pattern, 'u').test(first), `first line lacks /${pattern}/: ${first.slice(0, 80)}`)
    for (const pattern of e.mention ?? []) add('condition', new RegExp(pattern, 'u').test(answer + ' ' + (response.criteria ?? []).join(' ')), `condition not reflected /${pattern}/`)
    if (e.ids) {
      const expected = new Set(sql(`SELECT w.id FROM team_work w JOIN teams t ON t.id=w.team_id JOIN team_users u ON u.id=w.assignee_id WHERE ${workWhere(resolve(e.ids), item.viewer ?? 'ceo').join(' AND ')}`).map(r => String(r.id)))
      const got = new Set((response.allRoutes ?? []).map(route => route.match(/^work\/(\d+)/u)?.[1]).filter(Boolean))
      add('ids', expected.size === got.size && [...expected].every(id => got.has(id)), `ids expected ${expected.size}, got ${got.size}`)
    }
    const s = e.sources
    if (s?.min) add('retrieval', sources.length >= s.min || (response.workSummary?.total ?? 0) >= s.min, `sources ${sources.length} < ${s.min}`)
  }
  // 자연어와 구조화 결과의 일치(질문과 무관한 공통 검사)
  if (Number.isInteger(total) && total > 0 && /찾지\s*못|없습니다/u.test(first)) add('answer', false, `total ${total} but says none`)
  if (total === 0 && /(?<![\d.])[1-9]\d*\s*건을\s*찾았/u.test(first)) add('answer', false, 'total 0 but claims results')
  const team = viewerTeam[item.viewer ?? 'ceo']
  if (team) {
    const leak = sources.filter(source => source.context && source.context !== team && source.context !== '개인 캘린더')
    add('permission', leak.length === 0, leak.length ? 'leak: ' + leak[0].context : 'ok')
  }
  const substantive = checks.some(c => ['fact', 'retrieval', 'ids', 'condition', 'hallucination'].includes(c.dimension))
  const verdict = checks.some(c => !c.ok) ? 'fail' : substantive ? 'pass' : 'review'
  return { verdict, checks }
}

const graded = cases.filter(item => byId[item.id]).map(item => {
  const r = byId[item.id]
  const o = overlay[item.id]
  const v2 = grade(item, r.response, o?.expect ?? item.expect ?? {})
  return { id: item.id, category: item.category, v1: r.pass ? 'pass' : 'fail', v2: v2.verdict, overlay: o?.reason ?? null, failed: v2.checks.filter(c => !c.ok) }
})
const count = (key, value) => graded.filter(g => g[key] === value).length
const summary = { set: setFile, today, executed: graded.length, v1Pass: count('v1', 'pass'), v2Pass: count('v2', 'pass'), v2Fail: count('v2', 'fail'), v2Review: count('v2', 'review'),
  changed: graded.filter(g => (g.v1 === 'pass') !== (g.v2 === 'pass')).map(g => `${g.id}:${g.v1}->${g.v2}`) }
console.log(JSON.stringify(summary, null, 1))
if (opt('--out')) writeFileSync(opt('--out'), JSON.stringify({ summary, cases: graded }, null, 1))
