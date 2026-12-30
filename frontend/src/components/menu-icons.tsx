import type { ReactNode } from 'react'

// 메뉴·헤더·알림에 쓰는 아이콘(2026-12-30 사용자 요청): 한 가지 색으로 칠한 단순한 모양. 안쪽은 색을 겹치지 않고 뚫어서 나타낸다.
// 찾거나 누르는 데 필요한 곳에만 쓰고, 제목 옆 장식으로는 쓰지 않는다. 화살표·검색·닫기 같은 조작 표시는 Lucide 선 아이콘이다.
// 색은 글자색(currentColor)을 따르므로 고른 메뉴·어두운 화면에서 따로 맞출 것이 없다. 24×24 칸에 그린다.
type IconProps = { size?: number }

function Glyph({ size = 20, children }: IconProps & { children: ReactNode }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">{children}</svg>
}

/** 집 */
export const HomeIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M12 2.8 2.5 10.6V21h7v-6.5h5V21h7V10.6z" /></Glyph>
/** 겹쳐 놓인 팀 공간 두 장 */
export const WorkspaceIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M3 3h12.5v4H7v8.5H3zM9 9h12v12H9z" /></Glyph>
/** 일정이 있는 달력 */
export const CalendarIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M6.5 2.5H9v2h6v-2h2.5v2H21V9H3V4.5h3.5zM3 10.8h18V21H3zM13.5 13.8v4h4v-4z" /></Glyph>
/** 대기·진행·완료 칸에 쌓인 업무 */
export const WorkIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M3 3.5h5V20.5H3zM9.5 3.5h5v12h-5zM16 3.5h5V11h-5z" /></Glyph>
/** 한 조각을 뺀 원 그래프 */
export const DashboardIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M11 4a8.7 8.7 0 1 0 9 9h-9zM13 2.5a8.7 8.7 0 0 1 8.5 8.5H13z" /></Glyph>
/** 창이 있는 건물과 옆 건물 */
export const CompanyIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M3 3h10.5v18H10v-4H6.5v4H3zM5.7 6.2v2h1.8v-2zM9 6.2v2h1.8v-2zM5.7 11v2h1.8v-2zM9 11v2h1.8v-2zM15 9h6v12h-6z" /></Glyph>
/** 글이 적힌 보고서 */
export const ReportIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M4 2.5h11L20 7.5v14H4zM7.5 9.5v1.8h9V9.5zM7.5 13.2V15h9v-1.8zM7.5 16.9v1.8h5.5v-1.8z" /></Glyph>
/** 방패 안의 사람: 계정과 권한 */
export const AdminIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M12 2 20 5v6c0 5-3.2 8.8-8 11-4.8-2.2-8-6-8-11V5zM12 6.8a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zM7.8 16.6h8.4c-.5-2-2-3.2-4.2-3.2s-3.7 1.2-4.2 3.2z" /></Glyph>
/** 밀어서 맞추는 조절 막대 */
export const SettingsIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M2.5 6.5h19v2h-19zM2.5 15.5h19v2h-19z" /><circle cx="15.5" cy="7.5" r="3.4" /><circle cx="8.5" cy="16.5" r="3.4" /></Glyph>
/** 휴대폰 '전체' 탭 */
export const AllIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M3 3h7.8v7.8H3zM13.2 3H21v7.8h-7.8zM3 13.2h7.8V21H3zM13.2 13.2H21V21h-7.8z" /></Glyph>
/** 알림 종 */
export const BellIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M12 2.2a6.7 6.7 0 0 0-6.7 6.7v4.6L3.2 17.5h17.6l-2.1-4V8.9A6.7 6.7 0 0 0 12 2.2zM9 19h6a3 3 0 0 1-6 0z" /></Glyph>
/** 확인할 일 */
export const TaskIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M4 3.5h16v17H4zM10.7 17 6.6 12.9 8.1 11.4 10.7 14 15.9 8.6 17.4 10.1z" /></Glyph>
/** 기한 초과·주의 */
export const AlertIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19zM10.8 6.8h2.4v6.4h-2.4zM10.8 15h2.4v2.4h-2.4z" /></Glyph>
/** 문과 나가는 화살표 */
export const LogoutIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M3 3h9v2.4H5.4v13.2H12V21H3zM15.6 6.8 20.8 12l-5.2 5.2-1.7-1.7 2.3-2.3H8.5v-2.4h7.7l-2.3-2.3z" /></Glyph>
/** 휴지통 */
export const TrashIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M9 2.5h6v2h5.5V7h-17V4.5H9zM5 8.5h14l-1 13H6zM9.2 11.3v7.2H11v-7.2zM13 11.3v7.2h1.8v-7.2z" /></Glyph>
/** 연필 */
export const EditIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M15.8 3.4 20.6 8.2 8.4 20.4 3 21l.6-5.4z" /></Glyph>
/** 사람 추가 */
export const AddPersonIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M9.5 3.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM2 20.5C2 16.2 5 13.2 9.5 13.2s7.5 3 7.5 7.3zM17.8 5.5h2.2V8h2.5v2.2H20v2.5h-2.2v-2.5h-2.5V8h2.5z" /></Glyph>
/** 승인·완료 */
export const ApprovedIcon = ({ size }: IconProps) => <Glyph size={size}><path d="M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19zM10.7 17 6.6 12.9 8.1 11.4 10.7 14 15.9 8.6 17.4 10.1z" /></Glyph>
