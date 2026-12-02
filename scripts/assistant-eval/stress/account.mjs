// 평가 계정·업체 치환(A-2, 2026-12-02). 고정 평가(requirement·context·scope·verifier)를 다른 팀·역할 계정으로 다시 돌릴 때 쓴다.
// 환경변수: STRESS_EMAIL(기본 team5.member1@example.test), STRESS_CO1·STRESS_CO2(질문 속 KT·포스코DX를 바꿀 그 팀의 업체).
// 지정하지 않으면 기존 평가와 완전히 같다. 기대값은 계정마다 독립 SQL로 다시 계산한다(스크립트가 T·업체를 이 모듈에서 받는다).
import { sql } from './sql.mjs'

export const email = process.env.STRESS_EMAIL ?? 'team5.member1@example.test'
const row = sql(`SELECT u.id, u.team_id AS team, u.managed_team_id AS lead, u.is_admin AS admin, t.name AS teamName
  FROM team_users u LEFT JOIN teams t ON t.id=u.team_id WHERE u.email=N'${email.replace(/'/gu, "''")}'`)[0]
if (!row) { console.error('평가 계정을 찾을 수 없습니다'); process.exit(2) }
export const userId = row.id
export const T = row.team ?? null
export const accountLabel = `${email.replace(/@.*/u, '')}(${row.teamName ?? '소속 팀 없음'}${row.lead ? ' 팀장' : ''}${row.admin ? ' 관리자' : ''})`
export const CO1 = process.env.STRESS_CO1 ?? 'KT'
export const CO2 = process.env.STRESS_CO2 ?? '포스코DX'

// 받침 유무로 조사를 고른다. 영문 끝 글자는 기존 질문(KT·포스코DX)처럼 받침 없는 발음으로 본다.
const hasBatchim = word => { const c = word.at(-1).charCodeAt(0); return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 !== 0 }
const josa = { 랑: ['랑', '이랑'], 이랑: ['랑', '이랑'], 와: ['와', '과'], 과: ['와', '과'], 는: ['는', '은'], 은: ['는', '은'], 를: ['를', '을'], 을: ['를', '을'], 가: ['가', '이'], 이: ['가', '이'] }
export function swapCompanies(text) {
  if (CO1 === 'KT' && CO2 === '포스코DX') return text
  return text.replace(/(포스코DX|KT)(이랑|랑|와|과|는|은|를|을|가|이)?/gu, (_, name, particle) => {
    const next = name === 'KT' ? CO1 : CO2
    return next + (particle ? josa[particle][hasBatchim(next) ? 1 : 0] : '')
  })
}
export const companySql = name => `REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name.replace(/'/gu, "''")}'`
// 소속 팀이 없는 계정: ‘우리 팀’ 질문은 확정 답이 아니라 확인 질문이나 안내가 맞다(기대 집합 없음).
export const noTeam = T == null
export const confidentWorkAnswer = d => Boolean(d?.workSummary) && d.kind !== 'clarification' && !d.clarification
