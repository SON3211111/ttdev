import { useEffect, useState, type FormEvent } from 'react'
import { Building2, History, Plus, RotateCcw, Search, Users, X } from 'lucide-react'
import { teamGet, teamKindLabels, teamWrite, titleLabel, titles, uniqueTitles, type Team, type TeamKind, type TeamUser, type Title } from '../api/team'

type Account = { id: number; name: string; email: string; isAdmin: boolean; isActive: boolean; title: Title | null; teamId: number | null; managedTeamId: number | null; teamName: string }
type Draft = { title: Title | null; teamId: number | null }
type OrgChange = { id: number; actor: string; target: string; changedAt: string; changes: Record<string, { before: string | number | boolean | null; after: string | number | boolean | null }> }
const changeLabels: Record<string, string> = { title: '직급', teamId: '소속 팀', managedTeamId: '담당 팀', isAdmin: '회사 관리', isActive: '계정 상태' }
const kinds = Object.keys(teamKindLabels) as TeamKind[]
// 아바타 색은 직급으로 나눠 카드 목록에서 한눈에 구분되게 한다.
const titleTone: Record<Title, string> = { 대표: 'ceo', 본부장: 'director', 팀장: 'lead', 프로: 'pro' }
const titleRank = (title: Title | null) => title ? titles.indexOf(title) : titles.length

function message(error: unknown) {
  return error instanceof Error ? error.message : '다시 시도해 주세요.'
}

// 관리자 전용 팀과 계정 관리.
// 2026-12-18 화면 정리: PC·휴대폰 모두 위쪽 탭(사용자·팀·변경 이력)으로 한 목록씩 보고, 목록은 화면 높이 안에서만 스크롤한다.
// 계정 만들기·팀 추가는 각 탭 도구 줄의 버튼으로 펼친다.
// 사용자 카드의 직급·팀은 바로 저장하지 않고 고친 카드를 모아 두었다가 도구 줄의 저장 버튼 하나로 한꺼번에 저장한다.
// 2026-12-21 간소화: 위쪽 요약 숫자 카드를 없애고 개수는 탭에 붙였다. 팀 칩 대신 팀 드롭다운 하나로 거르고,
// 사용자·팀은 큰 카드 대신 한 줄 목록(표 머리 + 줄)으로 보여 한 화면에 더 많이 보이게 했다. 저장·권한 규칙은 그대로다.
// 같은 날 활성 스위치를 빼고 계정 삭제를 넣었다: 줄 앞 체크로 고르고 저장 옆 '삭제' 버튼으로 지운다.
// 삭제는 로그인을 막고 목록에서 숨기는 것이며, 맡았던 업무·보고서·변경 이력은 남는다(서버 team-org.mjs).
type OrgPane = 'users' | 'teams' | 'history'
const orgPanes = [['users', '사용자', Users], ['teams', '팀', Building2], ['history', '변경 이력', History]] as const

