import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, CircleCheck, Info, Lock, RefreshCw, Settings } from 'lucide-react'
import { askConfirm } from '../components/ask-confirm'
import { teamGet, teamWrite, type TeamUser } from '../api/team'

type Account = { id: number; name: string; isAdmin: boolean; titleName: string | null; teamName: string | null; lastLoginAt: string | null; sessions: number; lockedUntil: string | null }
type Backup = { state: 'ok' | 'failed' | 'stale' | 'none' | 'off'; lastSuccessAt: string | null; lastFailureAt: string | null }

const message = (error: unknown) => error instanceof Error ? error.message : '다시 시도해 주세요.'
const when = (value: string) => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
const backupText: Record<Backup['state'], [title: string, text: string]> = {
  ok: ['백업이 정상입니다', '정해진 시각에 자동으로 백업합니다.'],
  failed: ['마지막 백업에 실패했습니다', '운영 PC의 백업 로그를 확인해 주세요.'],
  stale: ['하루 넘게 백업이 없습니다', '운영 PC가 켜져 있는지 확인해 주세요.'],
  none: ['백업 기록이 없습니다', '첫 백업이 끝나면 여기에 나옵니다.'],
  off: ['이 서버는 자동 백업을 쓰지 않습니다', '백업 상태는 운영 서버에서만 보입니다.'],
}
// 말로 전하기 쉽게 헷갈리는 글자(0·O·1·l 등)를 뺀 임시 비밀번호.
const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
const newPassword = () => {
  const picked: string[] = []
  while (picked.length < 10) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < 248 && picked.length < 10) picked.push(letters[byte % letters.length])
  return picked.join('')
}

