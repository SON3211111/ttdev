// 결과 JSON의 실패를 원인 신호로 묶어 유형별 건수와 대표 사례만 출력합니다(전체 응답은 출력하지 않음).
// 사용: node analyze.mjs results/new.json [results/holdout.json ...] [--out results/failures.json]
import { readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const out = outIndex >= 0 ? args.splice(outIndex, 2)[1] : null
const results = args.flatMap(file => JSON.parse(readFileSync(file, 'utf8')).results.map(result => ({ ...result, file })))

// 실행 결과(경로·조회 기준·답변)에서 어느 계층의 문제인지 추정하는 신호입니다. 여러 신호가 붙을 수 있습니다.
function signals(result) {
  const r = result.response
  const answer = r.answer ?? ''
  const failed = new Set(result.checks.filter(check => !check.ok).map(check => check.dimension))
  const tags = []
  const leftover = (r.criteria ?? []).find(item => /^‘.+’ 포함$/u.test(item))
  if (r.mode === 'structured' && leftover && /찾지 못/u.test(answer)) tags.push('파서: 군더더기 단어가 검색어로 남아 0건')
  else if (r.mode === 'structured' && /선택한 조건에 맞는 업무를/u.test(answer)) tags.push('SQL/조건: 구조화 조회 0건')
  if (/^rag/u.test(r.mode ?? '') && result.checks.some(check => check.dimension === 'intent' && !check.ok)) tags.push('경로 선택: 구조화 질문이 원문 검색으로 감')
  if (r.outcome === 'low-score' && failed.has('clarify')) tags.push('리랭커/경로: 원문 검색 저점수로 불필요한 되묻기')
  else if (failed.has('clarify')) tags.push('대화/파서: 명확한 질문에 불필요한 되묻기')
  if (r.outcome === 'generation-unavailable' || (r.mode === 'rag' && r.ms > 9000)) tags.push('LLM: 생성·해석 대기 초과(응답 없음/지연)')
  if (/기간에 해당하는 원문을 열람 범위에서 찾지 못/u.test(answer)) tags.push('경로 선택: 기간 질문이 원문 검색으로 가서 없음 응답')
  if (failed.has('hallucination')) tags.push('환각/검색: 없는 대상에 무관한 원문 제시')
  if (failed.has('retrieval') && !tags.length) tags.push('검색: 조건 밖 원문 포함')
  if (failed.has('permission')) tags.push('권한: 다른 팀 원문 노출')
  if (r.kind === 'stats' && failed.has('fact')) tags.push('집계: 통계 경로가 질문 조건을 반영 못함')
  if (r.kind === 'clarification' && result.turns?.length) tags.push('문맥: 이전 대화 조건을 잇지 못함')
  if (!tags.length && failed.has('fact')) tags.push('답변: 수치·내용 불일치(기타)')
  if (!tags.length) tags.push('기타')
  return tags
}

// 심각도: 사실 오류(틀린 정보를 사실처럼 제시)를 표현·경로 오류보다 우선합니다.
function severity(result) {
  const r = result.response
  const answer = r.answer ?? ''
  const failed = result.checks.filter(check => !check.ok)
  const has = name => failed.some(check => check.dimension === name)
  const expectsData = (result.checks.some(check => check.dimension === 'fact' && /expected one of/u.test(check.detail))
    || result.checks.some(check => check.dimension === 'retrieval' && /sources \d+ </u.test(check.detail)))
  if (has('permission')) return '사실/보안: 권한 위반'
  if (has('hallucination')) return '사실 오류: 무관하거나 금지된 정보 제시'
  if (expectsData && /찾지\s*못|없습니다/u.test(answer) && !r.clarification) return '사실 오류: 실제 있는 데이터를 없다고 답함'
  if (has('fact') && /\d+\s*(?:건|명)/u.test(answer)) return '사실 오류: 틀린 수치'
  if (has('retrieval') && failed.some(check => /off-condition/u.test(check.detail))) return '사실 오류: 조건 밖 원문을 결과로 제시'
  if (!answer.trim()) return '완전성: 답변 없음(생성 실패·시간 초과)'
  if (has('clarify')) return '경로/표현: 불필요한 되묻기'
  return '경로/표현: 의도와 다른 응답(사실 단정 없음)'
}
// 실패 계층(주원인 1개). 경로 선택은 대부분 규칙 파서가 조회 조건을 만들지 못한 결과이므로 파서 원인을 우선 기록합니다.
function layer(result) {
  const r = result.response
  const leftover = (r.criteria ?? []).some(item => /^‘.+’ 포함$/u.test(item))
  if (result.turns?.length && !result.pass && (r.kind === 'clarification' || leftover || r.mode === 'rag')) return '문맥 처리'
  if (r.outcome === 'generation-unavailable' || (r.mode === 'rag' && r.ms > 9000 && !(r.answer ?? '').trim())) return 'LLM 생성·해석'
  if (leftover) return '규칙 파서(조건 추출)'
  if (/^rag/u.test(r.mode ?? '') && result.checks.some(check => check.dimension === 'intent' && !check.ok)) return '규칙 파서→검색 경로 선택'
  if (r.mode === 'context' || (r.kind === 'clarification' && r.outcome === 'clarify')) return '규칙 파서(의도 분류)'
  if (r.outcome === 'low-score') return 'RAG 검색·리랭커'
  if (r.kind === 'stats') return 'SQL 집계(조건 반영)'
  if (r.mode === 'structured') return 'SQL 조회·개체 해석'
  if (r.mode === 'rag') return result.checks.some(check => check.dimension === 'fact' && !check.ok) ? '답변 생성·템플릿' : 'RAG 검색·리랭커'
  if (r.mode === 'chat') return '대화 처리'
  return '기타'
}

const failures = results.filter(result => !result.pass)
const tally = fn => Object.entries(failures.reduce((map, item) => ({ ...map, [fn(item)]: (map[fn(item)] ?? 0) + 1 }), {}))
  .sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count, ofFailures: (100 * count / failures.length).toFixed(1) + '%', ofAll: (100 * count / results.length).toFixed(1) + '%' }))
