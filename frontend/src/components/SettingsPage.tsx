// 설정 화면: 내 정보·화면 설정·보안·도움말, 관리자는 조직 관리.
// 머리글 프로필 메뉴(내 정보·화면 설정·보안·도움말)와 사이드바 '설정'·'조직 관리'가 열 부분을 정한다(settings-section.ts).
// 2026-12-21: 사이드바 '설정'을 다시 넣고, 내 정보·화면 설정·보안·도움말을 탭 없이 한 화면에 함께 보여 준다
// (넓은 화면: 두 열(왼쪽 내 정보·보안, 오른쪽 화면 설정·도움말, 아래 끝을 맞춤). 1366×768에서도 스크롤 없이 한 화면). 프로필 메뉴로 고르면 그 부분으로 스크롤한다.
// 화면 설정은 preferences.ts에 저장되어 이 브라우저에만 적용되고, 이름·비밀번호는 서버에 저장됩니다.
import { useEffect, type ReactNode } from 'react'
import { CalendarDays, Check, CircleHelp, House, LayoutGrid, ListChecks, Monitor, Moon, Palette, ShieldCheck, Sun, Type, UserRound } from 'lucide-react'
import { titleLabel, type TeamUser } from '../api/team'
import { todayOpenLabel } from './smartwork-data'
import { savePreferences, usePreferences, type CalendarStart, type FontSize, type StartPage, type ThemeChoice } from './preferences'
import { settingsTitles, useSettingsJump, useSettingsSection, type SettingsSection } from './settings-section'

// 한 화면 안의 부분 카드(제목은 카드 안에). id는 프로필 메뉴에서 고를 때 스크롤할 곳입니다.
function Part({ id, icon, note, className = '', children }: { id: SettingsSection; icon: ReactNode; note?: string; className?: string; children: ReactNode }) {
  return <section id={`settings-${id}`} className={`sw-set-card sw-set-part ${className}`} aria-labelledby={`settings-${id}-title`}>
    <h2 className="sw-set-part-title" id={`settings-${id}-title`}>{icon}{settingsTitles[id]}{note && <small>{note}</small>}</h2>
    {children}
  </section>
}

// 알림 탭은 2026-12-18에 뺐다: 알림은 업무 등록 창에서 업무마다 정하고, 새 업무는 늘 '3일 전'으로 시작한다.

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange: (value: T) => void
}) {
  return <div className="sw-set-choice" role="radiogroup" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}>
      {option.icon}{option.label}
    </button>)}
  </div>
}

function Row({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return <div className="sw-set-row">
    <div><strong title={text}>{title}</strong></div>
    {children}
  </div>
}

const themes: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
  { value: 'light', label: '라이트', icon: <Sun size={16} /> },
  { value: 'dark', label: '다크', icon: <Moon size={16} /> },
  { value: 'system', label: '시스템 설정', icon: <Monitor size={16} /> },
]

