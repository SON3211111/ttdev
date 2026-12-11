// 다른 해석 버튼(2026-12-11, 사용자 결정): 모델이 같은 질문을 두 번 읽어 뜻이 갈리면 ‘질문을 다르게 이해할 수도 있어요’ 경고 대신
// 첫 해석으로 답하고, 두 번째 해석을 ‘○○ 보기’ 버튼으로 보인다. 버튼 이름은 두 번째 해석이 첫 해석과 다른 칸만으로 만든다.
// 두 해석은 모두 모델이 낸 것이고 서버는 보여 주기만 한다(질문을 해석하지 않음).
const WORDS = {
  action: { work: '업무', meeting: '회의록', report: '업무보고', org: '조직 정보' },
  report_target: { missing: '업무보고 미제출자', submitted: '업무보고 제출 현황', content: '업무보고 내용' },
  org_target: { members: '구성원 명단', teams: '부서 목록' },
  status: { all: '모든 상태', open: '미완료', done: '완료', progress: '진행 중', waiting: '대기' },
  date_field: { due: '마감일 기준', overlap: '기간에 걸친 것', completed: '완료일 기준' },
  output: { count: '건수', list: '목록', detail: '내용', group_count: '묶음별 건수' },
  scope: { my_team: '우리 팀', self: '내 것', company: '회사 전체' },
  meeting_kind: { any: '모든 회의', daily: '일일회의', weekly: '주간회의' },
  approval: { any: '모든 결재 상태', PENDING: '결재 대기', DRAFT: '초안', APPROVED: '승인 완료', MINE: '내가 결재할 것' },
  group_by: { none: '묶지 않고', person: '담당자별', company: '업체별', status: '상태별', team: '부서별' },
  sort: { none: '', due_asc: '마감 이른 순', due_desc: '마감 늦은 순', recent: '최근 순' },
}
const ORDER = ['action', 'report_target', 'org_target', 'scope', 'team', 'person', 'include_companies', 'exclude_companies', 'keyword',
  'period', 'date_field', 'status', 'overdue', 'meeting_kind', 'approval', 'group_by', 'output', 'sort']
const MAX = 40

// first·other: 모델 요청 둘. periodText(r): 그 요청의 확정 기간을 사람 말로(없으면 '기간 없이'). 다른 점이 없거나 말로 못 하면 null.
export function readingLabel(first, other, { periodText = () => null } = {}) {
  const same = key => JSON.stringify(first[key] ?? null) === JSON.stringify(other[key] ?? null)
  const parts = []
  for (const key of ORDER) {
    if (key === 'period') { const a = periodText(first), b = periodText(other); if (a !== b && b) parts.push(b); continue }
    if (same(key)) continue
    const value = other[key]
    if (key === 'action') { if (!['report', 'org'].includes(value) || other.report_target === 'none' && other.org_target === 'none') parts.push(WORDS.action[value]); continue }
    if (key === 'team') { if (String(value ?? '').trim()) parts.push(String(value).trim()); continue }
    if (key === 'person') { if (String(value ?? '').trim()) parts.push(`${String(value).trim()}님`); continue }
    if (key === 'include_companies') { if (value?.length) parts.push(value.join('·')); continue }
    if (key === 'exclude_companies') { if (value?.length) parts.push(`${value.join('·')} 빼고`); continue }
    if (key === 'keyword') { if (String(value ?? '').trim()) parts.push(`‘${String(value).trim()}’ 포함`); continue }
    if (key === 'overdue') { if (value) parts.push('기한 초과'); continue }
    const word = WORDS[key]?.[value]
    if (word) parts.push(word)
  }
  if (!parts.length) return null
  let label = `${parts.join(' · ')} 보기`
  while (label.length > MAX && parts.length > 1) { parts.pop(); label = `${parts.join(' · ')} 보기` }
  return label.length > MAX ? null : label
}
