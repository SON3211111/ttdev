// v2 채점기: run.mjs가 저장한 응답을 채점한다. v1 결과·기준(run.mjs, sets/new.json)은 바꾸지 않는다.
// 사용: STRESS_TODAY=2026-11-30 node grade-v2.mjs <세트.json> <결과.json> [--overlay sets/new.v2.json] [--out v2.json]
// 판정: fail(검사 하나라도 실패) > review(검증 근거 부족·자동 판정 불가·의미 검토 필요) > pass(실질 검사가 있고 모두 통과).
// 공통 규칙(문항과 무관):
//  - 업무 목록 응답은 workSummary(전체·상태별 건수)를 독립 SQL 정답과 비교한다.
//  - expect.work가 있으면 정답 업무 ID 집합과 모든 결과 페이지의 ID 집합, 실행 조건(context)과 기대 조건을 비교한다.
//  - 반환된 모든 업무 ID가 인증 계정의 열람 가능 집합에 속하는지, 개인 업무는 본인 소유인지 확인한다.
//  - 페이지 수집 오류·건수 불일치는 실패, 수집 한도 초과·수집 정보 없음은 review.
//  - 정답이 0건이면 원문 0개 + 전체 0건 또는 "없음" 의미 문장을 정답으로 본다. 자연어와 구조화 결과의 모순은 실패.
// 오버레이(공개 110문항 전용)는 문항별 사유와 함께 기대값을 보정한다. 비공개 검증셋에는 쓰지 않는다.
import { readFileSync, writeFileSync } from 'node:fs'
import { day, expectedWork, ranges, today, truth, viewerTeam, visibleWork, weekday } from './truth.mjs'
import { sql } from './sql.mjs'

const friday = day(4 - weekday)
const extraRanges = { dayAfterTomorrow: [day(2), day(2)], todayToFriday: [today, friday], upToFriday: ['1900-01-01', friday] }
const resolve = spec => JSON.parse(JSON.stringify(spec), (k, v) => k === 'range' && typeof v === 'string' && extraRanges[v] ? extraRanges[v] : v)
const rangeOf = value => Array.isArray(value) ? value : extraRanges[value] ?? ranges[value] ?? null
const accepted = (spec, viewer) => spec.sum ? [spec.sum.reduce((n, part) => n + truth(resolve(part), viewer)[0], 0)] : truth(resolve(spec), viewer)
const isWorkSpec = spec => Boolean(spec.work || spec.sum || spec.anyOf?.every(part => part.work))
const mentions = (answer, n, unit) => new RegExp(`(?<![\\d.])${n}\\s*${unit ?? '(?:건|명|개)'}`, 'u').test(answer)
const sayNone = /찾지\s*못|없습니다|없어요|0\s*건/u
const strip = answer => answer.replace(/^다음과 같이 이해하고 조회했습니다\.[^\n]*\n/u, '')
const squash = value => String(value ?? '').replace(/\s/gu, '')
const workId = route => route.match(/^(?:personal-)?work\/(\d+)/u)?.[1] ?? null
let companyNames = null
const isCompany = name => (companyNames ??= new Set(sql(`SELECT DISTINCT company FROM team_work WHERE company IS NOT NULL`).map(r => r.company))).has(name)

// 실행 조건(context: 제품이 실제 SQL에 넘긴 필터)의 정규화
function executed(context, viewer) {
  const team = context.team === '우리팀' ? viewerTeam[viewer] : context.team === '회사 전체' ? 'company' : context.team
  const keywordIsCompany = context.keyword && isCompany(context.keyword)
  const companies = context.companies?.length ? [...context.companies] : keywordIsCompany ? [context.keyword] : []
  const status = typeof context.status === 'object' && context.status ? [...context.status.include].sort().join('+')
    : context.overdue && ['open', 'overdue'].includes(context.status) ? 'overdue' : context.status
  const p = context.period
  const period = !p ? null : ranges[p] ?? (/^\d{4}-\d{2}-\d{2}$/u.test(p) ? [p, p] : /~/u.test(p) ? p.split('~').map(x => x || null) : [p, p])
  return { team: team ?? null, companies, keyword: keywordIsCompany ? null : context.keyword ?? null, exclude: context.exclude ?? null, status, period, field: context.dateField ?? null, person: context.name ?? null }
}

