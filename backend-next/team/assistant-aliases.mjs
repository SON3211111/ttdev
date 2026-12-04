// 업체·직원 별칭(2026-12-04, 스키마 v2). 원본: assistant-aliases.json(Codex 조사, 업체 별칭·위험 별칭 목록).
// 업체: 등록 업체(team_work.company)에 있는 정식 이름의 별칭만 쓴다. 위험 목록 중 영문 별칭은 낱말 경계 확인(companiesInQuestion)으로 쓰고,
//   한글 위험 별칭(카이·삼바·한전·기아차·현대중공업 등)과 법인 표지만인 말은 자동으로 쓰지 않는다. 다른 정식 이름과 같은 별칭도 뺀다.
// 직원: 원본의 직원 별칭은 회사 전체에서 겹친다(김지우 7명). 그래서 실행할 때 보는 사람의 열람 범위 직원 목록으로 만든다:
//   ‘도윤씨·도윤님·도윤 씨·도윤 님’ → 강도윤, 그 범위에 같은 이름(성 뺀 이름)이 하나뿐일 때만. 이름만(‘하늘’)은 일반 낱말과 겹쳐 쓰지 않는다.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// webpack(next dev)이 new URL(..., import.meta.url)을 모듈로 바꿔 readFileSync가 실패한다(2026-12-04 서버 연결 때 로그인까지 500).
// nlu/runtime/paths.mjs처럼 실행 디렉터리 기준으로 찾는다(서버: /app, 저장소 루트·테스트: backend-next).
// 학습 데이터 도구처럼 다른 폴더에서 실행하면 위쪽 폴더로 올라가며 찾는다.
const ancestors = dir => { const out = []; for (let d = resolve(dir); ; d = dirname(d)) { out.push(d); if (dirname(d) === d) return out } }
const aliasFile = ancestors(process.cwd()).flatMap(dir => [join(dir, 'team', 'assistant-aliases.json'), join(dir, 'backend-next', 'team', 'assistant-aliases.json')]).find(existsSync)
  ?? resolve(process.cwd(), 'team', 'assistant-aliases.json')
const source = JSON.parse(readFileSync(join(aliasFile), 'utf8'))
const key = value => String(value).replace(/\s+/gu, '').toLowerCase()
const hasLatin = value => /[a-z]/iu.test(value)
const risky = new Set(source.risky.map(item => key(item.alias)))
const corporate = /^(?:\(주\)|주식회사|㈜)$/u

export function companyAliasesFor(companies) {
  const registered = new Map(companies.map(name => [key(name), name]))
  const out = {}
  for (const [name, aliases] of Object.entries(source.companies)) {
    const official = registered.get(key(name))
    if (!official) continue
    const kept = aliases.filter(alias => {
      const k = key(alias)
      if (!k || k === key(official) || corporate.test(alias.trim())) return false
      if (registered.has(k)) return false // 다른 등록 업체 이름과 같으면 별칭으로 쓰지 않는다
      if (risky.has(k) && !hasLatin(alias)) return false
      return true
    })
    if (kept.length) out[official] = [...new Set(kept)]
  }
  return out
}

// 성을 뗀 이름. 두 글자 성(남궁·황보 등)을 먼저 본다.
const doubleSurnames = ['남궁', '황보', '선우', '제갈', '독고', '사공', '서문', '동방', '어금', '망절']
export const givenName = name => doubleSurnames.some(s => name.startsWith(s) && name.length >= 3) ? name.slice(2) : name.slice(1)

// people: 보는 사람이 볼 수 있는 직원의 이름(팀 접미사 없는 이름). 세 글자 이상 한글 이름만 성을 뗀다.
export function personAliasesFor(people) {
  const names = [...new Set(people.map(name => String(name).replace(/\s+\([^)]*\)$/u, '').trim()))].filter(name => /^[가-힣]{3,4}$/u.test(name))
  const counts = names.reduce((m, name) => m.set(givenName(name), (m.get(givenName(name)) ?? 0) + 1), new Map())
  const out = {}
  for (const name of names) {
    if (counts.get(givenName(name)) !== 1 || names.includes(givenName(name))) continue
    if (givenName(name).length < 2) continue
    out[name] = ['씨', '님', ' 씨', ' 님'].map(tail => givenName(name) + tail)
  }
  return out
}
