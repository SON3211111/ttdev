import { apiRequest } from './request'

export type Role = 'LEAD' | 'MEMBER'
// 직급 코드(2026-12-29): 목록과 이름은 서버의 job_titles 표에 있고, 화면에는 함께 오는 titleName을 보인다.
// 규칙에 쓰는 기본 직급의 코드는 이름을 바꿔도 '대표'·'본부장'·'팀장'·'프로' 그대로다.
export type Title = string
export type JobTitle = { code: Title; name: string; isSystem: boolean; usageCount: number }
export type TeamKind = 'SALES' | 'DEV' | 'TECH' | 'SUPPORT'
export type TeamUser = {
  id: number; name: string; email: string; role: Role; isAdmin: boolean; title: Title | null; titleName?: string | null
  // 관리 메뉴 권한(2026-12-29). 관리자는 둘 다 true로 온다.
  canManageOrg: boolean; canManageWork: boolean
  // 업무 권한(2026-12-29): 팀원 업무 수정·삭제(자기 팀 업무, 담당자 변경 포함), 다른 팀 업무 조회(읽기 전용).
  canManageTeamWork: boolean; canViewAllTeams: boolean
  // 다른 팀 회의록·주간보고 조회(2026-12-30). 업무 조회와 따로 준다.
  canViewAllMeetings: boolean; canViewAllReports: boolean
  // 주간보고 결재(2026-12-30): 팀 보고를 모아 종합 보고를 쓰고 결재한다.
  canApproveReports: boolean
  teamId: number | null; membershipTeamId: number | null; membershipTeamName?: string | null; managedTeamId: number | null; teamName: string; teamKind: TeamKind
}
export type TeamMember = Pick<TeamUser, 'id' | 'name' | 'role'> & { email?: string; title?: Title; titleName?: string | null; isAdmin?: boolean }
// setupRequired는 처음 설치(사용자 없음)이고, 이때 첫 사용자가 고를 팀 목록(teams)을 함께 받습니다.
// takenTitles는 이미 사용 중인 대표·본부장입니다(회사 전체에 각각 1명).
// assistant: AI 비서 켜짐 여부. 서버가 false를 보내면 비서 버튼·페이지·도움말을 숨긴다(예전 서버는 보내지 않아 켜짐으로 본다).
export type TeamSession = { user: TeamUser | null; setupRequired: boolean; setupTokenRequired?: boolean; teams?: { id: number; name: string }[]; takenTitles?: Title[]; assistant?: boolean }
/** 팀 고르기에 쓰는 이름만. 업무 건수가 든 Team은 다른 팀 업무 조회 권한이 있어야 전 팀이 온다. */
export type TeamName = Pick<Team, 'id' | 'name' | 'kind'>
export type Team = {
  id: number; name: string; kind: TeamKind; location: string; leadName: string | null; memberCount: number
  todayCount: number; overdueCount: number
}

export const uniqueTitles: Title[] = ['대표', '본부장']
// 화면 표기: 기술(기술영업), 개발(솔루션개발), 연구(기업부설연구소), 경영(경영지원). 내부 코드는 SALES·DEV·TECH·SUPPORT입니다.
export const teamKindLabels: Record<TeamKind, string> = { SALES: '기술', DEV: '개발', TECH: '연구', SUPPORT: '경영' }

// 관리자와 '다른 팀 업무 조회' 권한을 받은 직원은 다른 팀을 읽기 전용으로 볼 수 있습니다(직급은 권한과 무관, 2026-12-11).
export function canViewAll(user?: Pick<TeamUser, 'isAdmin' | 'canViewAllTeams'> | null) {
  return !!user && (user.isAdmin || user.canViewAllTeams)
}
export function canViewMeetings(user?: Pick<TeamUser, 'isAdmin' | 'canViewAllMeetings'> | null) {
  return !!user && (user.isAdmin || user.canViewAllMeetings)
}
// 결재하는 사람은 팀마다 보고를 확인해야 하므로 조회 권한을 따로 주지 않아도 본다(2026-12-30 사용자 결정).
export function canViewReports(user?: Pick<TeamUser, 'isAdmin' | 'canViewAllReports' | 'canApproveReports'> | null) {
  return !!user && (user.isAdmin || user.canViewAllReports || user.canApproveReports)
}

// '관리' 메뉴를 볼 수 있는지: 관리자이거나 조직관리·업무구분 관리 중 하나라도 받은 사람.
export function canOpenAdmin(user?: TeamUser | null) {
  return !!user && (user.canManageOrg || user.canManageWork)
}

// 화면에 보여줄 직급 표기. 관리자 권한이 있으면 "(관리자)"를 붙입니다.
export function titleLabel(user: { title?: Title | null; titleName?: string | null; isAdmin?: boolean; role?: Role }) {
  if (user.title === null && user.isAdmin) return '관리자'
  return (user.titleName ?? user.title ?? (user.role === 'LEAD' ? '팀장' : '프로')) + (user.isAdmin ? ' (관리자)' : '')
}

// 소속 팀이 없을 때의 표기: 관리자·대표·본부장은 '회사', 나머지는 '소속 없음'.
export const noTeamLabel = (user: Pick<TeamUser, 'title'>) => user.title === null || uniqueTitles.includes(user.title) ? '회사' : '소속 없음'

// 다른 팀을 조회할 때만 ?team=ID를 붙입니다. 자기 팀 요청에는 붙이지 않습니다.
export function withTeam(path: string, teamId?: number | null) {
  return teamId ? path + (path.includes('?') ? '&' : '?') + 'team=' + teamId : path
}

export function teamGet<T>(path: string, signal?: AbortSignal) {
  return apiRequest<T>('/api/team/' + path, { signal })
}

export function teamWrite<T>(path: string, method: string, value?: object) {
  return apiRequest<T>('/api/team/' + path, { method, body: value === undefined ? undefined : JSON.stringify(value) })
}