// 관리 > 시스템관리(2026-12-29): 백업 상태와 직원 로그인. 조직관리처럼 톱니바퀴를 켜고 체크한 뒤 위쪽 버튼으로 처리한다.
// 비밀번호 재설정은 관리자만 한다(서버도 같은 기준).
export default function SystemAdmin({ user }: { user: TeamUser }) {
  const [rows, setRows] = useState<Account[]>()
  const [backup, setBackup] = useState<Backup>()
  const [picked, setPicked] = useState<number[]>([])
  const [managing, setManaging] = useState(false)
  const [resetting, setResetting] = useState<Account>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  async function load(signal?: AbortSignal) {
    const [accounts, state] = await Promise.all([teamGet<Account[]>('system/accounts', signal), teamGet<Backup>('system/backup', signal)])
    setRows(accounts)
    setBackup(state)
  }
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([teamGet<Account[]>('system/accounts', controller.signal), teamGet<Backup>('system/backup', controller.signal)])
      .then(([accounts, state]) => { setRows(accounts); setBackup(state) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [])

  const chosen = rows?.filter(row => picked.includes(row.id)) ?? []
  const signedIn = chosen.filter(row => row.sessions > 0)
  const locked = chosen.filter(row => row.lockedUntil)
  const names = (list: Account[]) => list.length > 3 ? `${list.slice(0, 3).map(row => row.name).join(', ')} 외 ${list.length - 3}` : list.map(row => row.name).join(', ')

  async function run(action: () => Promise<string>) {
    setPending(true)
    setError('')
    setFeedback('')
    try {
      const done = await action()
      setPicked([])
      setFeedback(done)
    } catch (error) {
      setError(message(error))
    }
    await load().catch(error => setError(message(error)))
    setPending(false)
  }
  async function logout() {
    if (!await askConfirm({ title: '로그아웃시킬까요?', name: names(signedIn), text: '모든 PC와 휴대폰에서 로그아웃돼요. 쓰던 내용은 저장되지 않을 수 있어요.', action: '로그아웃', tone: 'danger' })) return
    void run(async () => {
      for (const row of signedIn) await teamWrite(`system/accounts/${row.id}/sessions`, 'DELETE')
      return `${names(signedIn)} 로그아웃을 마쳤습니다.`
    })
  }
  const unlock = () => run(async () => {
    for (const row of locked) await teamWrite(`system/accounts/${row.id}/lock`, 'DELETE')
    return `${names(locked)} 잠금을 풀었습니다. 바로 로그인할 수 있습니다.`
  })
  const reset = (account: Account, password: string) => {
    setResetting(undefined)
    void run(async () => {
      await teamWrite(`system/accounts/${account.id}/password`, 'PUT', { password })
      return `${account.name}님의 새 비밀번호는 ${password} 입니다. 지금만 보이니 본인에게 알려 주고, 설정에서 바꾸게 해 주세요.`
    })
  }

  const [title, text] = backup ? backupText[backup.state] : ['', '']
  const BackupIcon = backup?.state === 'ok' ? CircleCheck : backup?.state === 'failed' || backup?.state === 'stale' ? CircleAlert : Info
  return <div className="ttech-org-pane ttech-system">
    {error && <p role="alert" className="ttech-error">{error}</p>}
    <p className="sr-only" role="status">{feedback}</p>
    {feedback && <p className="ttech-feedback" aria-hidden="true">{feedback}</p>}
    {backup && <section className={'ttech-backup is-' + backup.state} aria-label="백업 상태">
      <BackupIcon size={22} aria-hidden="true" />
      <div><strong>{title}</strong><p>{text}</p></div>
      {(backup.lastSuccessAt || backup.lastFailureAt) && <dl>
        {backup.lastSuccessAt && <div><dt>마지막 백업</dt><dd>{when(backup.lastSuccessAt)}</dd></div>}
        {backup.lastFailureAt && <div><dt>마지막 실패</dt><dd>{when(backup.lastFailureAt)}</dd></div>}
      </dl>}
    </section>}
    <div className="ttech-org-toolbar">
      <span className="ttech-org-count">{rows ? `로그인한 직원 ${rows.filter(row => row.sessions > 0).length}명 / ${rows.length}명` : '불러오는 중…'}</span>
      {managing && !chosen.length && <span className="ttech-org-count ttech-org-hint">직원을 체크하세요</span>}
      <span className={'ttech-org-save' + (chosen.length ? ' ttech-org-save-dirty' : '')}>
        <span className="ttech-org-save-note">{chosen.length}명 선택</span>
        {locked.length > 0 && <button type="button" className="ttech-secondary" disabled={pending} onClick={() => void unlock()}>잠금 풀기</button>}
        {user.isAdmin && <button type="button" className="ttech-secondary" disabled={pending || chosen.length !== 1} title={chosen.length > 1 ? '한 명씩 바꿀 수 있습니다' : undefined}
          onClick={() => setResetting(chosen[0])}>비밀번호 재설정</button>}
        <button type="button" className="ttech-org-delete" disabled={pending || !signedIn.length} title={signedIn.length ? undefined : '로그인한 기기가 없습니다'} onClick={() => void logout()}>로그아웃</button>
      </span>
      <button type="button" className="ttech-org-add ttech-org-add-icon" aria-label="로그인 관리" title="로그인 관리" aria-pressed={managing} disabled={pending || !rows}
        onClick={() => { setManaging(!managing); setPicked([]) }}><Settings size={17} aria-hidden="true" /></button>
      <button type="button" className="ttech-org-add ttech-org-add-icon" aria-label="새로고침" title="새로고침" disabled={pending} onClick={() => void run(async () => '')}><RefreshCw size={16} aria-hidden="true" /></button>
    </div>
    <div className={'ttech-org-scroll ttech-org-table' + (managing ? ' ttech-managing' : '')}>
      <div className="ttech-org-row ttech-title-row ttech-system-row ttech-org-row-head" aria-hidden="true"><span /><span>이름</span><span>로그인 기기</span><span>마지막 로그인</span></div>
      <ul className="ttech-org-rows">{rows?.map(row => {
        const on = picked.includes(row.id), fixed = row.isAdmin || row.id === user.id
        return <li key={row.id} className={'ttech-org-row ttech-title-row ttech-system-row' + (on ? ' ttech-org-row-picked' : '') + (fixed ? ' ttech-system-fixed' : '')}>
          <input type="checkbox" className="ttech-row-check" checked={on} disabled={pending || fixed} aria-label={row.name + ' 고르기'}
            onChange={event => setPicked(current => event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id))} />
          <span className="ttech-system-name"><strong>{row.name}</strong><small>{row.isAdmin ? '관리자' : [row.teamName, row.titleName].filter(Boolean).join(' · ')}</small>
            {row.lockedUntil && <em title={when(row.lockedUntil) + '에 저절로 풀립니다'}><Lock size={12} aria-hidden="true" />잠김</em>}</span>
          <span>{row.sessions ? row.sessions + '대' : '-'}</span>
          <span>{row.lastLoginAt ? when(row.lastLoginAt) : '기록 없음'}</span>
        </li>
      })}</ul>
    </div>
    <p className="ttech-muted ttech-category-note">비밀번호를 여러 번 틀리면 잠시 잠기고, 시간이 지나면 저절로 풀립니다. 로그아웃·잠금 풀기·비밀번호 재설정은 조직관리의 변경 이력에 남습니다.</p>
    {resetting && <PasswordPopup account={resetting} close={() => setResetting(undefined)} save={password => reset(resetting, password)} />}
  </div>
}

function PasswordPopup({ account, close, save }: { account: Account; close: () => void; save: (password: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [password, setPassword] = useState(newPassword)
  useEffect(() => { ref.current?.showModal() }, [])
  const submit = (event: FormEvent) => { event.preventDefault(); save(password) }
  return createPortal(<dialog ref={ref} className="sw-trash-confirm" aria-labelledby="ttech-reset-title" onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <h3 id="ttech-reset-title">비밀번호를 재설정할까요?</h3>
    <p className="sw-trash-confirm-name">{account.name}</p>
    <p>모든 기기에서 로그아웃되고, 새 비밀번호로 다시 로그인해야 해요.</p>
    <form className="ttech-reset" onSubmit={submit}>
      <input aria-label="새 비밀번호" value={password} required maxLength={128} autoComplete="off" spellCheck={false} onChange={event => setPassword(event.target.value)} />
      <button type="button" aria-label="다른 비밀번호 만들기" title="다른 비밀번호 만들기" onClick={() => setPassword(newPassword())}><RefreshCw size={17} aria-hidden="true" /></button>
      <div className="sw-trash-confirm-actions"><button type="submit" className="sw-primary">재설정</button></div>
    </form>
  </dialog>, document.body)
}
