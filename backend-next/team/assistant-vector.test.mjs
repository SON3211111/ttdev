import assert from 'node:assert/strict'
import test from 'node:test'
import { fuseRankings, indexChunks, mergeAssistantSources, vectorFilter, sourceFingerprint } from './assistant-vector.mjs'

test('벡터 검색 범위는 자기 개인 업무와 열람 가능한 팀으로 제한한다', () => {
  const own = { key: 'scope', match: { value: 'owner:3' } }
  assert.deepEqual(vectorFilter({ id: 3, teamId: null }), { should: [own] })
  assert.deepEqual(vectorFilter({ id: 3, teamId: 5 }), { should: [own, { key: 'scope', match: { value: 'team:5' } }] })
  assert.deepEqual(vectorFilter({ id: 3, isAdmin: true }), { should: [own, { key: 'kind', match: { value: 'team' } }] })
})

test('현재 원문과 일치하는 벡터만 키워드 결과와 합친다', () => {
  const exact = { route: 'work/5?team=2', title: '견적', context: '팀', date: '2026-11-01', excerpt: '업체명' }
  const similar = { ...exact, route: 'work/6?team=2', title: '출고', excerpt: '현재 원문' }
  const changed = { ...exact, route: 'work/7?team=2', excerpt: '수정된 원문' }
  const hits = [exact, similar, { ...changed, excerpt: '이전 원문' }, { ...exact, route: 'work/8?team=3' }]
    .map(source => ({ route: source.route, fingerprint: sourceFingerprint(source) }))
  assert.deepEqual(mergeAssistantSources([exact], [exact, similar, changed], hits), [exact, similar])
})

test('임베딩 문장에서 담당자·기간·상태를 빼고 회의록은 항목별로 나눈다', () => {
  const work = { route: 'work/5?team=2', title: '포스코 집진기 필터 견적', body: '포스코 · 백필터 1200개 교체',
    excerpt: '포스코 · 담당자 강도윤 · 기간 2026-11-01 ~ 2026-11-30 · 진행 중 · 백필터 1200개 교체' }
  assert.deepEqual(indexChunks(work), ['포스코 집진기 필터 견적\n포스코 · 백필터 1200개 교체'])
  const meeting = { route: 'team-reports?kind=weekly&date=2026-11-23&team=1', title: '2026-11-23 주간회의',
    excerpt: '안건: 송년회 예산\n결정: 1인당 5만원\n후속 조치: 장소 공지' }
  assert.deepEqual(indexChunks(meeting), ['안건: 송년회 예산', '안건: 송년회 예산\n결정: 1인당 5만원', '안건: 송년회 예산\n후속 조치: 장소 공지'])
})

test('키워드와 벡터 순위를 RRF로 합치고 양쪽에 있는 원문을 앞에 둔다', () => {
  assert.deepEqual(fuseRankings([['a', 'b', 'c'], ['c', 'd']]), ['c', 'a', 'b', 'd'])
  assert.deepEqual(fuseRankings([[], ['x']]), ['x'])
})

test('질문 기간은 Qdrant 날짜 필터로 적용한다', () => {
  assert.deepEqual(vectorFilter({ id: 3, teamId: 5 }, ['2026-11-23', '2026-11-29']).must,
    [{ key: 'day', range: { gte: 20261123, lte: 20261129 } }])
})
