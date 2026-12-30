import { askConfirm, askDiscard } from '../components/ask-confirm'
import { useEffect, useState, type FormEvent } from 'react'
import { BadgeCheck, Building2, History, KeyRound, Minus, Plus, Search, Settings, Users, X } from 'lucide-react'
import { teamGet, teamKindLabels, teamWrite, titleLabel, uniqueTitles, type JobTitle, type Team, type TeamKind, type TeamUser, type Title } from '../api/team'
import PickMenu, { type PickItem } from '../components/PickMenu'
import PasswordReset from '../components/PasswordReset'
import JobTitleAdmin from './JobTitleAdmin'

type Account = { id: number; name: string; email: string; isAdmin: boolean; isActive: boolean; title: Title | null; titleName: string | null; teamId: number | null; managedTeamId: number | null; teamName: string; canManageOrg: boolean; canManageWork: boolean; canManageTeamWork: boolean; canViewAllTeams: boolean; canViewAllMeetings: boolean; canViewAllReports: boolean; canApproveReports: boolean }
// 조직관리의 팀 목록(teams/manage): 전 팀이지만 업무 건수는 없다.
type OrgTeam = Omit<Team, 'todayCount' | 'overdueCount'>
type Permission = 'canManageOrg' | 'canManageWork' | 'canManageTeamWork' | 'canViewAllTeams' | 'canViewAllMeetings' | 'canViewAllReports' | 'canApproveReports'
// 이름만 보고 무엇을 할 수 있는지 알 수 있게 '할 수 있는 일'로 쓰고, 설명은 표 제목 바로 아래에 둔다(2026-12-29 사용자 요청).
const permissionGroups: { name: string; items: { key: Permission; label: string; text: string }[] }[] = [
  // 무엇에 관한 권한인지 묶음으로 나눈다(2026-12-30 사용자 요청). 우리 팀 것은 권한 없이 보이므로 조회에는 '다른 팀'을 붙인다.
  { name: '업무', items: [
    { key: 'canViewAllTeams', label: '다른 팀 업무 조회', text: '다른 팀의 업무와 전체 현황을 보기만' },
    { key: 'canManageTeamWork', label: '팀원 업무 수정·삭제', text: '우리 팀 업무를 대신 고치고 담당자도 변경' }] },
  { name: '회의록', items: [
    { key: 'canViewAllMeetings', label: '다른 팀 회의록 조회', text: '다른 팀의 회의록을 보기만' }] },
  { name: '주간보고', items: [
    { key: 'canViewAllReports', label: '다른 팀 주간보고 조회', text: '다른 팀의 개인·팀 보고와 결재된 종합 보고를 보기만' },
    { key: 'canApproveReports', label: '종합 보고 작성·결재', text: '다른 팀 주간보고를 보고 종합 보고를 쓰고 결재' }] },
  { name: '관리', items: [
    { key: 'canManageOrg', label: '직원·팀 관리', text: '직원 계정, 팀, 직급을 추가·수정·삭제' },
    { key: 'canManageWork', label: '업무구분 관리', text: '견적·회의 같은 업무구분을 추가·수정·삭제' }] },
]
const permissions = permissionGroups.flatMap(group => group.items)
type TeamInput = { name: string; kind: TeamKind; location: string }
type Draft = { title: Title | null; teamId: number | null }
type OrgChange = { id: number; actor: string; target: string; changedAt: string; changes: Record<string, { before: string | number | boolean | null; after: string | number | boolean | null }> }
const changeLabels: Record<string, string> = { title: '직급', teamId: '소속 팀', managedTeamId: '담당 팀', isAdmin: '회사 관리', password: '비밀번호', canManageOrg: '직원·팀 관리 권한', canManageWork: '업무구분 관리 권한', canManageTeamWork: '팀원 업무 수정·삭제 권한', canViewAllTeams: '다른 팀 업무 조회 권한', canViewAllMeetings: '다른 팀 회의록 조회 권한', canViewAllReports: '다른 팀 주간보고 조회 권한', canApproveReports: '종합 보고 작성·결재 권한', isActive: '계정 상태' }
const kinds = Object.keys(teamKindLabels) as TeamKind[]
// 아바타 색은 직급으로 나눠 카드 목록에서 한눈에 구분되게 한다.
const titleTone: Record<Title, string> = { 대표: 'ceo', 본부장: 'director', 팀장: 'lead' }
const permissionNote = '관리자는 일곱 가지 권한을 모두 갖고 있고, 모든 팀의 업무를 수정·삭제할 수 있습니다. 다른 사람의 개인 업무는 어떤 권한으로도 볼 수 없습니다.'
// 고르는 칸의 마지막 항목: 고르면 값을 바꾸지 않고 그 목록을 관리하는 탭으로 간다.
const MANAGE = '+'

// 팝업에 보일 이름 목록: 넷부터는 '외 N'으로 줄인다.
const summarize = (names: string[]) => names.length > 3 ? names.slice(0, 3).join(', ') + ' 외 ' + (names.length - 3) : names.join(', ')

function message(error: unknown) {
  return error instanceof Error ? error.message : '다시 시도해 주세요.'
}

