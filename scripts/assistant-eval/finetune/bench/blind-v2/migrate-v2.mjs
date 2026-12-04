// 초안 §9 규칙을 정답(Codex gold.json·Claude claude-gold.mjs)에 똑같이 적용한다. 원본 gold.json은 고치지 않는다.
// org_target=headcount → members + output=count, org teams → scope 무시, report content → output=detail, 결재 ‘내 결재 대상’(V010) → approval=MINE.
export function migrate(r, { id } = {}) {
  const x = { ...r }
  if (x.action === 'org' && x.org_target === 'headcount') { x.org_target = 'members'; x.output = 'count' }
  if (x.action === 'org' && x.org_target === 'teams') delete x.scope
  if (x.action === 'report' && x.report_target === 'content') x.output = 'detail'
  if (id === 'V010' && x.action === 'meeting') { x.approval = 'MINE'; delete x.scope }
  return x
}
