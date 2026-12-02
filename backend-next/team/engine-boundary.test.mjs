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

const interpretation = ['assistant-frame.mjs', 'assistant-work-query.mjs', 'assistant-slots.mjs']
const verification = ['assistant-agent.mjs', 'assistant-polarity.mjs', 'assistant-requirements.mjs', 'assistant-exclusions.mjs']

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
const knownCouplings = [
  { id: 'purpose-delay', contains: 'const purpose = withoutExclusions(question)', count: 2,
    until: '4단계에서 교체: 지연·원인 목적 판별(historicalDelayLimit·trainedAnswer)을 하위 요청별 의미 명세로 옮긴다' },
  { id: 'compound-cue', contains: "/u.test(withoutExclusions(question))) {", count: 1,
    until: '4단계에서 교체: 접속어로 복수 요청을 고르는 단서를 구절 대응 검사·하위 요청 분해로 대신한다' },
  { id: 'only-cue', contains: '/u.test(withoutExclusions(normalized))) {', count: 1,
    until: '4단계에서 교체: 후속의 “만” 판단을 하위 요청의 조건 소유로 대신한다' },
  { id: 'llm-exclude-gate', contains: '!exclusionClauses(question).length) {', count: 1,
    until: '5단계 전 재검토: LLM 제외 역할 호출 조건. 원문에 제외 절이 없을 때만 부르는 게이트라 검증 쪽 판독을 조건으로 쓴다' },
  { id: 'companies-preload', contains: 'const possibleRelations = exclusionClauses(expanded).length', count: 1,
    until: '4단계에서 교체: 등록 업체 목록을 미리 읽을지 고르는 최적화 조건' },
  { id: 'llm-exclude-companies', contains: 'const flipped = mentionedCompanies(extracted.exclude.join', count: 1,
    until: '5단계 전 재검토: LLM이 고른 제외 업체를 등록 업체로 확인하는 매칭(검증 쪽 업체 매칭 사용)' },
  { id: 'josa-strip', contains: 'stripJosa(word)', count: 3,
    until: '유지 검토: 조사 떼기는 업무 정의가 아닌 표기 정리다. 업무 정의 모듈로 옮길지 4단계에서 정한다' },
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

// 하위 요청 분해 모듈(조정 계층)은 검증 쪽 제외 절 판독 결과에 의존한다. 4단계(복합 요청의 하위 요청별 조건 소유)에서 교체한다.
const knownModuleImports = {
  'assistant-work-requests.mjs': { 'assistant-agent.mjs': ['analyzeRequest', 'mentionedCompanies', 'statusOnlyReply', 'verifyCandidate'], 'assistant-exclusions.mjs': ['exclusionClauses', 'withoutExclusions'] },
}
test('양쪽을 모두 import하는 모듈은 알려진 조정 모듈뿐이고, 검증 쪽에서 가져오는 이름도 목록과 같다', () => {
  const both = Object.keys(graph).filter(f => !interpretation.includes(f) && !verification.includes(f)
    && graph[f].some(x => interpretation.includes(x)) && graph[f].some(x => verification.includes(x)))
  assert.deepEqual(both.sort(), ['assistant-work-requests.mjs', 'team-assistant.mjs'])
  for (const [file, allowed] of Object.entries(knownModuleImports)) {
    const source = readFileSync(join(dir, file), 'utf8')
    for (const target of verification) {
      const names = [...source.matchAll(new RegExp(String.raw`^import \{([^}]*)\} from '\./${target.replace('.', '\.')}'`, 'gmu'))].flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean)).sort()
      assert.deepEqual(names, (allowed[target] ?? []).slice().sort(), `${file} → ${target}`)
    }
  }
})
