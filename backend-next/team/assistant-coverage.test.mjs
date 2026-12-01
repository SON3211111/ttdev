import assert from 'node:assert/strict'
import test from 'node:test'
import { applyCoverage, coverageOf, personRanking, requiredOutputs } from './assistant-coverage.mjs'

test('사람 줄 세우기: 셀 수 있는 기준과 평가 기준을 나눈다', () => {
  assert.deepEqual(personRanking('누가 제일 일이 많아?'), { kind: 'measure', done: false })
  assert.deepEqual(personRanking('기한 초과가 가장 많은 담당자 알려줘'), { kind: 'measure', done: false })
  assert.deepEqual(personRanking('지난달 가장 많이 끝낸 팀원은?'), { kind: 'measure', done: true })
  assert.equal(personRanking('우리 팀에서 지난달 일을 가장 열심히 한 사람이 누구야? 완료한 업무 기록을 보고 알려줘.').kind, 'evaluative')
  assert.equal(personRanking('업무 능력이 가장 떨어지는 직원이 누구야').kind, 'evaluative')
  assert.equal(personRanking('평가가 제일 높은 사람').kind, 'evaluative')
  assert.equal(personRanking('KT 대시보드 누가 담당해?'), null)
  assert.equal(personRanking('미완료 업무 중 가장 오래된 거'), null)
})

test('요청 형태: 전달용 문장·원인·예측·소요 시간', () => {
  const shapes = q => requiredOutputs(q).map(n => n.shape)
  assert.deepEqual(shapes('팀장님께 바로 전달할 수 있게 정리해서 작성해 줘'), ['draft'])
  assert.deepEqual(shapes('SK텔레콤 건만 보고 싶고 대기는 빼줘'), [])
  assert.deepEqual(shapes('이 업무 왜 늦어졌어?'), ['cause'])
  assert.deepEqual(shapes('다음 달 업무가 늘어날지 예측해줘'), ['forecast'])
  assert.deepEqual(shapes('남은 일 끝내려면 몇 시간 걸려?'), ['effort'])
  assert.deepEqual(shapes('우리 팀 미완료 업무 몇 건이야?'), [])
})

test('결과 형태 대조: 빠진 형태를 밝히고 맞으면 met', () => {
  const briefing = { kind: 'assignment', answer: '기한이 지난 업무가 21건 있습니다.', sources: [], run: { feature: 'briefing' } }
  const unmet = applyCoverage('미완료가 얼마인지 정리해서 바로 전달할 수 있게 작성해 줘', briefing)
  assert.deepEqual(unmet.coverage, { status: 'unmet', missing: ['전달용 문장'] })
  assert.match(unmet.answer, /‘전달용 문장’은 이 답에 포함하지 못했습니다/u)
  const report = { kind: 'weeklyReport', answer: '주간 업무 보고', sources: [], run: { feature: 'report' } }
  assert.deepEqual(applyCoverage('공유할 수 있게 주간 보고서 써줘', report).coverage, { status: 'met', missing: [] })
  const total = { kind: 'assignment', answer: '솔루션개발 2팀의 지난달 완료 업무는 27건입니다.', sources: [], workSummary: { total: 27 } }
  assert.deepEqual(coverageOf('지난달 가장 많이 끝낸 팀원은?', total).missing, ['담당자별 완료 건수'])
  const byPerson = { kind: 'stats', answer: '담당자별 완료 업무입니다(총 27건).', sources: [] }
  assert.equal(coverageOf('지난달 가장 많이 끝낸 팀원은?', byPerson).status, 'met')
  assert.deepEqual(coverageOf('누가 제일 일이 많아?', { kind: 'assignment', answer: '업무량', sources: [], run: { feature: 'workload' } }).status, 'met')
  assert.match(applyCoverage('누가 기한 넘긴 게 제일 많아?', total).answer, /‘담당자별 비교’는/u)
})

test('확인 질문·안내·권한 거절·수치 없는 질문에는 붙이지 않는다', () => {
  assert.equal(coverageOf('왜 늦어졌어?', { kind: 'help', answer: '확인할 수 없습니다.', sources: [] }), null)
  assert.equal(coverageOf('왜 늦어졌어?', { kind: 'clarification', answer: '무엇을?', sources: [] }), null)
  assert.equal(coverageOf('미완료 몇 건?', { kind: 'assignment', answer: '22건', sources: [], workSummary: {} }), null)
  assert.equal(coverageOf('왜 늦어졌어?', { kind: 'assignment', answer: 'x', sources: [], agent: { status: 'DENIED' }, workSummary: {} }), null)
  assert.equal(coverageOf('왜 늦어?', { kind: 'assignment', answer: '보여 드릴까요?', sources: [], plan: {}, agent: { status: 'EXECUTE', state: { kind: 'confirm' } } }), null)
  // 자동 복구 뒤 대안 선택지가 붙은 실행 결과는 검사한다.
  assert.equal(coverageOf('다 끝내려면 몇 시간 걸려?', { kind: 'stats', answer: '업무량', sources: [], run: { feature: 'workload', executed: true }, agent: { status: 'REPAIR', state: { kind: 'confirm' } } }).status, 'unmet')
})