export default function OrgAdmin({ teams, reloadTeams, user }: {
  teams: Team[]; reloadTeams: () => Promise<void>; user: TeamUser
}) {
  const [accounts, setAccounts] = useState<Account[]>()
  const [error, setError] = useState('')
  const [orgPane, setOrgPane] = useState<OrgPane>('users')
  const [creating, setCreating] = useState(false)
  const [addingTeam, setAddingTeam] = useState(false)
  const [search, setSearch] = useState('')
  const [teamFilter, setTeamFilter] = useState('')
  const [feedback, setFeedback] = useState('')
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState<number>()
  const [newTitle, setNewTitle] = useState<Title>('프로')
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [selected, setSelected] = useState<number[]>([])
  const [history, setHistory] = useState<OrgChange[]>()

  function loadHistory() {
    teamGet<OrgChange[]>('users/history').then(setHistory).catch(error => setError(message(error)))
  }

  function historyValue(field: string, value: string | number | boolean | null) {
    if (typeof value === 'number') return teams.find(team => team.id === value)?.name ?? String(value)
    if (typeof value === 'boolean') return value ? '있음' : '없음'
    return value ?? (field === 'teamId' ? '소속 팀 없음' : '미지정')
  }

  useEffect(() => {
    const controller = new AbortController()
    teamGet<Account[]>('users', controller.signal).then(setAccounts).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [])

  async function run(action: () => Promise<string>) {
    setPending(true)
    setError('')
    setFeedback('')
    try {
      setFeedback(await action())
    } catch (error) {
      setError(message(error))
    } finally {
      setPending(false)
    }
  }

  function teamInput(form: HTMLFormElement) {
    const data = new FormData(form)
    return { name: String(data.get('name') ?? '').trim(), kind: String(data.get('kind')), location: String(data.get('location') ?? '').trim() }
  }

  function saveTeam(event: FormEvent<HTMLFormElement>, id?: number) {
    event.preventDefault()
    const form = event.currentTarget
    const input = teamInput(form)
    void run(async () => {
      await teamWrite(id ? 'teams/' + id : 'teams', id ? 'PUT' : 'POST', input)
      await reloadTeams()
      setEditing(undefined)
      if (!id) {
        form.reset()
        setAddingTeam(false)
      }
      return input.name + ' 팀을 저장했습니다.'
    })
  }

  const draftOf = (account: Account): Draft => drafts[account.id] ?? { title: account.title, teamId: account.teamId }
  // 저장 뒤 이 계정이 팀장으로 맡을 팀(본부장은 지금 맡은 팀을 그대로 둔다).
  const leadTeamOf = (account: Account, draft = draftOf(account)) =>
    draft.title === '팀장' ? draft.teamId : draft.title === '본부장' ? account.managedTeamId : null

  function changeDraft(account: Account, patch: Partial<Draft>) {
    setDrafts(current => {
      const base = current[account.id] ?? { title: account.title, teamId: account.teamId }
      const next = { ...base, ...patch }
      // 본부장으로 바꾸면 회사 소속이 기본, 본부장에서 다시 내리면 원래 팀으로 돌린다.
      if (patch.title && account.title !== '본부장') {
        if (patch.title === '본부장') next.teamId = null
        else if (base.title === '본부장') next.teamId = account.teamId
      }
      const copy = { ...current }
      if (next.title === account.title && next.teamId === account.teamId) delete copy[account.id]
      else copy[account.id] = next
      return copy
    })
  }

  function saveAccounts(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!accounts) return
    const changed = accounts.filter(account => drafts[account.id])
    if (!changed.length) return
    const noTeam = changed.find(account => drafts[account.id].title === '팀장' && !drafts[account.id].teamId)
    if (noTeam) {
      setError(noTeam.name + '님은 팀장이므로 팀을 골라 주세요.')
      return
    }
    const replace = new Set<number>()
    for (const account of changed) {
      const lead = leadTeamOf(account)
      if (!lead) continue
      const holder = accounts.find(other => other.id !== account.id && leadTeamOf(other) === lead)
      if (holder && drafts[holder.id]) {
        setError(account.name + '님과 ' + holder.name + '님이 같은 팀의 팀장으로 지정되어 있습니다.')
        return
      }
      if (holder) {
        if (!window.confirm(holder.name + '님을 대신해 ' + account.name + '님을 팀장으로 지정할까요?')) return
        replace.add(account.id)
      }
      // 지금 팀장이 이번에 함께 다른 자리로 옮기는 경우도 교체로 보낸다.
      if (accounts.some(other => other.id !== account.id && other.managedTeamId === lead && drafts[other.id])) replace.add(account.id)
    }
    // 자리를 비우는 변경(팀장·본부장·대표에서 내려오는 쪽)을 먼저 보내야 새로 맡는 쪽이 겹치지 않는다.
    const claims = (account: Account) => {
      const title = drafts[account.id].title
      return !!leadTeamOf(account) || (!!title && uniqueTitles.includes(title)) ? 1 : 0
    }
    const ordered = [...changed].sort((a, b) => claims(a) - claims(b))
    void run(async () => {
      const done: number[] = []
      let failure: Error | undefined
      for (const account of ordered) {
        const { title, teamId } = drafts[account.id]
        try {
          await teamWrite('users/' + account.id, 'PUT', {
            teamId, title, managedTeamId: title === '본부장' ? account.managedTeamId : null, replaceLead: replace.has(account.id),
          })
          done.push(account.id)
        } catch (error) {
          failure = new Error((done.length ? done.length + '명은 저장했고, ' : '') + account.name + '님은 저장하지 못했습니다. ' + message(error))
          break
        }
      }
      setDrafts(current => {
        const copy = { ...current }
        for (const id of done) delete copy[id]
        return copy
      })
      if (done.length) {
        setAccounts(await teamGet<Account[]>('users'))
        if (history) loadHistory()
        await reloadTeams()
      }
      if (failure) throw failure
      return done.length + '명의 소속을 저장했습니다.'
    })
  }

  function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    void run(async () => {
      const account = await teamWrite<Account>('users', 'POST', {
        name: data.get('name'), email: data.get('email'), password: data.get('password'), title: newTitle,
        teamId: Number(data.get('teamId')) || null,
      })
      form.reset()
      setNewTitle('프로')
      setCreating(false)
      setAccounts(await teamGet<Account[]>('users'))
      await reloadTeams()
      if (history) loadHistory()
      return account.name + ' 계정을 만들었습니다.'
    })
  }

  // 고른 계정을 삭제합니다. 한 명씩 보내고, 중간에 실패하면 그때까지 지운 사람 수와 실패한 사람을 알려 줍니다.
  function deleteAccounts() {
    if (!accounts || !selected.length) return
    const targets = accounts.filter(account => selected.includes(account.id))
    const names = targets.length > 3 ? targets.slice(0, 3).map(account => account.name).join(', ') + ' 외 ' + (targets.length - 3) + '명' : targets.map(account => account.name).join(', ')
    if (!window.confirm(names + '\n\n' + targets.length + '명의 계정을 삭제할까요? 로그인할 수 없고 목록에서 사라집니다. 맡았던 업무와 기록은 남습니다.')) return
    void run(async () => {
      const done: number[] = []
      let failure: Error | undefined
      for (const account of targets) {
        try {
          await teamWrite('users/' + account.id, 'DELETE')
          done.push(account.id)
        } catch (error) {
          failure = new Error((done.length ? done.length + '명은 삭제했고, ' : '') + account.name + '님은 삭제하지 못했습니다. ' + message(error))
          break
        }
      }
      setSelected(current => current.filter(id => !done.includes(id)))
      setDrafts(current => Object.fromEntries(Object.entries(current).filter(([id]) => !done.includes(Number(id)))))
      if (done.length) {
        setAccounts(await teamGet<Account[]>('users'))
        if (history) loadHistory()
        await reloadTeams()
      }
      if (failure) throw failure
      return done.length + '명의 계정을 삭제했습니다.'
    })
  }

  const teamOptions = teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)
  const keyword = search.trim().toLowerCase()
  const shownAccounts = accounts?.filter(account =>
    (!keyword || account.name.toLowerCase().includes(keyword) || account.email.toLowerCase().includes(keyword))
    && (!teamFilter || (teamFilter === 'none' ? !account.teamId || !teams.some(team => team.id === account.teamId) : String(account.teamId) === teamFilter)))
  const changedCount = Object.keys(drafts).length
  // 삭제할 수 있는 계정: 내 계정과 관리자 계정은 빼고, 지금 보이는(검색·팀으로 거른) 계정만.
  const deletable = (shownAccounts ?? []).filter(account => account.id !== user.id && !account.isAdmin).map(account => account.id)
  const pickedShown = deletable.filter(id => selected.includes(id)).length
  const openPane = (name: OrgPane) => {
    setOrgPane(name)
    if (name === 'history' && !history) loadHistory()
  }

  // 사용자 한 줄(이름·이메일 | 직급 | 소속 팀 | 계정 켜기·끄기).
  const userRow = (account: Account) => {
    const draft = draftOf(account)
    const title = draft.title
    const ownAccount = account.id === user.id
    const higherRank = account.isAdmin
    const director = title === '본부장'
    const changed = !!drafts[account.id]
    const picked = selected.includes(account.id)
    return <li key={account.id} className={'ttech-org-row ttech-user-row' + (changed ? ' ttech-org-row-changed' : '') + (picked ? ' ttech-org-row-picked' : '')}>
      {ownAccount || higherRank ? <span aria-hidden="true" /> : <input type="checkbox" className="ttech-row-check" checked={picked} disabled={pending}
        aria-label={account.name + ' 삭제할 계정으로 고르기'}
        onChange={event => setSelected(current => event.target.checked ? [...current, account.id] : current.filter(id => id !== account.id))} />}
      <span className="ttech-row-person">
        <span className={'ttech-avatar ttech-avatar-' + (title ? titleTone[title] : 'pro')} aria-hidden="true">{account.name.slice(0, 1)}</span>
        <span className="ttech-card-title">
          <strong>{account.name}{ownAccount && <small className="ttech-own-account">내 계정</small>}{changed && <small className="ttech-changed-mark">변경</small>}</strong>
          <span className="ttech-card-email">{account.email}</span>
        </span>
      </span>
      {ownAccount || higherRank ? <>
        <span className="ttech-row-static" data-label="직급">{titleLabel(account)}</span>
        <span className="ttech-row-static" data-label="소속 팀">{account.teamName}</span>
      </> : <>
        <label className={'ttech-org-field ttech-org-field-title ttech-title-' + (title ? titleTone[title] : 'pro') + (changed && title !== account.title ? ' ttech-org-field-changed' : '')}>
          <select aria-label={account.name + ' 직급'} value={title ?? ''}
            onChange={event => changeDraft(account, { title: event.target.value as Title })}>{titles.map(title => {
            const holder = uniqueTitles.includes(title) && accounts?.find(other => other.id !== account.id && draftOf(other).title === title)
            return <option key={title} value={title} disabled={!!holder}>{title}{holder ? ` (${holder.name})` : ''}</option>
          })}</select></label>
        <label className={'ttech-org-field ttech-org-field-team' + (changed && draft.teamId !== account.teamId ? ' ttech-org-field-changed' : '')}>
          <select aria-label={account.name + ' 팀'} required={title === '팀장'} value={draft.teamId ?? ''}
            onChange={event => changeDraft(account, { teamId: Number(event.target.value) || null })}>
            <option value="" disabled={title === '팀장'}>{director ? '회사 소속' : title === '팀장' ? '팀 선택' : '팀 미지정'}</option>
            {teamOptions}
          </select></label>
      </>}
    </li>
  }
  // 사용자 목록은 회사(팀 없음) → 팀 순서로 묶고, 묶음 안에서는 직급(대표·본부장·팀장·프로) → 이름 순.
  const known = new Set(teams.map(team => team.id))
  const byRank = (a: Account, b: Account) => (a.isAdmin ? -1 : 0) - (b.isAdmin ? -1 : 0)
    || titleRank(a.title) - titleRank(b.title) || a.name.localeCompare(b.name, 'ko')
  const userGroups = [
    { key: 'company', name: '회사', tone: 'company', note: '대표·본부장·관리자와 팀이 없는 사용자',
      items: (shownAccounts ?? []).filter(account => !account.teamId || !known.has(account.teamId)) },
    ...teams.map(team => ({ key: String(team.id), name: team.name, tone: team.kind.toLowerCase(),
      note: [teamKindLabels[team.kind], team.leadName ? '팀장 ' + team.leadName : '팀장 없음', team.location].join(' · '),
      items: (shownAccounts ?? []).filter(account => account.teamId === team.id) })),
  ].filter(group => group.items.length).map(group => ({ ...group, items: [...group.items].sort(byRank) }))
  const chipCount = (filter: string) => accounts?.filter(account => !filter ? true
    : filter === 'none' ? !account.teamId || !known.has(account.teamId) : String(account.teamId) === filter).length ?? 0

  return <div className="ttech-org">
    <div className="ttech-org-tabs" role="tablist" aria-label="조직 관리">{orgPanes.map(([name, label, Icon]) =>
      <button key={name} type="button" role="tab" id={'org-tab-' + name} aria-controls={'org-pane-' + name} aria-selected={orgPane === name}
        onClick={() => openPane(name)}><Icon size={16} aria-hidden="true" />{label}
        {name === 'users' && accounts && <b>{accounts.length}</b>}{name === 'teams' && <b>{teams.length}</b>}</button>)}</div>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    <p className="sr-only" role="status">{feedback}</p>
    {feedback && <p className="ttech-feedback" aria-hidden="true">{feedback}</p>}

    {orgPane === 'users' && <section className="ttech-org-pane" id="org-pane-users" role="tabpanel" aria-labelledby="org-tab-users">
      <div className="ttech-org-toolbar">
        <label className="ttech-org-search"><Search size={16} aria-hidden="true" />
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="이름·이메일 검색" aria-label="사용자 검색" /></label>
        <select className="ttech-org-team-filter" aria-label="팀으로 거르기" value={teamFilter} onChange={event => setTeamFilter(event.target.value)}>
          {[['', '전체 팀'], ['none', '회사'], ...teams.map(team => [String(team.id), team.name])].map(([value, label]) =>
            <option key={value || 'all'} value={value}>{label} ({chipCount(value)})</option>)}
        </select>
        {accounts && <span className="ttech-org-count">{shownAccounts?.length}명</span>}
        <span className={'ttech-org-save' + (changedCount || selected.length ? ' ttech-org-save-dirty' : '')}>
          {changedCount > 0 && <span className="ttech-org-save-note">{changedCount}명 변경됨</span>}
          {changedCount > 0 && <button type="button" className="ttech-secondary" disabled={pending} onClick={() => setDrafts({})}>
            <RotateCcw size={15} aria-hidden="true" />되돌리기</button>}
          <button type="submit" form="org-users-form" disabled={pending || !changedCount}>
            저장</button>
          <button type="button" className="ttech-org-delete" disabled={pending || !selected.length} onClick={deleteAccounts}
            title="체크한 계정을 삭제합니다">삭제{selected.length > 0 && ' ' + selected.length}</button>
        </span>
        <button type="button" className={'ttech-org-add' + (creating ? ' ttech-org-add-open' : '')} aria-expanded={creating} onClick={() => setCreating(value => !value)}>
          {creating ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{creating ? '닫기' : '계정 만들기'}</button>
      </div>
      {creating && <form className="ttech-inline-form ttech-org-create" onSubmit={createAccount} aria-label="계정 만들기">
        <label>이름<input name="name" required maxLength={80} /></label>
        <label>이메일<input name="email" type="email" required maxLength={254} /></label>
        <label>초기 비밀번호<input name="password" type="password" required maxLength={128} autoComplete="new-password" /></label>
        <label>직급<select name="title" value={newTitle} onChange={event => setNewTitle(event.target.value as Title)}>
          {titles.map(title => <option key={title} value={title} disabled={uniqueTitles.includes(title) && accounts?.some(account => account.title === title)}>{title}</option>)}
        </select></label>
        <label>부서<select name="teamId" required={newTitle === '팀장'} defaultValue="">
          <option value="" disabled={newTitle === '팀장'}>{newTitle === '팀장' ? '팀 선택' : '팀 미지정'}</option>
          {teamOptions}
        </select></label>
        <button type="submit" disabled={pending}>만들기</button>
      </form>}
      {!accounts && !error && <p role="status">사용자를 불러오는 중입니다.</p>}
      {shownAccounts?.length === 0 && <p className="ttech-org-empty">조건에 맞는 사용자가 없습니다.</p>}
      {!!shownAccounts?.length && <form id="org-users-form" className="ttech-org-users-form" onSubmit={saveAccounts} aria-label="사용자 소속 변경">
        <div className="ttech-org-scroll ttech-org-groups ttech-org-table">
          {/* 표 머리: 평소엔 칸 이름, 하나라도 고르면 'N명 선택됨 · 선택 해제' 줄로 바뀐다. 일부만 고르면 전체 체크는 '–'. */}
          <div className={'ttech-org-row ttech-user-row ttech-org-row-head' + (pickedShown ? ' ttech-org-row-head-picking' : '')}>
            {deletable.length ? <input type="checkbox" className="ttech-row-check" aria-label="보이는 계정 모두 고르기" disabled={pending}
              checked={pickedShown > 0 && pickedShown === deletable.length}
              ref={element => { if (element) element.indeterminate = pickedShown > 0 && pickedShown < deletable.length }}
              onChange={event => setSelected(current => event.target.checked ? [...new Set([...current, ...deletable])] : current.filter(id => !deletable.includes(id)))} /> : <span />}
            {pickedShown ? <span className="ttech-head-picking"><b>{selected.length}명 선택됨</b>
              <button type="button" className="ttech-link" onClick={() => setSelected([])}>선택 해제</button></span>
              : <><span>이름</span><span>직급</span><span>소속 팀</span><span className="ttech-head-all">전체 선택</span></>}
          </div>
          {userGroups.map(group =>
          <section key={group.key} className="ttech-org-group" aria-label={group.name + ' ' + group.items.length + '명'}>
            <h3 className="ttech-org-group-head">
              <span className={'ttech-group-dot ttech-group-dot-' + group.tone} aria-hidden="true" />
              <strong>{group.name}</strong><span className="ttech-group-count">{group.items.length}명</span>
              {group.note && <small>{group.note}</small>}
            </h3>
            <ul className="ttech-org-rows">{group.items.map(userRow)}</ul>
          </section>)}
        </div>
      </form>}
    </section>}

    {orgPane === 'teams' && <section className="ttech-org-pane" id="org-pane-teams" role="tabpanel" aria-labelledby="org-tab-teams">
      <div className="ttech-org-toolbar">
        <span className="ttech-org-count">{teams.length}개 팀 · {teams.reduce((sum, team) => sum + team.memberCount, 0)}명</span>
        <button type="button" className={'ttech-org-add' + (addingTeam ? ' ttech-org-add-open' : '')} aria-expanded={addingTeam} onClick={() => setAddingTeam(value => !value)}>
          {addingTeam ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{addingTeam ? '닫기' : '팀 추가'}</button>
      </div>
      {addingTeam && <form className="ttech-inline-form ttech-org-create" onSubmit={event => saveTeam(event)} aria-label="팀 추가">
        <label>새 팀 이름<input name="name" required maxLength={60} /></label>
        <label>유형<select name="kind" aria-label="유형" defaultValue="SALES">{kinds.map(kind => <option key={kind} value={kind}>{teamKindLabels[kind]}</option>)}</select></label>
        <label>근무지<input name="location" required maxLength={20} defaultValue="대구 본사" /></label>
        <button type="submit" disabled={pending}>추가</button>
      </form>}
      <div className="ttech-org-scroll ttech-org-table">
        <div className="ttech-org-row ttech-team-row ttech-org-row-head" aria-hidden="true"><span>팀</span><span>팀장</span><span>인원</span><span>근무지</span><span /></div>
        <ul className="ttech-org-rows">{teams.map(team => editing === team.id
          ? <li key={team.id} className="ttech-org-row ttech-org-row-editing">
            <form className="ttech-inline-form ttech-card-form ttech-team-edit" onSubmit={event => saveTeam(event, team.id)} aria-label={team.name + ' 수정'}>
              <label>팀 이름<input name="name" required maxLength={60} defaultValue={team.name} /></label>
              <label>유형<select name="kind" aria-label="유형" defaultValue={team.kind}>{kinds.map(kind => <option key={kind} value={kind}>{teamKindLabels[kind]}</option>)}</select></label>
              <label>근무지<input name="location" required maxLength={20} defaultValue={team.location} /></label>
              <div className="ttech-card-actions">
                <button type="submit" disabled={pending}>저장</button>
                <button type="button" className="ttech-secondary" onClick={() => setEditing(undefined)}>취소</button>
              </div>
            </form>
          </li>
          : <li key={team.id} className="ttech-org-row ttech-team-row">
            <span className="ttech-row-team">
              <span className={'ttech-kind ttech-kind-' + team.kind.toLowerCase()}>{teamKindLabels[team.kind]}</span>
              <strong className="ttech-card-name">{team.name}</strong>
            </span>
            <span data-label="팀장">{team.leadName ?? <span className="ttech-muted">미지정</span>}</span>
            <span data-label="인원">{team.memberCount}명</span>
            <span data-label="근무지">{team.location}</span>
            <span className="ttech-row-actions">
              <button type="button" className="ttech-link" onClick={() => { setTeamFilter(String(team.id)); setSearch(''); setOrgPane('users') }}>구성원</button>
              <button type="button" className="ttech-link" onClick={() => setEditing(team.id)} aria-label={team.name + ' 수정'}>수정</button>
            </span>
          </li>)}
        </ul>
      </div>
    </section>}

    {orgPane === 'history' && <section className="ttech-org-pane" id="org-pane-history" role="tabpanel" aria-labelledby="org-tab-history">
      {!history && !error && <p role="status">변경 이력을 불러오는 중입니다.</p>}
      {history?.length === 0 && <p className="ttech-org-empty">기록된 변경이 없습니다.</p>}
      {!!history?.length && <ol className="ttech-org-history ttech-org-scroll">{history.map(entry => <li key={entry.id}>
        <div className="ttech-history-head"><strong>{entry.actor} → {entry.target}</strong>
          <time dateTime={entry.changedAt}>{new Date(entry.changedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</time></div>
        {/* 계정 상태는 만든 때(꺼짐→켜짐)와 삭제한 때(켜짐→꺼짐)만 바뀌므로 '새 계정'·'계정 삭제'로 보여 준다. */}
        <ul>{Object.entries(entry.changes).map(([field, change]) => <li key={field}>
          {field === 'isActive' ? <b className={change.after ? undefined : 'ttech-history-deleted'}>{change.after ? '새 계정' : '계정 삭제'}</b>
            : <><span>{changeLabels[field]}</span> {historyValue(field, change.before)} → <b>{historyValue(field, change.after)}</b></>}
        </li>)}</ul>
      </li>)}</ol>}
    </section>}
  </div>
}
