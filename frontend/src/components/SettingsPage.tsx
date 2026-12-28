// 설정 화면: 카드 한 장에 내 계정·화면·보안 지침을 위아래로 두고, 모든 줄을 제목·항목·값·버튼 칸에 맞춘다(2026-12-28). 관리자가 '조직 관리'를 고르면 그 화면을 대신 연다.
// 이름과 비밀번호 입력칸은 '변경'을 눌렀을 때만 열린다. 도움말은 뺐다.
// 화면 설정은 preferences.ts에 저장되어 이 브라우저에만 적용되고, 이름·비밀번호는 서버에 저장됩니다.
import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { titleLabel, type TeamUser } from '../api/team'
import { todayOpenLabel } from './smartwork-data'
import { savePreferences, usePreferences, type CalendarStart, type FontSize, type StartPage, type ThemeChoice } from './preferences'
import { settingsTitles, useSettingsSection } from './settings-section'

// 알림 탭은 2026-12-18에 뺐다: 알림은 업무 등록 창에서 업무마다 정하고, 새 업무는 늘 '3일 전'으로 시작한다.

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void
}) {
  return <label className="sw-set-row">
    <strong>{label}</strong>
    <span className="sw-set-pick">
      <select value={value} onChange={event => onChange(event.target.value as T)}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <ChevronDown size={16} aria-hidden="true" />
    </span>
  </label>
}

export default function SettingsPage({ user, orgAdmin, profile, password }: {
  user: TeamUser; orgAdmin?: ReactNode; profile: (done: () => void) => ReactNode; password: ReactNode
}) {
  const preferences = usePreferences()
  const section = useSettingsSection()
  const [open, setOpen] = useState<'name' | 'password' | null>(null)
  const [saved, setSaved] = useState(false)
  const toggle = (part: 'name' | 'password') => { setSaved(false); setOpen(now => now === part ? null : part) }
  // 정해 둔 부분이 없으면 관리자는 조직 관리, 나머지는 설정을 연다.
  const admin = !!orgAdmin && section !== 'profile'
  const team = user.membershipTeamId ? user.membershipTeamName ?? user.teamName : user.title === '프로' ? '소속 없음' : '회사'

  return <div className="sw-settings">
    <header className="sw-page-intro">
      <h1 className="sw-page-title">{admin ? settingsTitles.admin : settingsTitles.profile}</h1>
    </header>
    {admin ? <div className="sw-settings-content sw-card sw-module">{orgAdmin}</div> : <div className="sw-set-list sw-card">
      <section aria-labelledby="settings-account">
        <h2 id="settings-account">내 계정</h2>
        <p className="sw-set-note">{team} · {titleLabel(user)}<br />{user.email}</p>
        <div className="sw-set-rows">
        <div className="sw-set-row">
          <strong>이름</strong><span className="sw-set-value">{user.name}</span>
          <button type="button" className="sw-set-edit" aria-label={open === 'name' ? '이름 변경 닫기' : '이름 변경'} aria-expanded={open === 'name'} aria-controls="settings-name" onClick={() => toggle('name')}>{open === 'name' ? '닫기' : '변경'}</button>
        </div>
        {open === 'name' && <div className="sw-set-open" id="settings-name">{profile(() => { setOpen(null); setSaved(true) })}</div>}
        {saved && <p className="sw-set-saved" role="status">이름을 저장했습니다.</p>}
        <div className="sw-set-row">
          <strong>비밀번호</strong><span className="sw-set-value" aria-hidden="true">••••••••</span>
          <button type="button" className="sw-set-edit" aria-label={open === 'password' ? '비밀번호 변경 닫기' : '비밀번호 변경'} aria-expanded={open === 'password'} aria-controls="settings-password" onClick={() => toggle('password')}>{open === 'password' ? '닫기' : '변경'}</button>
        </div>
        {open === 'password' && <div className="sw-set-open" id="settings-password">{password}</div>}
        </div>
      </section>

      <section aria-labelledby="settings-display">
        <h2 id="settings-display">화면</h2>
        <p className="sw-set-note">이 브라우저에만 저장됩니다.</p>
        <div className="sw-set-rows">
        <Choice<ThemeChoice> label="화면 모드" value={preferences.theme} onChange={theme => savePreferences({ theme })}
          options={[{ value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }, { value: 'system', label: '시스템' }]} />
        <Choice<FontSize> label="글자 크기" value={preferences.fontSize} onChange={fontSize => savePreferences({ fontSize })}
          options={[{ value: 'normal', label: '보통' }, { value: 'large', label: '크게' }]} />
        <Choice<StartPage> label="첫 화면" value={preferences.startPage} onChange={startPage => savePreferences({ startPage })}
          options={[{ value: 'portal', label: '포털 홈' }, { value: 'workspaces', label: '워크스페이스' }, { value: 'calendar', label: '캘린더' }, { value: 'today', label: todayOpenLabel }]} />
        <Choice<CalendarStart> label="캘린더 보기" value={preferences.calendarView} onChange={calendarView => savePreferences({ calendarView })}
          options={[{ value: 'month', label: '월' }, { value: 'week', label: '주' }, { value: 'day', label: '일' }]} />
        </div>
      </section>

      <section aria-labelledby="settings-policy">
        <h2 id="settings-policy">보안 지침</h2>
        <ul className="sw-set-policy">
          <li>고객사 정보와 업무보고는 사내 승인된 계정으로만 열람합니다.</li>
          <li>공용 PC에서는 사용 후 꼭 로그아웃하세요.</li>
          <li>비밀번호는 다른 사이트와 같게 쓰지 마세요.</li>
        </ul>
      </section>
    </div>}
  </div>
}
