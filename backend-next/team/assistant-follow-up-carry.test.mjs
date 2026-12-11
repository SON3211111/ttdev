// 후속 조건 잇기(2026-12-11, R2 후속 실패): ‘그대로·그 상태로’, ‘거기’, ‘X 말고 Y로 바꿔’, ‘N일까지로 끊어’
import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalPeriod } from './assistant-canonical.mjs'
import { carryFollowUp, groundTeams } from './assistant-llm-v2-answer.mjs'

const today = '2026-12-04'
const ctxOf = ctx => () => ctx
const workCtx = { action: 'work', team: '우리팀', companies: ['네이버'], period: '2026-12-01~2026-12-31' }
const reportCtx = { action: 'report', team: '경영지원팀', companies: [], period: '2026-10-26~2026-10-26' }

test('‘그대로·그 상태로’면 모델이 비운 기간·업체를 앞 턴에서 잇는다', () => {
  const [r] = carryFollowUp([{ action: 'work', scope: 'my_team', team: '', period: 'none', period_text: '', include_companies: [] }], '업체랑 기간 그대로 두고 다른 사람이 맡은 것도 포함해줘', ctxOf(workCtx))
  assert.equal(r.period, 'previous')
  assert.deepEqual(r.include_companies, ['네이버'])
  const [s] = carryFollowUp([{ action: 'work', scope: 'my_team', team: '', period: 'none', period_text: '', include_companies: ['네이버'], sort: 'due_desc' }], '그 상태로 기한 더 늦은 것부터', ctxOf(workCtx))
  assert.equal(s.period, 'previous')
})

test('잇는다는 말이 없거나 모델이 값을 적었거나 조회 종류가 다르면 그대로 둔다', () => {
  const plain = [{ action: 'work', scope: 'my_team', team: '', period: 'none', period_text: '', include_companies: [] }]
  assert.deepEqual(carryFollowUp(plain, '네이버 업무 보여줘', ctxOf(workCtx)), plain)
  const given = [{ action: 'work', scope: 'my_team', team: '', period: 'this_week', period_text: '이번 주', include_companies: ['KT'] }]
  assert.deepEqual(carryFollowUp(given, '그대로 이번 주 KT로', ctxOf(workCtx)), given)
  const other = [{ action: 'meeting', scope: 'my_team', team: '', period: 'none', period_text: '' }]
  assert.deepEqual(carryFollowUp(other, '그대로 회의록으로', ctxOf(workCtx)), other)
})

test('‘거기’면 비운 부서를 앞 턴 부서로 잇는다(우리 팀·회사 전체는 잇지 않는다)', () => {
  const [r] = carryFollowUp([{ action: 'report', scope: 'my_team', team: '', period: 'none', period_text: '' }], '거기 안 낸 사람은 몇 명인지 숫자만', ctxOf(reportCtx))
  assert.equal(r.team, '경영지원팀')
  const [s] = carryFollowUp([{ action: 'report', scope: 'my_team', team: '', period: 'none', period_text: '' }], '거기 안 낸 사람은', ctxOf({ ...reportCtx, team: '우리팀' }))
  assert.equal(s.team, '')
})

test('‘X 말고 Y’의 X는 부서 근거가 아니다', () => {
  const names = ['기업부설연구소', '경영지원팀', '평가검증팀']
  const [r] = groundTeams([{ action: 'report', team: '' }], names, '기업부설연구소 말고 경영지원팀 걸로 바꿔 봐', '평가검증팀')
  assert.equal(r.team, '경영지원팀')
})

test('‘…로 바꿔’ 후속은 같은 종류의 회의·업무보고 기간을 잇는다', () => {
  const { range } = canonicalPeriod({ action: 'report', period: 'none', period_text: '' }, { today, context: { action: 'report', period: '2026-10-26~2026-11-01' }, question: '기업부설연구소 말고 경영지원팀 걸로 바꿔 봐' })
  assert.deepEqual(range, { start: '2026-10-26', end: '2026-11-01' })
})

test('‘N일까지로 끊어’는 앞 턴 시작일을 두고 끝만 당긴다', () => {
  const context = { action: 'work', period: '2026-12-07~2026-12-11' }
  const ask = question => canonicalPeriod({ action: 'work', period: 'none', period_text: '9일까지', date_field: 'due' }, { today, context, question }).range
  assert.deepEqual(ask('금요일까진 말고 9일까지로 끊어야겠다'), { start: '2026-12-07', end: '2026-12-09' })
  assert.deepEqual(ask('9일까지 마감인 거 다 보여줘'), { end: '2026-12-09' })
})
