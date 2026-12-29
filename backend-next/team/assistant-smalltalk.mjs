import { query } from '../db/db.mjs'
import { canViewAll } from './team-auth.mjs'

// 업무 조회가 아닌 대화(인사·감사·기능 질문·잡담·민감 정보)를 모델 없이 바로 답합니다.
// 업무 단어가 섞인 문장은 여기서 처리하지 않고 기존 조회로 보냅니다(예: "점심 미팅 일정").
const workWords = /업무|일정|회의|보고|결재|팀|부서|인원|직원|사원|담당|마감|견적|납품|프로젝트|TSK-|완료|진행|대기|지연|미팅|고객|업체/iu
const kinds = [
  ['sensitive', /연봉|급여|월급|성과급|인사\s*고과|평가\s*점수|비밀\s*번호|패스워드|password|주민\s*(?:등록)?\s*번호|계좌\s*번호|개인\s*정보/iu],
  ['greeting', /^(?:안녕(?:하세요|하십니까)?|반가워요?|반갑습니다|좋은\s*(?:아침|하루)(?:이에요|입니다)?|ㅎㅇ|하이|헬로|hi|hello)(?:[\s,!.~?ㅎㅋ^]+(?:반가워요?|반갑습니다|좋은\s*아침|오늘도\s*잘\s*부탁해(?:요)?))*[\s,!.~?？ㅎㅋ^]*$/iu],
  ['thanks', /^(?:고마워(?:요)?|고맙습니다|감사(?:해요|합니다)?|땡큐|thanks?|thank\s*you|ㄱㅅ|수고(?:했어|하셨습니다|해요)?|덕분에\s*살았어)/iu],
  ['ability', /(?:뭐|무엇|뭘|(?:어떤|무슨)\s*(?:일|것|거|기능))\s*(?:을|를)?\s*(?:할\s*수\s*있|도와\s*줄\s*수|해\s*줄\s*수)|무슨\s*기능|기능\s*(?:이\s*)?뭐|어떻게\s*(?:써|사용|물어)|너는?\s*누구|자기\s*소개/u],
  ['bye', /^(?:잘\s*가|바이|bye|다음에\s*봐|이만\s*(?:갈게|끝)|끝|종료)/iu],
  ['offtopic', /날씨|점심|저녁|메뉴|맛집|주식|코인|환율|뉴스|농담|노래|영화|게임|운세|로또/u],
]

export function smallTalkKind(question) {
  const value = question.trim()
  if (value.length > 60) return null
  for (const [kind, pattern] of kinds) {
    if (!pattern.test(value)) continue
    if (kind === 'sensitive') return kind
    if (workWords.test(value) && kind !== 'thanks') return null
    return kind
  }
  return null
}

const honorific = user => `${user.name}${user.title ? ' ' + (user.titleName ?? user.title) : ''}님`

async function todayCounts(db, user, today) {
  const [row] = await query(db, `SELECT
      SUM(CASE WHEN w.due_date=@today THEN 1 ELSE 0 END) AS dueToday,
      SUM(CASE WHEN w.due_date<@today THEN 1 ELSE 0 END) AS overdue
    FROM team_work w
    WHERE w.status<>'DONE' AND w.deleted_at IS NULL AND (w.personal_owner_id=@owner OR (w.personal_owner_id IS NULL AND ((@allTeams=1 AND w.team_id IS NOT NULL) OR w.team_id=@team)))`,
  { today, owner: user.id, team: user.teamId ?? null, allTeams: canViewAll(user) ? 1 : 0 })
  return { dueToday: row?.dueToday ?? 0, overdue: row?.overdue ?? 0 }
}

const examples = '“오늘 회사 전체 업무 어떻게 돼?”, “기술영업1팀 이번 주 보고서”, “삼성전자 견적 건 어떻게 됐어?”'

export async function smallTalkReply(db, user, question, today) {
  const kind = smallTalkKind(question)
  if (!kind) return null
  const reply = answer => ({ kind: 'help', answer, sources: [], unavailable: false })
  if (kind === 'sensitive') {
    return reply('급여·비밀번호·개인정보 같은 민감한 정보는 AI 비서가 조회하거나 알려드리지 않습니다. 필요하시면 담당 부서나 관리자에게 문의해 주세요.')
  }
  if (kind === 'thanks') return reply('도움이 되었다니 다행입니다. 더 확인하실 업무가 있으면 편하게 말씀해 주세요.')
  if (kind === 'bye') return reply('수고하셨습니다. 필요하실 때 언제든 다시 불러 주세요.')
  if (kind === 'offtopic') {
    return reply(`그 질문은 사내 업무 기록 밖의 내용이라 제가 정확히 답해 드리기 어렵습니다. 업무·회의·보고서·조직 정보라면 바로 찾아 드릴게요. 예: ${examples}`)
  }
  if (kind === 'ability') {
    return reply([
      `저는 t&tech 업무 비서입니다. ${honorific(user)}이 열람할 수 있는 기록 안에서 다음을 바로 찾아 드립니다.`,
      '· 업무: 회사·팀·담당자별 오늘/이번 주 업무, 마감 임박·지연 업무',
      '· 보고서·회의: 주간 업무보고, 일일·주간 회의 결정 사항, 결재 대기',
      '· 조직: 팀 구성원과 인원수',
      '· 기록 검색: 업체·주제로 관련 업무와 회의록 찾기(원문 링크 포함)',
      `처음이시라면 ${examples}처럼 물어보세요.`,
    ].join('\n'))
  }
  // 인사: 오늘 바로 챙길 업무 수를 함께 알려 줍니다(열람 가능한 범위의 미완료 업무 기준).
  const counts = await todayCounts(db, user, today).catch(() => null)
  const status = counts
    ? counts.dueToday || counts.overdue
      ? ` 지금 확인하실 수 있는 업무 중 오늘 마감이 ${counts.dueToday}건, 기한이 지난 미완료 업무가 ${counts.overdue}건 있습니다.`
      : ' 오늘 마감이거나 기한이 지난 미완료 업무는 없습니다.'
    : ''
  return reply(`안녕하세요, ${honorific(user)}.${status} 무엇을 도와드릴까요? 예: ${examples}`)
}
