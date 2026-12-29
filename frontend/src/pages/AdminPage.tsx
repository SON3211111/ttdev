import { useState } from 'react'
import { Network, ShieldCheck, Tags } from 'lucide-react'
import type { TeamUser } from '../api/team'
import OrgAdmin from './OrgAdmin'
import WorkCategoryAdmin from './WorkCategoryAdmin'
import SystemAdmin from './SystemAdmin'

// 관리(2026-12-29): 위쪽 탭으로 조직관리, 업무구분 관리, 시스템관리를 나눈다. 관리자는 모두, 직원은 권한을 받은 탭만 본다(서버도 같은 권한을 검사).
export default function AdminPage({ user, reloadTeams }: { user: TeamUser; reloadTeams: () => Promise<void> }) {
  const tabs = [
    ...user.canManageOrg ? [['org', '조직관리', Network] as const] : [],
    ...user.canManageWork ? [['work', '업무구분 관리', Tags] as const] : [],
    ...user.canManageSystem ? [['system', '시스템관리', ShieldCheck] as const] : [],
  ]
  const [picked, setPicked] = useState<'org' | 'work' | 'system'>()
  const tab = tabs.find(([name]) => name === picked)?.[0] ?? tabs[0]?.[0]
  return <div className="ttech-admin">
    <div className="ttech-admin-tabs" role="tablist" aria-label="관리">{tabs.map(([name, label, Icon]) =>
      <button key={name} type="button" role="tab" id={'admin-tab-' + name} aria-controls={'admin-pane-' + name} aria-selected={tab === name}
        onClick={() => setPicked(name)}><Icon size={17} aria-hidden="true" />{label}</button>)}</div>
    {tab && <div role="tabpanel" id={'admin-pane-' + tab} aria-labelledby={'admin-tab-' + tab}>
      {tab === 'org' ? <OrgAdmin reloadTeams={reloadTeams} user={user} /> : tab === 'work' ? <WorkCategoryAdmin /> : <SystemAdmin user={user} />}
    </div>}
  </div>
}
