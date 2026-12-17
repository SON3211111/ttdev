// 설정 화면: 왼쪽 메뉴(내 정보·화면·알림·보안·도움말, 관리자는 조직 관리)와 오른쪽 내용.
// 화면·알림 설정은 preferences.ts에 저장되어 이 브라우저에만 적용되고, 이름·비밀번호는 서버에 저장됩니다.
import { useState, type ReactNode } from 'react'
import { Bell, Building2, CalendarDays, Check, CircleHelp, LayoutGrid, ListChecks, Monitor, Moon, Palette, ShieldCheck, Sun, Type, UserRound } from 'lucide-react'
import { titleLabel, type TeamUser } from '../api/team'
import { alertOptions, todayOpenLabel } from './smartwork-data'
import { savePreferences, usePreferences, type CalendarStart, type FontSize, type StartPage, type ThemeChoice } from './preferences'

type Section = 'admin' | 'profile' | 'display' | 'alerts' | 'security' | 'help'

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
    <div><strong>{title}</strong>{text && <p>{text}</p>}</div>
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
  const [section, setSection] = useState<Section>(orgAdmin ? 'admin' : 'profile')
  const menu: { id: Section; label: string; icon: ReactNode }[] = [
    ...(orgAdmin ? [{ id: 'admin' as const, label: '조직 관리', icon: <Building2 size={18} /> }] : []),
    { id: 'profile', label: '내 정보', icon: <UserRound size={18} /> },
    { id: 'display', label: '화면', icon: <Palette size={18} /> },
    { id: 'alerts', label: '알림', icon: <Bell size={18} /> },
    { id: 'security', label: '보안', icon: <ShieldCheck size={18} /> },
    { id: 'help', label: '도움말', icon: <CircleHelp size={18} /> },
  ]
  const team = user.membershipTeamId ? user.membershipTeamName ?? user.teamName : user.title === '프로' ? '소속 없음' : '회사'
  const alerts = preferences.alerts

  return <div className="sw-settings">
    <header className="sw-settings-head">
      <h1 className="sw-page-title">설정</h1>
      <p>내 정보와 화면, 알림을 내게 맞게 바꿉니다.</p>
    </header>
    <div className="sw-settings-body">
      <nav className="sw-settings-nav" aria-label="설정 메뉴">
        {menu.map(item => <button key={item.id} type="button" aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}>
          {item.icon}<span>{item.label}</span>
        </button>)}
      </nav>
      <div className="sw-settings-content">
        {section === 'admin' && orgAdmin}

        {section === 'profile' && <>
          <section className="sw-set-card sw-set-profile">
            <span className="sw-set-avatar" aria-hidden="true">{user.name.trim().charAt(0)}</span>
            <div>
              <strong>{user.name}</strong>
              <p>{team} · {titleLabel(user)}</p>
              <small>{user.email}</small>
            </div>
          </section>
          <section className="sw-set-card">
            <h2>이름</h2>
            <p className="sw-set-help">업무 담당자와 보고서에 보이는 이름입니다.</p>
            {profile}
          </section>
        </>}

        {section === 'display' && <section className="sw-set-card">
          <h2>화면</h2>
          <p className="sw-set-help">이 브라우저에만 저장됩니다.</p>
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
          <Row title="로그인 후 첫 화면" text="포털에서 로그인했을 때 처음 열 화면입니다.">
            <Choice<StartPage> label="로그인 후 첫 화면" value={preferences.startPage} onChange={startPage => savePreferences({ startPage })}
              options={[{ value: 'workspaces', label: '워크스페이스', icon: <LayoutGrid size={15} /> }, { value: 'calendar', label: '캘린더', icon: <CalendarDays size={15} /> }, { value: 'today', label: todayOpenLabel, icon: <ListChecks size={15} /> }]} />
          </Row>
          <Row title="캘린더 기본 보기" text="캘린더를 열 때 처음 보일 형식입니다.">
            <Choice<CalendarStart> label="캘린더 기본 보기" value={preferences.calendarView} onChange={calendarView => savePreferences({ calendarView })}
              options={[{ value: 'month', label: '월' }, { value: 'week', label: '주' }, { value: 'day', label: '일' }]} />
          </Row>
        </section>}

        {section === 'alerts' && <section className="sw-set-card">
          <h2>새 업무 기본 알림</h2>
          <p className="sw-set-help">새 업무를 등록할 때 미리 켜 둘 알림입니다. 알림은 업무 시작일을 기준으로 울리고, 업무마다 따로 바꿀 수 있습니다.</p>
          <div className="sw-set-chips" role="group" aria-label="새 업무 기본 알림">
            {alertOptions.map(option => {
              const on = alerts.includes(option)
              return <button key={option} type="button" aria-pressed={on}
                onClick={() => savePreferences({ alerts: alertOptions.filter(value => value === option ? !on : alerts.includes(value)) })}>
                {on && <Check size={14} />}{option}
              </button>
            })}
          </div>
          <p className="sw-set-note" role="status">{alerts.length ? `새 업무는 ${alerts.join(' · ')} 알림이 켜진 채로 열립니다.` : '새 업무는 알림이 꺼진 채로 열립니다.'}</p>
        </section>}

        {section === 'security' && <>
          <section className="sw-set-card">
            <h2>비밀번호 변경</h2>
            <p className="sw-set-help">바꾸면 다시 로그인합니다.</p>
            {password}
          </section>
          <section className="sw-set-card sw-set-policy">
            <h2>사내 보안 지침</h2>
            <ul>
              <li>고객사 정보와 업무보고는 사내 승인된 계정으로만 열람합니다.</li>
              <li>공용 PC에서는 사용 후 꼭 로그아웃하세요.</li>
              <li>비밀번호는 다른 사이트와 같게 쓰지 마세요.</li>
            </ul>
          </section>
        </>}

        {section === 'help' && <section className="sw-set-card sw-set-help-card">
          <h2>도움말</h2>
          <dl>
            {assistant && <div><dt>업무 비서 ‘테크’</dt><dd>오른쪽 아래 ‘테크’ 버튼을 눌러 “오늘 할 일 알려줘”, “다음 주 견적 업무 보여줘”처럼 물어보세요.</dd></div>}
            <div><dt>새 업무 등록</dt><dd>캘린더에서 날짜를 누르거나 ‘새 업무 등록’ 버튼을 누릅니다.</dd></div>
            <div><dt>업무 상세</dt><dd>업무를 누르면 오른쪽에 요약이 열리고, ‘전체 상세’에서 메모·첨부·연계 회의를 봅니다.</dd></div>
            <div><dt>화면 설정</dt><dd>다크 모드·글자 크기 등은 이 브라우저에만 저장되므로 다른 PC에서는 다시 고릅니다.</dd></div>
          </dl>
        </section>}
      </div>
    </div>
  </div>
}