export function gradeCase(item, response, e = {}) {
  const viewer = item.viewer ?? 'ceo'
  const checks = [], unverified = []
  const add = (dimension, ok, detail) => checks.push({ dimension, ok, detail })
  const answer = strip(response.answer ?? '')
  const first = answer.split('\n')[0]
  const sources = response.sources ?? []
  const summary = response.workSummary
  const total = summary?.total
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
      const truthValues = accepted(spec, viewer)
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
    const s = e.sources
    if (s?.min) add('retrieval', sources.length >= s.min || (total ?? 0) >= s.min, `sources ${sources.length} < ${s.min}`)

    // ── 구조 검증(expect.work): 건수·상태별 건수·ID 집합·실행 조건 ──
    if (e.work) {
      const rows = expectedWork(resolve(e.work.spec), viewer)
      const want = { total: rows.length, byStatus: { done: 0, progress: 0, waiting: 0 } }
      for (const row of rows) want.byStatus[row.status]++
      if (!summary) unverified.push('구조화 업무 결과 없음')
      else {
        add('count', total === want.total, `total expected ${want.total}, got ${total}`)
        const statusOk = ['done', 'progress', 'waiting'].every(k => (summary.byStatus?.[k] ?? 0) === want.byStatus[k])
        add('status-count', statusOk, `byStatus expected ${JSON.stringify(want.byStatus)}, got ${JSON.stringify(summary.byStatus)}`)
        if (summary.countOnly) unverified.push('건수 응답: 원문 ID가 없어 ID 집합 미검증')
        else if (!response.paging) unverified.push('페이지 수집 정보 없음')
        else if (response.paging.capped) unverified.push('페이지 수집 한도 초과')
        else if (!response.paging.complete) add('paging', false, 'page collection failed: ' + response.paging.error)
        else {
          const got = (response.allRoutes ?? []).map(workId).filter(Boolean)
          add('paging', got.length === total, `collected ${got.length} of ${total}`)
          const expected = new Set(rows.map(r => r.id)), gotSet = new Set(got)
          const missing = [...expected].filter(id => !gotSet.has(id)), extra = [...gotSet].filter(id => !expected.has(id))
          add('ids', !missing.length && !extra.length && gotSet.size === got.length, `missing ${missing.length} [${missing.slice(0, 3)}], extra ${extra.length} [${extra.slice(0, 3)}], duplicates ${got.length - gotSet.size}`)
        }
      }
      const c = e.work.conditions
      if (c && !response.context) unverified.push('실행 조건(context) 없음')
      else if (c) {
        const x = executed(response.context, viewer)
        if ('team' in c) add('condition:team', squash(c.team === 'viewer' ? viewerTeam[viewer] : c.team) === squash(x.team), `team expected ${c.team}, executed ${x.team}`)
        if ('companies' in c) add('condition:company', [...c.companies].sort().join(',') === [...x.companies].sort().join(','), `companies expected [${c.companies}], executed [${x.companies}]`)
        if ('keyword' in c) add('condition:keyword', (c.keyword ?? null) === x.keyword, `keyword expected ${c.keyword}, executed ${x.keyword}`)
        if ('exclude' in c) add('condition:exclude', (c.exclude ?? null) === x.exclude, `exclude expected ${c.exclude}, executed ${x.exclude}`)
        if ('status' in c) add('condition:status', c.status === x.status, `status expected ${c.status}, executed ${x.status}`)
        if ('period' in c) {
          const wantRange = c.period ? rangeOf(c.period) : null
          add('condition:period', JSON.stringify(wantRange) === JSON.stringify(x.period), `period expected ${JSON.stringify(wantRange)}, executed ${JSON.stringify(x.period)}`)
        }
        if ('field' in c) add('condition:field', c.field === x.field, `date field expected ${c.field}, executed ${x.field}`)
      }
    }
  }
  if (e.review) unverified.push('의미 검토 필요: ' + e.review)

  // ── 모든 결과 페이지의 접근 가능 ID·개인 업무 소유자(문항과 무관한 공통 검사) ──
  const returned = [...new Set([...(response.allRoutes ?? []), ...sources.map(s => s.route)])].filter(r => workId(r))
  if (returned.length) {
    const visible = visibleWork(viewer)
    const outside = returned.filter(r => !visible.has(workId(r)))
    add('permission', outside.length === 0, outside.length ? `not visible to ${viewer}: ${outside.slice(0, 3)}` : `all ${returned.length} visible`)
    const foreignPersonal = returned.filter(r => r.startsWith('personal-work/') && visible.get(workId(r))?.owner == null)
    add('personal', foreignPersonal.length === 0, foreignPersonal.length ? `personal work not owned by ${viewer}: ${foreignPersonal.slice(0, 3)}` : 'ok')
  }
  // v1과 같은 팀 이름 기반 검사도 유지한다.
  const team = viewerTeam[viewer]
  if (team && viewer in { lead1: 1, member1: 1 }) {
    const leak = sources.filter(source => source.context && source.context !== team && source.context !== '개인 캘린더')
    if (leak.length) add('permission', false, 'leak: ' + leak[0].context)
  }
  // 자연어와 구조화 결과의 일치
  if (Number.isInteger(total) && total > 0 && /찾지\s*못|없습니다/u.test(first)) add('answer', false, `total ${total} but says none`)
  if (total === 0 && /(?<![\d.])[1-9]\d*\s*건을\s*찾았/u.test(first)) add('answer', false, 'total 0 but claims results')
  const substantive = checks.some(c => ['fact', 'retrieval', 'ids', 'count', 'status-count', 'hallucination'].includes(c.dimension) || c.dimension.startsWith('condition'))
  if (!substantive) unverified.push('사실·원문 검사 없음')
  const verdict = checks.some(c => !c.ok) ? 'fail' : unverified.length ? 'review' : 'pass'
  return { verdict, checks, unverified }
}

