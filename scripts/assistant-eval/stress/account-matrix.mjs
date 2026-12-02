// A-2·A-3(2026-12-02): 고정 평가(requirement·verifier·context·scope)를 다른 팀·역할 계정으로 다시 돌린다.
// 사용: node with-demo-auth.mjs account-matrix.mjs [라벨]
// 팀이 있는 계정은 원래 문장(KT·포스코DX)과 그 팀 업체(미완료 건수 순위가 같은 2위·4위 업체)로 바꾼 문장을 둘 다 돌린다.
// 기대값은 각 스크립트가 계정마다 독립 SQL로 다시 계산한다. 소속 팀이 없는 계정은 ‘우리 팀’ 질문에 확정 답을 내지 않아야 통과다.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const label = process.argv[2] ?? 'accounts-20261202'
const dir = `results/${label}`
mkdirSync(dir, { recursive: true })
const accounts = [
  { id: 'team5.member1', role: '기준(솔루션개발 2팀 구성원)', variants: [['원문', null]] },
  { id: 'team1.member1', role: '다른 팀 구성원(기술영업 1팀)', variants: [['원문', null], ['팀 업체', ['현대자동차', 'LG화학']]] },
  { id: 'team6.member1', role: '다른 팀 구성원(경영지원팀)', variants: [['원문', null], ['팀 업체', ['신한은행', '대한항공']]] },
  { id: 'team2.lead', role: '팀장(기술영업 2팀)', variants: [['원문', null], ['팀 업체', ['두산에너빌리티', 'HD현대중공업']]] },
  { id: 'admin', role: '상위 권한(관리자, 소속 팀 없음)', variants: [['원문', null]] },
  { id: 'ceo', role: '업무 0건(대표, 소속 팀 없음)', variants: [['원문', null]] },
]
const suites = [['requirement', 'requirement-cases.mjs'], ['verifier', 'verifier-cases.mjs'], ['context', 'context-cases.mjs'], ['scope', 'scope-cases.mjs']]
const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
const rows = []
for (const account of accounts) for (const [variant, companies] of account.variants) {
  const env = { ...process.env, STRESS_EMAIL: `${account.id}@example.test`, ...(companies && { STRESS_CO1: companies[0], STRESS_CO2: companies[1] }) }
  const tag = `${account.id}-${companies ? 'team' : 'orig'}`
  const out = { account: account.id, role: account.role, variant, companies: companies ?? ['KT', '포스코DX'], pass: 0, total: 0, wrongConfident: 0, labelled: 0, counted: 0, confident: 0, suites: {} }
  for (const [name, script] of suites) {
    const file = `${dir}/${tag}-${name}.json`
    const r = spawnSync(process.execPath, [script, file], { encoding: 'utf8', env, maxBuffer: 1 << 26 })
    const last = String(r.stdout ?? '').trim().split('\n').at(-1)
    let summary = null
    try { summary = JSON.parse(last) } catch { summary = { error: `exit ${r.status}`, stderr: String(r.stderr ?? '').trim().slice(0, 160) } }
    if (summary.skipped) { out.suites[name] = { skipped: summary.skipped }; continue }
    const data = read(file)
    if (!data) { out.suites[name] = summary; continue }
    // 문항 단위: requirement·scope는 결과 행, verifier는 대상 문항의 결함 주입 턴 + 정상 턴, context는 턴.
    let units
    if (name === 'context') units = data.results.flatMap(s => s.turns.map(t => ({ pass: t.pass, label: t.verification, wrong: t.fails.some(f => /검산 완료/u.test(f)) })))
    else if (name === 'verifier') units = data.results.filter(x => x.kind === 'target').flatMap(x => [
      { pass: ['correct', 'repaired', 'blocked'].includes(x.normal.outcome), label: x.normal.verification, wrong: x.normal.outcome === 'wrongVerified' },
      { pass: x.pass, label: null, wrong: x.faulted.outcome === 'wrongVerified' }])
    else units = data.results.map(x => ({ pass: x.pass, label: x.verification, wrong: x.falseVerified || (x.fails ?? []).some(f => /검산 완료|확정 업무 답/u.test(f)) && ['verified', 'repaired'].includes(x.verification) }))
    const labelled = units.filter(u => u.label)
    const s = { pass: units.filter(u => u.pass).length, total: units.length, wrongConfident: units.filter(u => u.wrong).length,
      labelled: labelled.length, counted: labelled.filter(u => u.label === 'counted').length, confident: labelled.filter(u => ['verified', 'repaired'].includes(u.label)).length }
    out.suites[name] = s
    for (const key of ['pass', 'total', 'wrongConfident', 'labelled', 'counted', 'confident']) out[key] += s[key]
  }
  rows.push(out)
  console.log(`${account.id} ${variant}: ${out.pass}/${out.total} 틀린 확답 ${out.wrongConfident} 수치 대조만 ${out.counted}/${out.labelled} ${JSON.stringify(out.suites)}`)
}
writeFileSync(`${dir}/account-matrix.json`, JSON.stringify({ label, at: new Date().toISOString(), rows }, null, 1))
