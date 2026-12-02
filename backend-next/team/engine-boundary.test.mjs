// 해석기와 검증기 분리(P0-SPEC-SPLIT-01) 회귀 검사.
// - 해석 쪽 모듈은 검증 쪽 모듈에 (간접적으로도) 닿지 않는다. 검증 쪽 원문 판독 모듈은 해석 쪽에 닿지 않는다.
// - 팀 비서 모듈 사이에 순환 import가 없다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const graph = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.mjs') && !f.includes('.test.')).map(f => [f,
  [...readFileSync(join(dir, f), 'utf8').matchAll(/^(?:import|export)\s[^\n]*?\sfrom\s'\.\/([^']+)'/gmu)].map(m => m[1])]))
const reach = (start, seen = new Set()) => { for (const next of graph[start] ?? []) if (!seen.has(next)) { seen.add(next); reach(next, seen) } return seen }

const interpretation = ['assistant-frame.mjs', 'assistant-work-query.mjs', 'assistant-slots.mjs', 'assistant-work-requests.mjs', 'assistant-request-spec.mjs']
// 구절 대응 검사(4단계)는 검증 쪽이다. 해석 쪽(하위 요청 명세 포함)과 코드를 나누지 않는다.
const verification = ['assistant-agent.mjs', 'assistant-polarity.mjs', 'assistant-requirements.mjs', 'assistant-exclusions.mjs', 'assistant-phrase-coverage.mjs']

test('해석 쪽 모듈은 검증 쪽 모듈을 import하지 않는다', () => {
  for (const file of interpretation) assert.deepEqual([...reach(file)].filter(f => verification.includes(f)), [], file)
})

test('검증 쪽 모듈(검증기 assistant-agent 포함)은 해석 쪽 모듈을 import하지 않는다(예외 없음)', () => {
  for (const file of verification) assert.deepEqual([...reach(file)].filter(f => interpretation.includes(f)), [], file)
})

test('공유 업무 정의 모듈은 아무것도 import하지 않는다', () => {
  assert.deepEqual(graph['assistant-work-definitions.mjs'], [])
  assert.deepEqual(graph['assistant-exclusions.mjs'], [])
})

test('팀 비서 모듈 사이에 순환 import가 없다', () => {
  for (const file of Object.keys(graph)) assert.equal(reach(file).has(file), false, `${file}이(가) 자기 자신으로 돌아온다`)
})

test('조정 계층의 범위 판단은 검증 쪽 제외 절 파서를 쓰지 않는다', () => {
  const source = readFileSync(join(dir, 'team-assistant.mjs'), 'utf8')
  const scopeChange = source.match(/const scopeChange = [\s\S]*?\n  const /u)?.[0] ?? ''
  assert.ok(scopeChange.includes('companyScopeChange'), '범위 판단 구문을 찾지 못했다')
  assert.equal(/withoutExclusions|exclusionClauses/u.test(scopeChange), false)
})

// ── 알려진 결합(해석 판단이 검증 쪽 원문 파서를 쓰는 곳). 2026-12-02 기준 목록이며, 목록에 없는 새 결합이 생기면 실패한다. ──
// contains: 그 호출이 들어 있는 줄의 고유 구절(줄 번호 대신). count: 그 구절이 나타나는 횟수. until: 해소 시점.
// 4단계(2026-12-02)에서 해소: purpose-delay·compound-cue·only-cue·companies-preload는 해석 쪽 판독(assistant-frame의
// withoutExcludedTargets·exclusionMentioned)으로 바꿨다. 하위 요청 분해 모듈(assistant-work-requests)은 해석 쪽으로 옮겼다(아래 목록).
const knownCouplings = [
  { id: 'llm-exclude-gate', contains: '!exclusionClauses(question).length) {', count: 1,
    until: '5단계 전 재검토: LLM 제외 역할 호출 조건. 원문에 제외 절이 없을 때만 부르는 게이트라 검증 쪽 판독을 조건으로 쓴다' },
  { id: 'llm-exclude-companies', contains: 'const flipped = mentionedCompanies(extracted.exclude.join', count: 1,
    until: '5단계 전 재검토: LLM이 고른 제외 업체를 등록 업체로 확인하는 매칭(검증 쪽 업체 매칭 사용)' },
  { id: 'josa-strip', contains: 'stripJosa(word)', count: 3,
    until: '유지(4단계 결정): 해석 결과에 반영되지 못한 낱말을 표시·확인할 때 조사를 떼는 표기 정리다. 해석 판단(조건 결정)에는 쓰지 않는다' },
]
const watched = /\b(?:withoutExclusions|exclusionClauses|mentionedCompanies|stripJosa|namedStates|requirementSpec|requiredStates|requiredWindow|requiredDates|conditionNameTokens|polarityCheck)\(/u
// 원문 판독 결과를 쓰는 것이 본래 역할인 호출(검증·표시). 해석 판단이 아니므로 결합 목록에 넣지 않는다.
const verificationUses = ['scopeByText', 'polarityGuard', 'requirementCoverage']

test('조정 계층(team-assistant)의 검증 쪽 파서 사용은 알려진 결합 목록과 정확히 같다', () => {
  const lines = readFileSync(join(dir, 'team-assistant.mjs'), 'utf8').split('\n').filter(line => watched.test(line) && !/^\s*\/\//u.test(line))
  const unknown = lines.filter(line => !knownCouplings.some(c => line.includes(c.contains)) && !verificationUses.some(name => line.includes(name)))
  assert.deepEqual(unknown.map(line => line.trim().slice(0, 120)), [], '목록에 없는 새 결합')
  for (const c of knownCouplings) assert.equal(lines.filter(line => line.includes(c.contains)).length, c.count, `${c.id}: 횟수가 바뀌었다(${c.until})`)
})

// 요청 분석 조정 모듈은 검증 쪽 요청 분석과 실행 전 검사만 부른다(해석 쪽 분해 모듈은 검증 쪽을 import하지 않는다).
const knownModuleImports = {
  'assistant-request-analysis.mjs': { 'assistant-agent.mjs': ['analyzeRequest', 'verifyCandidate'] },
}
test('양쪽을 모두 import하는 모듈은 알려진 조정 모듈뿐이고, 검증 쪽에서 가져오는 이름도 목록과 같다', () => {
  const both = Object.keys(graph).filter(f => !interpretation.includes(f) && !verification.includes(f)
    && graph[f].some(x => interpretation.includes(x)) && graph[f].some(x => verification.includes(x)))
  assert.deepEqual(both.sort(), ['assistant-request-analysis.mjs', 'team-assistant.mjs'])
  for (const [file, allowed] of Object.entries(knownModuleImports)) {
    const source = readFileSync(join(dir, file), 'utf8')
    for (const target of verification) {
      const names = [...source.matchAll(new RegExp(String.raw`^import \{([^}]*)\} from '\./${target.replace('.', '\.')}'`, 'gmu'))].flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean)).sort()
      assert.deepEqual(names, (allowed[target] ?? []).slice().sort(), `${file} → ${target}`)
    }
  }
})
