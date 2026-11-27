import { text, validate } from '../lib/validation.mjs'
import { extractConditions, periodLabel } from './assistant-work-query.mjs'
import { expressionSlots } from './assistant-slots.mjs'

const prompts = {
  intent: '업무, 회의, 보고서, 구성원 중 무엇을 확인할까요?',
  team: '어느 팀을 확인할까요? 팀 이름을 알려주세요.',
  period: '어느 기간을 확인할까요? 이번 주나 날짜를 알려주세요.',
  status: '모든 상태, 미완료, 완료 중 어떤 업무를 확인할까요?',
  subject: '어떤 기록을 확인할까요? 팀·업체·업무 제목 중 하나를 알려주세요.',
}
const newQuestion = /(?:보여|알려|찾아|조회|어떻게|왜|누구|몇\s*명|뭐\s*있)/u
// 명시적 조회 영역 + 건수 표현은 팀/대상 되물음의 답이 아니라 새 조회 요청이다.
const standaloneCount = question => expressionSlots(question).count
  && /업무|작업|일정|회의|결재|보고서|인원|직원|구성원|팀원/u.test(question)
const intentWord = /^(?:전체\s*)?(?:주간\s*(?:업무\s*)?보고서?|업무\s*보고서?|(?:일일|주간)?\s*회의\s*(?:록|보고서)?|보고서(?:\s*전체)?|(?:미완료\s*)?업무|일정|구성원\s*(?:명단)?|팀원\s*(?:명단)?|인원수|명단)(?:[?!.\s]*|\s*(?:요|보여줘|알려줘))$/u
// 되물은 값(팀·대상)이 아니라 다른 질문을 한 경우: 여러 단어이면서 물음표나 의문 어미가 있다.
const separateQuestion = /(?:했어|했나|됐어|돼요?|뭐야|뭐\s*있|언제|어디|누가|얼마)\s*[?？!.]*$/u
const periodReply = /^(?:오늘|내일|어제|(?:이번|다음|지난)\s*(?:주|달|월)|\d{1,4}(?:[./년월일\s-]+\d{1,2})+[일]?)\s*[?!.]?$/u

export function validateClarification(value) {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(prompts, value.field)) validate('clarification')
  return { field: value.field, question: text(value.question, 'clarification', 500, true) }
}

export function clarificationReply(question, field, answer = prompts[field]) {
  return { kind: 'clarification', answer, clarification: { question, field }, sources: [], unavailable: false }
}

export function continueQuestion(question, previous, today) {
  if (!previous || question.length > 80) return question
  if (['team', 'subject'].includes(previous.field) && standaloneCount(question)) return question
  if (previous.field === 'intent') {
    if (!intentWord.test(question)) return question
    const { team, period } = extractConditions(previous.question, { today })
    const selected = /^(?:구성원|팀원|명단)[?!.\s]*$/u.test(question) ? '구성원 명단' : question
    return [team, /^\d/u.test(period ?? '') ? period : periodLabel(period), selected].filter(Boolean).join(' ')
  }
  if (previous.field === 'status') {
    const status = question.replace(/[?!.\s]/gu, '')
    if (!/^(?:전체|모든상태|미완료|완료|진행중|대기)(?:만|요)?$/u.test(status)) return question
    return `${previous.question} ${status === '전체' ? '모든 상태' : status}`
  }
  if (previous.field === 'period' && !periodReply.test(question)) return question
  if (previous.field !== 'period' && (newQuestion.test(question) || intentWord.test(question))) return question
  if (previous.field !== 'period' && /\s/u.test(question.trim()) && separateQuestion.test(question.trim())) return question
  return `${question} ${previous.question}`
}

export async function interpretQuestion(question, today, signal) {
  try {
    const response = await fetch(new URL('/generate', process.env.AI_SERVICE_URL ?? 'http://ai:8000'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]),
      body: JSON.stringify({ interpretation: true, prompt: JSON.stringify({ question, today }) }),
    })
    if (!response.ok) return null
    const { response: output } = await response.json()
    const result = JSON.parse(output)
    if (result.action === 'clarify' && Object.hasOwn(prompts, result.field)) return { field: result.field }
    if (result.action !== 'rewrite' || typeof result.question !== 'string') return null
    const rewritten = result.question.trim()
    if (!rewritten || rewritten === question || rewritten.length > 500) return null
    const before = extractConditions(question, { today })
    const after = extractConditions(rewritten, { today })
    if (before.team && before.team.replace(/\s/gu, '') !== after.team?.replace(/\s/gu, '')) return null
    if (['person', 'period', 'exclude'].some(key => before[key] && before[key] !== after[key])) return null
    return { question: rewritten }
  } catch {
    return null
  }
}
