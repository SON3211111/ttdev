// 접근 판단: 해석된 요청 범위(회사 전체, 개인 업무의 소유자)와 인증 사용자의 열람 권한을 비교한다.
// 데이터 보호는 SQL 열람 조건(visibleTo)이 최종적으로 맡는다. 이 판단은 권한 밖 요청을 실행 전에 안내하기 위한 것이며
// 조회 범위를 넓히지 않는다(allow여도 SQL이 열람 가능한 행만 돌려준다).
import { canViewAll } from './team-auth.mjs'
import { extractConditions, personalRecordPattern } from './assistant-work-query.mjs'

const personalRecord = /개인\s*(?:업무|일정|캘린더|할\s*일)/gu
// 수식어를 찾을 때 이전 병렬 항목("팀 업무랑", "다른 팀 업무 말고")에서 멈춘다.
const coordinationEnd = /(?:이랑|랑|하고|와|과|및|말고|빼고|대신|그리고|또는|,|\/)$/u
const selfWord = /^(?:내|나|나의|제|저|저의|본인|본인의|내가|제가|자신의?)$/u
const othersWord = /팀원|직원|동료|타인|구성원|사람|남의|다른|모든|전체|전\s*직원/u

// '개인 업무' 명사구를 직접 수식하는 말로 소유자를 정한다. 수식어가 없으면 본인 개인 업무로 본다.
// people: 조직의 등록 이름 목록(소유자가 다른 사람인지 확인).
export function personalWorkOwner(question, viewerName = null, people = []) {
  let owner = null
  for (const match of question.matchAll(personalRecord)) {
    const before = question.slice(0, match.index).trim().split(/\s+/u).filter(Boolean)
    const words = []
    for (let i = before.length - 1; i >= 0 && words.length < 4; i--) {
      if (coordinationEnd.test(before[i])) break
      words.unshift(before[i])
    }
    if (words.some(word => selfWord.test(word))) { owner ??= 'self'; continue }
    const modifier = words.join(' ')
    const named = modifier ? extractConditions(modifier, { viewerName }) : {}
    const otherName = people.some(name => name !== viewerName && name.length >= 2 && modifier.includes(name))
    if (othersWord.test(modifier) || otherName || (named.person && named.person !== viewerName) || named.team) return 'others'
    owner ??= 'self'
  }
  return owner
}

// scope: 실행기와 같은 규칙(resolveWorkScope)으로 정한 요청 범위
export function accessDecision(user, { scope = null, personalOwner = null } = {}) {
  if (personalOwner === 'others') return { decision: 'deny', reason: 'personal-of-others', answer: '개인 업무는 등록한 본인만 열람할 수 있습니다.' }
  if (scope === 'company' && !canViewAll(user)) {
    return { decision: 'deny', reason: 'company-scope', answer: '회사 전체 업무를 열람할 권한이 없습니다. 소속 팀 업무와 본인 개인 업무를 조회할 수 있습니다.' }
  }
  return { decision: 'allow' }
}

export const mentionsPersonalRecord = question => personalRecordPattern.test(question)