const severities = tally(severity), layers = tally(layer)
console.log('\n심각도:'); for (const item of severities) console.log(`  ${item.count}건 (${item.ofFailures} / 전체 ${item.ofAll}) ${item.name}`)
console.log('계층:'); for (const item of layers) console.log(`  ${item.count}건 (${item.ofFailures} / 전체 ${item.ofAll}) ${item.name}`)
const groups = new Map()
for (const result of failures) for (const tag of signals(result)) {
  if (!groups.has(tag)) groups.set(tag, [])
  groups.get(tag).push(result)
}
const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)
console.log(`실행 ${results.length}건, 실패 ${failures.length}건 (${(100 * failures.length / Math.max(1, results.length)).toFixed(1)}%)`)
for (const [tag, list] of sorted) {
  console.log(`\n[${list.length}] ${tag}`)
  for (const item of list.slice(0, 3)) {
    const r = item.response
    console.log(`  - ${item.id} “${item.question}” → ${r.mode}:${r.kind ?? ''}:${r.outcome} ${r.ms}ms | ${(r.criteria ?? []).filter(c => /포함$/u.test(c)).join(',')} ${(r.answer ?? '').replace(/\s+/gu, ' ').slice(0, 90)}`)
  }
  if (list.length > 3) console.log(`  … 외 ${list.slice(3).map(item => item.id).join(', ')}`)
}
if (out) writeFileSync(out, JSON.stringify({ executed: results.length, failed: failures.length, severities, layers, groups: sorted.map(([tag, list]) => ({ tag, count: list.length,
  cases: list.map(item => ({ id: item.id, file: item.file, question: item.question, route: `${item.response.mode}:${item.response.kind ?? ''}:${item.response.outcome}`,
    answer: item.response.answer, severity: severity(item), layer: layer(item), failed: item.checks.filter(check => !check.ok) })) })) }, null, 1))
