// 업체 제외 해석(해석 쪽, 2026-12-02): 제외 대상 목록화·등록 업체/일반 낱말 분리·포함과 제외가 섞인 문장의 범위·미등록 업체명.
import test from 'node:test'
import assert from 'node:assert/strict'
import { exclusionTargets, searchTarget, unregisteredCompanies, workFiltersFromFrame } from './assistant-frame.mjs'

const registered = ['KT', '포스코DX', 'SK텔레콤', '현대오토에버', '삼성전자']
const sorted = list => [...list].sort()

test('접속어로 이은 여러 이름을 제외 대상으로 잡고 조사를 뗀다', () => {
  for (const q of ['KT랑 포스코DX 건은 빼고', 'KT, 포스코DX 제외', 'KT와 포스코DX를 제외하고']) {
    assert.deepEqual(sorted(exclusionTargets(q, registered).companies), ['KT', '포스코DX'], q)
    assert.deepEqual(exclusionTargets(q, registered).others, [], q)
  }
})

test('포함과 제외가 섞이면 제외 동사가 걸리는 범위까지만 제외로 잡는다', () => {
  assert.deepEqual(exclusionTargets('KT 빼고 포스코DX만', registered).companies, ['KT'])
  assert.deepEqual(exclusionTargets('KT 업무 중 포스코DX 건 빼고', registered).companies, ['포스코DX'])
  assert.deepEqual(exclusionTargets('KT 말고 나머지', registered).companies, ['KT'])
  // 포함 대상은 제외 목록에 들어가지 않는다.
  assert.equal(searchTarget('KT 업무 중 포스코DX 건 빼고', { spans: [] }, registered, ['포스코DX']).company, 'KT')
  assert.equal(searchTarget('KT 빼고 포스코DX만', { spans: [] }, registered, ['KT']).company, '포스코DX')
})

test('등록 업체와 일반 낱말이 섞인 제외는 업체 제외와 검색어 제외로 나눈다', () => {
  const t = exclusionTargets('KT랑 테스트 건 빼고', registered)
  assert.deepEqual(t.companies, ['KT'])
  assert.deepEqual(t.others, ['테스트'])
  const f = workFiltersFromFrame({ scope: 'my_team', status: 'open', intent: 'list', overdue: 0, date_field: 'none', target: null },
    { excludeCompanies: t.companies, excludeWords: t.others }, null)
  assert.deepEqual(f.excludeCompanies, ['KT'])
  assert.deepEqual(f.excludeWords, ['테스트'])
})

test('포함 업체는 검색어가 아니라 업체 필드다', () => {
  const f = workFiltersFromFrame({ scope: 'my_team', status: 'open', intent: 'list', overdue: 0, date_field: 'none', target: null, companies: ['KT'] }, {}, null)
  assert.deepEqual(f.companies, ['KT'])
  assert.equal(f.keyword, null)
})

test('업체로 보이는 미등록 이름은 찾아내고, 등록 업체·일반 표현은 넘긴다', () => {
  assert.deepEqual(unregisteredCompanies('우리 팀 가나다상사 미완료 업무 알려줘', registered), ['가나다상사'])
  assert.deepEqual(unregisteredCompanies('가나다 업체 업무 보여줘', registered), ['가나다'])
  for (const q of ['우리 팀 KT 업무', '다른 업체 진행 중 업무', '삼성 업체 업무']) assert.deepEqual(unregisteredCompanies(q, registered), [], q)
})

test('미등록 업체 판정은 소유격·일반 지칭어를 업체명으로 보지 않는다', () => {
  for (const q of ['현대오토에버 말고 나머지 고객사 진행 건 보여줘', '그 담당자의 업체 조건을 빼고 미완료 업무를 알려줘.', '기타 거래처 업무', '협력 업체 업무 보여줘']) {
    assert.deepEqual(unregisteredCompanies(q, registered), [], q)
  }
})

test('제외 동사는 앞쪽 대상에만 걸리고 뒤의 상태 낱말은 포함 조건이다', async () => {
  const { stateLock, exclusionStatusGuard } = await import('./assistant-frame.mjs')
  // 직접 작성한 같은 구조의 문장: 제외 대상(업체) + 제외 동사 + 상태·기간 낱말
  assert.equal(stateLock('SK텔레콤이랑 KT 빼고 우리 팀 진행 업무'), 'progress')
  assert.equal(stateLock('KT 빼고 대기 업무'), 'waiting')
  assert.equal(stateLock('삼성전자 제외하고 완료된 거'), 'done')
  assert.equal(stateLock('포스코DX 말고 이번 주 마감'), null)
  // 상태 낱말이 제외 대상일 때는 그대로 부정이다.
  assert.equal(stateLock('진행 업무 빼고 보여줘'), 'done+waiting')
  // 상태 낱말이 없는데 모델이 ‘○○ 빼고’ 꼴 상태를 냈으면 쓰지 않는다.
  const targets = { companies: ['포스코DX'], others: [] }
  assert.equal(exclusionStatusGuard('done+waiting', '포스코DX 말고 이번 주 마감', targets), 'none')
  assert.equal(exclusionStatusGuard('done+progress', '포스코DX 말고 이번 주 마감', targets), 'none')
  // 상태 낱말이 있거나 제외 대상이 없으면 바꾸지 않는다.
  assert.equal(exclusionStatusGuard('done+waiting', '진행 업무 빼고 보여줘', { companies: [], others: [] }), 'done+waiting')
  assert.equal(exclusionStatusGuard('open', '포스코DX 말고 이번 주 마감', targets), 'open')
})