// 팀과 계정 관리(관리 > 조직관리). 관리자와 조직관리 권한을 받은 직원이 쓰고, '권한' 탭은 관리자만 본다(2026-12-29).
// 2026-12-18 화면 정리: PC·휴대폰 모두 위쪽 탭(사용자·팀·변경 이력)으로 한 목록씩 보고, 목록은 화면 높이 안에서만 스크롤한다.
// 직원 추가는 사용자 탭, 팀 추가는 팀 탭에서 한다. 버튼을 누르면 그 그리드 맨 아래에 입력 줄이 생긴다(2026-12-29).
// 사용자 카드의 직급·팀은 바로 저장하지 않고 고친 카드를 모아 두었다가 도구 줄의 저장 버튼 하나로 한꺼번에 저장한다.
// 2026-12-21 간소화: 위쪽 요약 숫자 카드를 없애고 개수는 탭에 붙였다. 팀 칩 대신 팀 드롭다운 하나로 거르고,
// 사용자·팀은 큰 카드 대신 한 줄 목록(표 머리 + 줄)으로 보여 한 화면에 더 많이 보이게 했다. 저장·권한 규칙은 그대로다.
// 같은 날 활성 스위치를 빼고 계정 삭제를 넣었다: 줄 앞 체크로 고르고 저장 옆 '삭제' 버튼으로 지운다.
// 삭제는 로그인을 막고 목록에서 숨기는 것이며, 맡았던 업무·보고서·변경 이력은 남는다(서버 team-org.mjs).
type OrgPane = 'users' | 'teams' | 'titles' | 'permissions' | 'history'
const orgPanes = [['users', '사용자', Users], ['teams', '팀', Building2], ['titles', '직급', BadgeCheck], ['permissions', '권한', KeyRound], ['history', '변경 이력', History]] as const