export default function SettingsPage({ user, orgAdmin, profile, password, assistant = true }: {
  user: TeamUser; orgAdmin?: ReactNode; profile: ReactNode; password: ReactNode; assistant?: boolean
}) {
  const preferences = usePreferences()
  const picked = useSettingsSection()
  const jump = useSettingsJump()
  // 정해 둔 부분이 없거나 관리자가 아닌데 조직 관리가 남아 있으면 관리자는 조직 관리, 나머지는 설정 한 화면을 연다.
  const section: SettingsSection = picked && (picked !== 'admin' || orgAdmin) ? picked : orgAdmin ? 'admin' : 'profile'
  const admin = section === 'admin'
  const team = user.membershipTeamId ? user.membershipTeamName ?? user.teamName : user.title === '프로' ? '소속 없음' : '회사'

  // 메뉴로 고른 부분으로 스크롤합니다. 내 정보는 맨 위라 화면 처음으로 갑니다. 새로고침(jump 0) 때는 움직이지 않습니다.
  useEffect(() => {
    if (!jump || admin) return
    document.getElementById(`settings-${section}`)?.scrollIntoView({ block: 'start', behavior: section === 'profile' ? 'auto' : 'smooth' })
  }, [jump, section, admin])

  return <div className="sw-settings">
    <header className="sw-page-intro">
      <h1 className="sw-page-title">{admin ? settingsTitles.admin : '설정'}</h1>
    </header>
    {admin ? <div className="sw-settings-content sw-card sw-module">{orgAdmin}</div> : <div className="sw-settings-all">
      <div className="sw-settings-col">
        <Part id="profile" icon={<UserRound size={17} aria-hidden="true" />}>
          <div className="sw-set-me">
            <span className="sw-set-avatar" aria-hidden="true">{user.name.trim().charAt(0)}</span>
            <div><strong>{user.name}</strong><small>{team} · {titleLabel(user)} · {user.email}</small></div>
          </div>
          {profile}
        </Part>

        <Part id="security" icon={<ShieldCheck size={17} aria-hidden="true" />} note="바꾸면 다시 로그인합니다.">
          {password}
          <div className="sw-set-policy">
            <strong>사내 보안 지침</strong>
            <ul>
              <li>고객사 정보와 업무보고는 사내 승인된 계정으로만 열람합니다.</li>
              <li>공용 PC에서는 사용 후 꼭 로그아웃하세요.</li>
              <li>비밀번호는 다른 사이트와 같게 쓰지 마세요.</li>
            </ul>
          </div>
        </Part>
      </div>

      <div className="sw-settings-col">
        <Part id="display" icon={<Palette size={17} aria-hidden="true" />} note="이 브라우저에만 저장됩니다.">
          <div className="sw-set-theme" role="radiogroup" aria-label="테마">
            {themes.map(theme => <button key={theme.value} type="button" role="radio" aria-checked={preferences.theme === theme.value}
              onClick={() => savePreferences({ theme: theme.value })}>
              <span className={`sw-theme-preview is-${theme.value}`} aria-hidden="true"><i /><b /><b /></span>
              <span className="sw-theme-label">{theme.icon}{theme.label}{preferences.theme === theme.value && <Check size={16} className="sw-theme-check" />}</span>
            </button>)}
          </div>
          <Row title="글자 크기" text="크게를 고르면 화면 전체 글자가 커집니다.">
            <Choice<FontSize> label="글자 크기" value={preferences.fontSize} onChange={fontSize => savePreferences({ fontSize })}
              options={[{ value: 'normal', label: '보통', icon: <Type size={14} /> }, { value: 'large', label: '크게', icon: <Type size={18} /> }]} />
          </Row>
          <Row title="첫 화면" text="포털에서 로그인했을 때 처음 열 화면입니다.">
            <Choice<StartPage> label="로그인 후 첫 화면" value={preferences.startPage} onChange={startPage => savePreferences({ startPage })}
              options={[{ value: 'portal', label: '포털 홈', icon: <House size={15} /> }, { value: 'workspaces', label: '워크스페이스', icon: <LayoutGrid size={15} /> }, { value: 'calendar', label: '캘린더', icon: <CalendarDays size={15} /> }, { value: 'today', label: todayOpenLabel, icon: <ListChecks size={15} /> }]} />
          </Row>
          <Row title="캘린더 보기" text="캘린더를 열 때 처음 보일 형식입니다.">
            <Choice<CalendarStart> label="캘린더 기본 보기" value={preferences.calendarView} onChange={calendarView => savePreferences({ calendarView })}
              options={[{ value: 'month', label: '월' }, { value: 'week', label: '주' }, { value: 'day', label: '일' }]} />
          </Row>
        </Part>

        <Part id="help" icon={<CircleHelp size={17} aria-hidden="true" />} className="sw-set-help-card">
          <dl>
            {assistant && <div><dt>업무 비서 ‘테크’</dt><dd>오른쪽 아래 ‘테크’ 버튼을 눌러 “오늘 할 일 알려줘”, “다음 주 견적 업무 보여줘”처럼 물어보세요.</dd></div>}
            <div><dt>새 업무 등록</dt><dd>캘린더에서 날짜를 누르거나 ‘새 업무 등록’ 버튼을 누릅니다.</dd></div>
            <div><dt>업무 상세</dt><dd>업무를 누르면 오른쪽에 요약이 열리고, ‘전체 상세’에서 메모·첨부·연계 회의를 봅니다.</dd></div>
            <div><dt>화면 설정</dt><dd>다크 모드·글자 크기 등은 이 브라우저에만 저장되므로 다른 PC에서는 다시 고릅니다.</dd></div>
          </dl>
        </Part>
      </div>
    </div>}
  </div>
}
