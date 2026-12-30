// 주간 업무보고에서 볼 범위 고르기(2026-12-30 사용자 결정). 주차 목록과 그 주 현황이 같이 쓴다.
// 소속 팀이 있으면 우리 팀·전체 팀, 없으면 전체 팀만. 다른 팀 주간보고를 볼 수 있는 사람(teams가 옴)은 팀도 하나씩 고른다.
import type { TeamName } from '../api/team'
import PickMenu, { type PickItem } from './PickMenu'

export type Scope = 'own' | 'all' | number

export default function ReportScope({ current, label, ownTeamId, teams = [], notes, onPick }: {
  current: Scope | ''; /** 고른 것이 없을 때(보고를 읽는 중) 버튼에 쓸 범위 */ label: Scope; ownTeamId?: number; teams?: TeamName[]
  notes?: Partial<Record<'own' | 'all', string>>; onPick: (scope: Scope) => void
}) {
  const others = teams.filter(team => team.id !== ownTeamId)
  const items: PickItem[] = [
    ...(ownTeamId ? [{ value: 'own', name: '우리 팀', note: notes?.own }] : []),
    { value: 'all', name: '전체 팀', note: notes?.all },
    ...others.map(team => ({ value: String(team.id), name: team.name, group: ownTeamId ? '다른 팀' : '팀' })),
  ]
  if (items.length < 2) return null
  return <PickMenu name="볼 범위" plain className="sw-rp-scope" current={String(current)} label={items.find(item => item.value === String(label))?.name ?? '팀 선택'} items={items}
    onPick={value => onPick(value === 'own' || value === 'all' ? value : Number(value))} />
}