// ── CLI ──
if (/(?:^|[\\/])grade-v2\.mjs$/u.test(process.argv[1] ?? '')) {
  const args = process.argv.slice(2)
  const [setFile, resultFile] = args
  const opt = name => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : null }
  const { cases } = JSON.parse(readFileSync(setFile, 'utf8'))
  const { results } = JSON.parse(readFileSync(resultFile, 'utf8'))
  const overlay = opt('--overlay') ? JSON.parse(readFileSync(opt('--overlay'), 'utf8')).cases : {}
  const byId = Object.fromEntries(results.map(r => [r.id, r]))
  const graded = cases.filter(item => byId[item.id]).map(item => {
    const r = byId[item.id], o = overlay[item.id]
    const v2 = gradeCase(item, r.response, o?.expect ?? item.expect ?? {})
    return { id: item.id, category: item.category, v1: r.pass === undefined ? null : r.pass ? 'pass' : 'fail', v2: v2.verdict, overlay: o?.reason ?? null, failed: v2.checks.filter(c => !c.ok), unverified: v2.unverified }
  })
  const count = value => graded.filter(g => g.v2 === value).length
  const summary = { set: setFile, today, executed: graded.length, v1Pass: graded.filter(g => g.v1 === 'pass').length, v2Pass: count('pass'), v2Fail: count('fail'), v2Review: count('review'),
    changed: graded.filter(g => g.v1 && (g.v1 === 'pass') !== (g.v2 === 'pass')).map(g => `${g.id}:${g.v1}->${g.v2}`) }
  console.log(JSON.stringify(summary, null, 1))
  if (opt('--out')) writeFileSync(opt('--out'), JSON.stringify({ summary, cases: graded }, null, 1))
}