export default function OrgAdmin({ reloadTeams: reloadShellTeams, user }: { reloadTeams: () => Promise<void>; user: TeamUser }) {
  const [teams, setTeams] = useState<OrgTeam[]>([])
  const [accounts, setAccounts] = useState<Account[]>()
  const [jobTitles, setJobTitles] = useState<JobTitle[]>([])
  const [error, setError] = useState('')
  const [orgPane, setOrgPane] = useState<OrgPane>('users')
  const [adding, setAdding] = useState<'member' | 'team'>()
  // 방금 저장한 줄(id). 새 자리로 옮겨 간 줄을 보이게 스크롤하고 잠깐 강조한다.
  const [placed, setPlaced] = useState('')
  const [search, setSearch] = useState('')
  const [teamFilter, setTeamFilter] = useState('')
  const [feedback, setFeedback] = useState('')
  const [pending, setPending] = useState(false)
  // 톱니바퀴(managing)를 켜야 체크박스가 나오고, 체크한 직원(selected)과 팀(pickedTeams)을 위쪽 수정·삭제 버튼으로 한꺼번에 처리한다.
  const [managing, setManaging] = useState(false)
  const [editing, setEditing] = useState(false)
  const [pickedTeams, setPickedTeams] = useState<number[]>([])
  const [teamDrafts, setTeamDrafts] = useState<Record<number, TeamInput>>({})
  const [newTitle, setNewTitle] = useState<Title>('프로')
  const [newTeam, setNewTeam] = useState('')
  const [newKind, setNewKind] = useState<TeamKind>('SALES')
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [selected, setSelected] = useState<number[]>([])
  const [resetting, setResetting] = useState<Account>()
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
    Promise.all([teamGet<Account[]>('users', controller.signal), teamGet<OrgTeam[]>('teams/manage', controller.signal), teamGet<JobTitle[]>('titles', controller.signal)]).then(([accounts, teams, titles]) => {
      setJobTitles(titles)
      setTeams(teams)
      setAccounts(accounts)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!placed) return
    document.getElementById(placed)?.scrollIntoView({ block: 'center' })
    const timer = setTimeout(() => setPlaced(''), 2500)
    return () => clearTimeout(timer)
  }, [placed])

  // +를 누르면 그리드 맨 아래의 입력 줄로 내려간다(휴대폰은 페이지 전체가 스크롤된다).
  useEffect(() => {
    if (adding) document.getElementById('org-add-row')?.scrollIntoView({ block: 'center' })
  }, [adding])

  async function reloadTeams() {
    setTeams(await teamGet<OrgTeam[]>('teams/manage'))
    await reloadShellTeams()
  }

  // 직급을 고친 뒤: 직급 목록과 이름이 보이는 직원 목록을 함께 새로 읽는다.
  async function reloadTitles() {
    const [titles, accounts] = await Promise.all([teamGet<JobTitle[]>('titles'), teamGet<Account[]>('users')])
    setJobTitles(titles)
    setAccounts(accounts)
  }

  // 권한은 체크하면 그 권한만 바로 저장한다. 받은 직원은 다음 화면 이동부터 적용된다.
  function savePermission(account: Account, key: Permission, on: boolean) {
    void run(async () => {
      await teamWrite('users/' + account.id + '/permissions', 'PUT', { [key]: on })
      setAccounts(await teamGet<Account[]>('users'))
      if (history) loadHistory()
      return `${account.name}님의 ${changeLabels[key]}을 ${on ? '부여' : '회수'}했습니다.`
    })
  }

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

  function addTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name') ?? '').trim()
    void run(async () => {
      const saved = await teamWrite<{ id: number }>('teams', 'POST', { name, kind: newKind, location: String(data.get('location') ?? '').trim() })
      await reloadTeams()
      setAdding(undefined)
      setPlaced('org-team-' + saved.id)
      return name + ' 팀을 추가했습니다.'
    })
  }

  const teamDraftOf = (team: OrgTeam): TeamInput => teamDrafts[team.id] ?? { name: team.name, kind: team.kind, location: team.location }
  const changedTeams = teams.filter(team => {
    const draft = teamDraftOf(team)
    return draft.name.trim() !== team.name || draft.kind !== team.kind || draft.location.trim() !== team.location
  })
  function closeEdit() {
    setEditing(false)
    setSelected([])
    setPickedTeams([])
    setDrafts({})
    setTeamDrafts({})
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

  async function saveAccounts(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!accounts) return
    const changed = accounts.filter(account => drafts[account.id])
    if (!changed.length && !changedTeams.length) return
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
        if (!await askConfirm({ title: '팀장을 바꿀까요?', name: `${holder.name} → ${account.name}`, text: `${teams.find(team => team.id === lead)?.name ?? '이 팀'}의 팀장이 바뀌어요. 지금 팀장은 ${holder.title === '팀장' ? '프로가 돼요' : '팀장 자리에서만 내려와요'}.`, action: '바꾸기' })) return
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
      let savedTeams = 0
      let failure: Error | undefined
      for (const team of changedTeams) {
        const { name, kind, location } = teamDraftOf(team)
        try {
          await teamWrite('teams/' + team.id, 'PUT', { name: name.trim(), kind, location: location.trim() })
          savedTeams++
        } catch (error) {
          failure = new Error((savedTeams ? '팀 ' + savedTeams + '개는 저장했고, ' : '') + team.name + ' 팀은 저장하지 못했습니다. ' + message(error))
          break
        }
      }
      for (const account of failure ? [] : ordered) {
        const { title, teamId } = drafts[account.id]
        try {
          await teamWrite('users/' + account.id, 'PUT', {
            teamId, title, managedTeamId: title === '본부장' ? account.managedTeamId : null, replaceLead: replace.has(account.id),
          })
          done.push(account.id)
        } catch (error) {
          failure = new Error((savedTeams ? '팀 ' + savedTeams + '개는 저장했고, ' : '') + (done.length ? done.length + '명은 저장했고, ' : '') + account.name + '님은 저장하지 못했습니다. ' + message(error))
          break
        }
      }
      setDrafts(current => {
        const copy = { ...current }
        for (const id of done) delete copy[id]
        return copy
      })
      if (done.length || savedTeams) {
        setAccounts(await teamGet<Account[]>('users'))
        if (history) loadHistory()
        await reloadTeams()
      }
      if (failure) throw failure
      if (editing) {
        closeEdit()
        setPlaced(done.length ? 'org-member-' + done[0] : 'org-team-' + changedTeams[0].id)
      }
      return [savedTeams && '팀 ' + savedTeams + '개', done.length && done.length + '명의 소속'].filter(Boolean).join('와 ') + '을 저장했습니다.'
    })
  }

  function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (newTitle === '팀장' && !newTeam) {
      setError('팀장은 맡을 팀을 골라 주세요.')
      return
    }
    const data = new FormData(event.currentTarget)
    void run(async () => {
      const account = await teamWrite<Account>('users', 'POST', {
        name: data.get('name'), email: data.get('email'), password: data.get('password'), title: newTitle, teamId: Number(newTeam) || null,
      })
      setAdding(undefined)
      setSearch('')
      setTeamFilter('')
      setAccounts(await teamGet<Account[]>('users'))
      await reloadTeams()
      if (history) loadHistory()
      setPlaced('org-member-' + account.id)
      return `${account.name}님을 ${account.teamName} · ${account.titleName}(으)로 추가했습니다.`
    })
  }

  // 팀 탭의 삭제: 체크한 직원은 팀에서 빼고(계정은 남음), 체크한 팀은 지운다. 직원을 먼저 빼야 그 팀을 지울 수 있다.
  async function removeFromTeams() {
    const removed = teams.filter(team => pickedTeams.includes(team.id))
    const question = [
      leaving.length && `직원 ${leaving.length}명의 계정은 ‘소속 팀 없음’에 남아요.${leaving.some(account => account.title === '팀장') ? ' 팀장은 프로가 돼요.' : ''}`,
      removed.length && `삭제한 팀 ${removed.length}개는 되돌릴 수 없어요.`,
    ].filter(Boolean).join(' ')
    const title = !removed.length ? '팀에서 뺄까요?' : leaving.length ? '팀에서 빼고 팀을 삭제할까요?' : '팀을 삭제할까요?'
    if (!await askConfirm({ title, name: summarize([...leaving, ...removed].map(item => item.name)), text: question, action: removed.length ? '삭제' : '빼기', tone: 'danger' })) return
    void run(async () => {
      let members = 0, deleted = 0
      let failure: Error | undefined
      try {
        for (const account of leaving) {
          const title = account.title === '팀장' ? '프로' : account.title
          await teamWrite('users/' + account.id, 'PUT', { teamId: null, title, managedTeamId: title === '본부장' ? account.managedTeamId : null, replaceLead: false })
          members++
        }
        for (const team of removed) {
          await teamWrite('teams/' + team.id, 'DELETE').catch(error => { throw new Error(team.name + ': ' + message(error)) })
          deleted++
        }
      } catch (error) {
        failure = error as Error
      }
      const done = [members && '직원 ' + members + '명을 팀에서 뺐습니다.', deleted && '팀 ' + deleted + '개를 삭제했습니다.'].filter(Boolean).join(' ')
      setAccounts(await teamGet<Account[]>('users'))
      await reloadTeams()
      if (history) loadHistory()
      setSelected([])
      setPickedTeams(removed.slice(deleted).map(team => team.id))
      if (failure) throw new Error((done ? done + ' ' : '') + failure.message)
      return done
    })
  }

  // 비밀번호 재설정(관리자만, 한 명씩). 새 비밀번호는 저장한 직후 한 번만 보여 준다.
  const resetTarget = user.isAdmin && selected.length === 1 ? accounts?.find(account => account.id === selected[0]) : undefined
  function resetPassword(account: Account, password: string) {
    setResetting(undefined)
    void run(async () => {
      await teamWrite('users/' + account.id + '/password', 'PUT', { password })
      setSelected([])
      if (history) loadHistory()
      return `${account.name}님의 새 비밀번호는 ${password} 입니다. 지금만 보이니 본인에게 알려 주고, 설정에서 바꾸게 해 주세요.`
    })
  }

  // 고른 계정을 삭제합니다. 한 명씩 보내고, 중간에 실패하면 그때까지 지운 사람 수와 실패한 사람을 알려 줍니다.
  async function deleteAccounts() {
    if (!accounts || !selected.length) return
    const targets = accounts.filter(account => selected.includes(account.id))
    if (!await askConfirm({ title: `계정 ${targets.length}개를 삭제할까요?`, name: summarize(targets.map(account => account.name)), text: '로그인할 수 없고 목록에서 사라져요. 맡았던 업무와 기록은 남아요.', action: '삭제', tone: 'danger' })) return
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

  const keyword = search.trim().toLowerCase()
  const shownAccounts = accounts?.filter(account =>
    (!keyword || account.name.toLowerCase().includes(keyword) || account.email.toLowerCase().includes(keyword))
    && (!teamFilter || (teamFilter === 'none' ? !account.teamId || !teams.some(team => team.id === account.teamId) : String(account.teamId) === teamFilter)))
  const changedCount = Object.keys(drafts).length
  // 삭제할 수 있는 계정: 내 계정과 관리자 계정은 빼고, 지금 보이는(검색·팀으로 거른) 계정만.
  const deletable = (shownAccounts ?? []).filter(account => account.id !== user.id && !account.isAdmin).map(account => account.id)
  const pickedShown = deletable.filter(id => selected.includes(id)).length
  // 체크한 직원 중 지금 팀에 속한 사람(팀에서 뺄 수 있는 사람).
  const leaving = accounts?.filter(account => selected.includes(account.id) && account.teamId) ?? []
  const pickedCount = selected.length + pickedTeams.length
  const openPane = async (name: OrgPane) => {
    if (name === orgPane) return
    if (adding === 'member' && !await askDiscard('입력 중인 직원 정보는 사라져요.')) return
    if ((changedCount || changedTeams.length) && !await askDiscard()) return
    closeEdit()
    setManaging(false)
    setError('')
    setFeedback('')
    setOrgPane(name)
    setAdding(undefined)
    setNewTitle('프로')
    // 직원 수가 바뀌었을 수 있어 직급 목록은 열 때마다 새로 읽는다.
    if (name === 'titles') reloadTitles().catch(error => setError(message(error)))
    if (name === 'history' && !history) loadHistory()
  }

  // 직급·소속 팀 고르기 창의 줄. 이미 다른 사람이 맡은 대표·본부장과 고를 수 없는 팀은 이유와 함께 흐리게 보인다.
  const titleItems = (others: { name: string; title: Title | null }[]): PickItem[] => [
    ...jobTitles.map(({ code, name }) => {
      const holder = uniqueTitles.includes(code) ? others.find(other => other.title === code) : undefined
      return { value: code, name, note: holder ? holder.name + '님이 맡고 있어요' : code === '팀장' ? '팀에 1명' : undefined, disabled: !!holder }
    }),
    { value: MANAGE, name: '직급 추가·삭제', icon: Settings, group: '관리' },
  ]
  const teamItems = (title: Title | null, lockLed = false): PickItem[] => [
    ...(title === '팀장' ? [] : [{ value: '', name: title && uniqueTitles.includes(title) ? '회사 소속' : '소속 팀 없음', icon: Minus }]),
    ...teams.map(team => ({ value: String(team.id), name: team.name, icon: Building2, disabled: lockLed && title === '팀장' && !!team.leadName,
      note: title === '팀장' && team.leadName ? '팀장 ' + team.leadName.replace(/\s*\(.*\)$/, '') : undefined })),
    ...(orgPane === 'users' ? [{ value: MANAGE, name: '팀 추가·삭제', icon: Settings, group: '관리' }] : []),
  ]
  const kindItems: PickItem[] = kinds.map(kind => ({ value: kind, name: teamKindLabels[kind] }))
  // 직원 한 줄(체크 | 이름·이메일 | 직급 | 소속 팀). 톱니바퀴를 켜고 체크한 뒤 위의 '수정'을 눌러야 고르는 칸으로 바뀐다.
  const userRow = (account: Account) => {
    const draft = draftOf(account)
    const title = draft.title
    const ownAccount = account.id === user.id
    const higherRank = account.isAdmin
    const changed = !!drafts[account.id]
    const picked = selected.includes(account.id)
    const readOnly = ownAccount || higherRank || !(editing && picked)
    return <li key={account.id} id={'org-member-' + account.id} className={'ttech-org-row ttech-user-row' + (placed === 'org-member-' + account.id ? ' ttech-org-placed' : '') + (changed ? ' ttech-org-row-changed' : '') + (picked ? ' ttech-org-row-picked' : '')}>
      {ownAccount || higherRank ? <span aria-hidden="true" /> : <input type="checkbox" className="ttech-row-check" checked={picked} disabled={pending || editing}
        aria-label={account.name + ' 고르기'}
        onChange={event => setSelected(current => event.target.checked ? [...current, account.id] : current.filter(id => id !== account.id))} />}
      <span className="ttech-row-person">
        <span className={'ttech-avatar ttech-avatar-' + (title && titleTone[title] || 'pro')} aria-hidden="true">{account.name.slice(0, 1)}</span>
        <span className="ttech-card-title">
          <strong>{account.name}{ownAccount && <small className="ttech-own-account">내 계정</small>}{changed && <small className="ttech-changed-mark">변경</small>}</strong>
          <span className="ttech-card-email">{account.email}</span>
        </span>
      </span>
      {readOnly ? <>
        <span className="ttech-row-static" data-label="직급">{titleLabel(account)}</span>
        <span className="ttech-row-static" data-label="소속 팀">{account.teamName}</span>
      </> : <>
        <PickMenu name={account.name + ' 직급'} className={'ttech-pick' + (title !== account.title ? ' ttech-pick-changed' : '')} current={title ?? ''}
          items={titleItems(accounts?.filter(other => other.id !== account.id).map(other => ({ name: other.name, title: draftOf(other).title })) ?? [])}
          onPick={value => value === MANAGE ? openPane('titles') : changeDraft(account, { title: value })} />
        <PickMenu name={account.name + ' 소속 팀'} className={'ttech-pick' + (draft.teamId !== account.teamId ? ' ttech-pick-changed' : '')} current={String(draft.teamId ?? '')}
          label={title === '팀장' && !draft.teamId ? '팀 선택' : undefined} items={teamItems(title)}
          onPick={value => value === MANAGE ? openPane('teams') : changeDraft(account, { teamId: Number(value) || null })} />
      </>}
    </li>
  }
  // 2026-12-29 사용자 결정: 사용자 탭은 팀으로 묶지 않고 전체를 한 목록으로, 팀 탭은 팀마다 소속 직원을 묶어 보여 준다.
  // 순서는 둘 다 직급(대표·본부장·팀장·프로) → 이름 순.
  const known = new Set(teams.map(team => team.id))
  const titleRank = (title: Title | null) => jobTitles.findIndex(item => item.code === title)
  const byRank = (a: Account, b: Account) => (a.isAdmin ? -1 : 0) - (b.isAdmin ? -1 : 0)
    || titleRank(a.title) - titleRank(b.title) || a.name.localeCompare(b.name, 'ko')
  const sortedAccounts = [...accounts ?? []].sort(byRank)
  const noTeamAccounts = sortedAccounts.filter(account => !account.teamId || !known.has(account.teamId))
  const memberRows = (members: Account[]) => members.length
    ? <ul className="ttech-org-rows">{members.map(userRow)}</ul>
    : <p className="ttech-muted ttech-team-empty">소속 직원이 없습니다.</p>
  // 팀 이름 줄. 체크하고 '수정'을 누르면 그 자리에서 입력 칸으로 바뀐다.
  const teamHead = (team: OrgTeam) => {
    const picked = pickedTeams.includes(team.id)
    const draft = teamDraftOf(team)
    const change = (patch: Partial<TeamInput>) => setTeamDrafts(current => ({ ...current, [team.id]: { ...draft, ...patch } }))
    return <div className={'ttech-org-group-head' + (placed === 'org-team-' + team.id ? ' ttech-org-placed' : '') + (picked ? ' ttech-org-row-picked' : '')}>
      <input type="checkbox" className="ttech-row-check" checked={picked} disabled={pending || editing} aria-label={team.name + ' 팀 고르기'}
        onChange={event => setPickedTeams(current => event.target.checked ? [...current, team.id] : current.filter(id => id !== team.id))} />
      {editing && picked ? <span className="ttech-team-fields">
        <input aria-label={team.name + ' 팀 이름'} required maxLength={60} value={draft.name} onChange={event => change({ name: event.target.value })} />
        <PickMenu name={team.name + ' 유형'} className="sw-field-pick" current={draft.kind} items={kindItems} onPick={value => change({ kind: value as TeamKind })} />
        <input aria-label={team.name + ' 근무지'} required maxLength={20} value={draft.location} onChange={event => change({ location: event.target.value })} />
      </span> : <>
        <span className={'ttech-group-dot ttech-group-dot-' + team.kind.toLowerCase()} aria-hidden="true" />
        <h3>{team.name}</h3><span className="ttech-group-count">{team.memberCount}명</span>
        <small>{[teamKindLabels[team.kind], team.leadName ? '팀장 ' + team.leadName : '팀장 없음', team.location].join(' · ')}</small>
      </>}
    </div>
  }
  const openAdd = (kind: 'member' | 'team') => { setAdding(adding === kind ? undefined : kind); setNewTitle('프로'); setNewTeam(''); setNewKind('SALES'); closeEdit(); setError(''); setFeedback('') }

  async function toggleManaging() {
    if (editing && (changedCount || changedTeams.length) && !await askDiscard()) return
    closeEdit()
    setAdding(undefined)
    setManaging(!managing)
  }
  // 도구 줄 오른쪽(사용자·팀 탭 공통): 체크했을 때의 수정·삭제(수정 중이면 취소·저장) | 톱니바퀴.
  const manageTools = (formId: string, removal: { label: string; title: string; disabled: boolean; run: () => void }) => <>
    {managing && !pickedCount && <span className="ttech-org-count ttech-org-hint">고칠 줄을 체크하세요</span>}
    <span className={'ttech-org-save' + (pickedCount ? ' ttech-org-save-dirty' : '')}>
      <span className="ttech-org-save-note">{[pickedTeams.length && '팀 ' + pickedTeams.length + '개', selected.length && '직원 ' + selected.length + '명'].filter(Boolean).join(' · ')} {editing ? '수정 중' : '선택'}</span>
      {editing ? <>
        <button type="button" className="ttech-secondary" disabled={pending} onClick={closeEdit}>취소</button>
        <button key="save" type="submit" form={formId} disabled={pending || !(changedCount || changedTeams.length)}>저장</button>
      </> : <>
        <button key="edit" type="button" className="ttech-secondary" disabled={pending || !pickedCount} onClick={() => { setEditing(true); setAdding(undefined) }}>수정</button>
        {formId === 'org-users-form' && user.isAdmin && <button type="button" className="ttech-secondary" disabled={pending || !resetTarget} title={selected.length > 1 ? '한 명씩 바꿀 수 있습니다' : undefined}
          onClick={() => setResetting(resetTarget)}>비밀번호 재설정</button>}
        <button type="button" className="ttech-org-delete" disabled={pending || removal.disabled} onClick={removal.run} title={removal.title}>{removal.label}</button>
      </>}
    </span>
    <button type="button" className="ttech-org-add ttech-org-add-icon" aria-label="수정·삭제" title="수정·삭제" aria-pressed={managing} disabled={pending} onClick={toggleManaging}><Settings size={17} aria-hidden="true" /></button>
  </>

  const chipCount = (filter: string) => accounts?.filter(account => !filter ? true
    : filter === 'none' ? !account.teamId || !known.has(account.teamId) : String(account.teamId) === filter).length ?? 0

  return <div className="ttech-org">
    {resetting && <PasswordReset name={resetting.name} close={() => setResetting(undefined)} save={password => resetPassword(resetting, password)} />}
    <div className="ttech-org-tabs" role="tablist" aria-label="조직관리">{orgPanes.filter(([name]) => name !== 'permissions' || user.isAdmin).map(([name, label, Icon]) =>
      <button key={name} type="button" role="tab" id={'org-tab-' + name} aria-controls={'org-pane-' + name} aria-selected={orgPane === name}
        onClick={() => openPane(name)}><Icon size={16} aria-hidden="true" />{label}
        {name === 'users' && accounts && <b>{accounts.length}</b>}{name === 'teams' && <b>{teams.length}</b>}{name === 'titles' && <b>{jobTitles.length}</b>}</button>)}</div>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    <p className="sr-only" role="status">{feedback}</p>
    {feedback && <p className="ttech-feedback" aria-hidden="true">{feedback}</p>}

    {orgPane === 'users' && <section className="ttech-org-pane" id="org-pane-users" role="tabpanel" aria-labelledby="org-tab-users">
      <div className="ttech-org-toolbar">
        <label className="ttech-org-search"><Search size={16} aria-hidden="true" />
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="이름·이메일 검색" aria-label="사용자 검색" /></label>
        <PickMenu name="팀으로 거르기" className="ttech-org-team-filter" current={teamFilter} onPick={setTeamFilter} items={[
          { value: '', name: '전체 팀', note: chipCount('') + '명', icon: Users }, { value: 'none', name: '소속 팀 없음', note: chipCount('none') + '명', icon: Minus },
          ...teams.map(team => ({ value: String(team.id), name: team.name, note: chipCount(String(team.id)) + '명', icon: Building2 }))]} />
        {keyword && accounts && <span className="ttech-org-count">{shownAccounts?.length}명</span>}
        {manageTools('org-users-form', { label: '계정 삭제', title: '체크한 계정을 삭제합니다', disabled: !selected.length, run: deleteAccounts })}
        <button type="button" className={'ttech-org-add ttech-org-add-icon' + (adding === 'member' ? ' ttech-org-add-open' : '')} aria-label="직원 추가" title="직원 추가" aria-expanded={adding === 'member'}
          disabled={editing} onClick={() => { openAdd('member'); setSearch(''); setTeamFilter('') }}>
          {adding === 'member' ? <X size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}</button>
      </div>
      {!accounts && !error && <p role="status">사용자를 불러오는 중입니다.</p>}
      {shownAccounts?.length === 0 && <p className="ttech-org-empty">조건에 맞는 사용자가 없습니다.</p>}
      {accounts && (!!shownAccounts?.length || adding === 'member') && <div className="ttech-org-users-form">
        <div className={'ttech-org-scroll ttech-org-groups ttech-org-table' + (managing ? ' ttech-managing' : '')}>
          {/* 표 머리: 평소엔 칸 이름, 하나라도 고르면 'N명 선택됨 · 선택 해제' 줄로 바뀐다. 일부만 고르면 전체 체크는 '–'. */}
          <div className={'ttech-org-row ttech-user-row ttech-org-row-head' + (pickedShown ? ' ttech-org-row-head-picking' : '')}>
            {deletable.length ? <input type="checkbox" className="ttech-row-check" aria-label="보이는 계정 모두 고르기" disabled={pending || editing}
              checked={pickedShown > 0 && pickedShown === deletable.length}
              ref={element => { if (element) element.indeterminate = pickedShown > 0 && pickedShown < deletable.length }}
              onChange={event => setSelected(current => event.target.checked ? [...new Set([...current, ...deletable])] : current.filter(id => !deletable.includes(id)))} /> : <span />}
            {pickedShown ? <span className="ttech-head-picking"><b>{selected.length}명 선택됨</b>
              {!editing && <button type="button" className="ttech-link" onClick={() => setSelected([])}>선택 해제</button>}</span>
              : <><span>이름</span><span>직급</span><span>소속 팀</span><span className="ttech-head-all">전체 선택</span></>}
          </div>
          <form id="org-users-form" onSubmit={saveAccounts} aria-label="사용자 소속 변경">
            <ul className="ttech-org-rows">{[...shownAccounts ?? []].sort(byRank).map(userRow)}</ul>
          </form>
          {adding === 'member' && <form id="org-add-row" className="ttech-grid-form ttech-grid-member" onSubmit={addMember} aria-label="직원 추가">
            <input name="name" aria-label="이름" placeholder="이름" required maxLength={80} autoComplete="off" autoFocus />
            <input name="email" type="email" aria-label="이메일" placeholder="이메일" required maxLength={254} autoComplete="off" />
            <input name="password" type="password" aria-label="초기 비밀번호" placeholder="초기 비밀번호" required maxLength={128} autoComplete="new-password" />
            <PickMenu name="직급" className="sw-field-pick" current={newTitle} items={titleItems(accounts)} onPick={value => {
              if (value === MANAGE) return openPane('titles')
              setNewTitle(value)
              if (value === '팀장' && teams.find(team => String(team.id) === newTeam)?.leadName) setNewTeam('')
            }} />
            <PickMenu name="소속 팀" className="sw-field-pick" current={newTeam} label={newTitle === '팀장' && !newTeam ? '팀 선택' : undefined}
              items={teamItems(newTitle, true)} onPick={value => value === MANAGE ? openPane('teams') : setNewTeam(value)} />
            <span className="ttech-grid-actions"><button type="submit" disabled={pending}>추가</button>
              <button type="button" className="ttech-secondary" onClick={() => setAdding(undefined)}>취소</button></span>
          </form>}
        </div>
      </div>}
    </section>}

    {orgPane === 'teams' && <section className="ttech-org-pane" id="org-pane-teams" role="tabpanel" aria-labelledby="org-tab-teams">
      <div className="ttech-org-toolbar">
        <span className="ttech-org-count">{teams.length}개 팀 · {teams.reduce((sum, team) => sum + team.memberCount, 0)}명</span>
        {manageTools('org-teams-form', { label: '삭제', title: '체크한 직원은 팀에서 빼고, 체크한 팀은 삭제합니다', disabled: !(leaving.length || pickedTeams.length), run: removeFromTeams })}
        <button type="button" className={'ttech-org-add ttech-org-add-icon' + (adding === 'team' ? ' ttech-org-add-open' : '')} aria-label="팀 추가" title="팀 추가" aria-expanded={adding === 'team'}
          disabled={editing} onClick={() => openAdd('team')}>{adding === 'team' ? <X size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}</button>
      </div>
      {!accounts && !error && <p role="status">팀을 불러오는 중입니다.</p>}
      {accounts && <div className={'ttech-org-scroll ttech-org-groups ttech-org-table ttech-team-groups' + (managing ? ' ttech-managing' : '')}>
        <div className="ttech-org-row ttech-user-row ttech-org-row-head" aria-hidden="true"><span /><span>이름</span><span>직급</span><span>소속 팀</span></div>
        <form id="org-teams-form" className="ttech-org-users-form" onSubmit={saveAccounts} aria-label="팀과 직원 수정">
          {teams.map(team => <section key={team.id} id={'org-team-' + team.id} className="ttech-org-group" aria-label={team.name}>
            {teamHead(team)}
            {memberRows(sortedAccounts.filter(account => account.teamId === team.id))}
          </section>)}
          {noTeamAccounts.length > 0 && <section className="ttech-org-group" aria-label="소속 팀 없음">
            <div className="ttech-org-group-head"><span className="ttech-row-check-space" aria-hidden="true" /><span className="ttech-group-dot ttech-group-dot-company" aria-hidden="true" />
              <h3>소속 팀 없음</h3><span className="ttech-group-count">{noTeamAccounts.length}명</span><small>관리자·대표·본부장 등</small></div>
            {memberRows(noTeamAccounts)}
          </section>}
        </form>
        {adding === 'team' && <form id="org-add-row" className="ttech-grid-form ttech-grid-team" onSubmit={addTeam} aria-label="팀 추가">
          <input name="name" aria-label="팀 이름" placeholder="팀 이름" required maxLength={60} autoFocus />
          <PickMenu name="유형" className="sw-field-pick" current={newKind} items={kindItems} onPick={value => setNewKind(value as TeamKind)} />
          <input name="location" aria-label="근무지" placeholder="근무지" required maxLength={20} defaultValue="대구 본사" />
          <span className="ttech-grid-actions"><button type="submit" disabled={pending}>추가</button>
            <button type="button" className="ttech-secondary" onClick={() => setAdding(undefined)}>취소</button></span>
        </form>}
      </div>}
    </section>}

    {orgPane === 'titles' && <section className="ttech-org-pane" id="org-pane-titles" role="tabpanel" aria-labelledby="org-tab-titles">
      <JobTitleAdmin rows={jobTitles} reload={reloadTitles} />
    </section>}

    {orgPane === 'permissions' && user.isAdmin && <section className="ttech-org-pane" id="org-pane-permissions" role="tabpanel" aria-labelledby="org-tab-permissions">
      <div className="ttech-org-toolbar">
        <label className="ttech-org-search"><Search size={16} aria-hidden="true" />
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="이름·이메일 검색" aria-label="권한을 줄 사용자 검색" /></label>
        {accounts && <span className="ttech-org-count">권한 받은 직원 {accounts.filter(account => !account.isAdmin && permissions.some(({ key }) => account[key])).length}명</span>}
      </div>
      {/* 휴대폰은 표 머리가 없어 설명을 접어 두고, 그보다 넓으면 표 머리에 함께 보인다. */}
      <details className="ttech-permission-guide"><summary>권한 설명 보기</summary>
        <dl>{permissions.map(({ key, label, text }) => <div key={key}><dt>{label}</dt><dd>{text}</dd></div>)}</dl><p>{permissionNote}</p></details>
      <p className="ttech-muted ttech-category-note ttech-permission-note">{permissionNote}</p>
      <div className="ttech-org-scroll ttech-org-table ttech-permission-table">
        <div className="ttech-org-row ttech-permission-row ttech-org-row-head" aria-hidden="true"><span>이름</span>
          {permissionGroups.map(group => <b key={group.name} style={{ gridColumn: `span ${group.items.length}` }}>{group.name}</b>)}{permissions.map(({ key, label, text }) => <span key={key}>{label}<small>{text}</small></span>)}</div>
        <ul className="ttech-org-rows">{accounts?.filter(account => !account.isAdmin && (!keyword || account.name.toLowerCase().includes(keyword) || account.email.toLowerCase().includes(keyword))).map(account =>
          <li key={account.id} className="ttech-org-row ttech-permission-row">
            <span className="ttech-card-title"><strong>{account.name.replace(/\s*\(.*\)$/, '')}</strong><span className="ttech-card-email">{account.teamName} · {titleLabel(account)}</span></span>
            {permissions.map(({ key, label }) => {
              // 팀원 업무 수정·삭제는 소속 팀이 있어야 쓸 수 있다(이미 준 권한은 뺄 수 있게 둔다).
              const noTeam = key === 'canManageTeamWork' && !account.teamId && !account[key]
              return <label key={key} className="ttech-permission" title={noTeam ? '소속 팀이 있어야 줄 수 있어요' : undefined}>
                <input type="checkbox" checked={account[key]} disabled={pending || noTeam} aria-label={`${account.name} ${label} 권한`}
                  onChange={event => savePermission(account, key, event.target.checked)} /><span aria-hidden="true">{label}</span></label>
            })}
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
