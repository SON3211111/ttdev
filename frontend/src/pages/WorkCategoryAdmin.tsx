import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Settings, X } from 'lucide-react'
import { teamGet, teamWrite } from '../api/team'
import { askConfirm, askDiscard } from '../components/ask-confirm'
import ColorPick from '../components/ColorPick'
import { colorPalette } from '../components/color-palette'
import { loadWorkCategories, type WorkCategory } from '../components/work-categories'

type Row = WorkCategory & { usageCount: number }
type Draft = Pick<WorkCategory, 'name' | 'groupName' | 'color'>
const message = (error: unknown) => error instanceof Error ? error.message : '다시 시도해 주세요.'
const draftOf = ({ name, groupName, color }: Draft): Draft => ({ name: name.trim(), groupName: groupName.trim(), color })

// 업무구분 관리: 업무 등록에서 고르는 업무구분을 추가·수정·삭제한다. 조직관리처럼 톱니바퀴를 켜고 체크한 뒤
// 위쪽 버튼으로 처리하며, 추가 줄은 맨 아래에 생긴다(2026-12-29 사용자 요청).
// 업무에 쓰인 구분(휴지통 포함)과 프로그램 기능에 쓰는 기본 구분은 서버가 삭제를 막는다.
export default function WorkCategoryAdmin() {
  const [rows, setRows] = useState<Row[]>()
  const [picked, setPicked] = useState<string[]>([])
  const [managing, setManaging] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Draft>>()
  const [adding, setAdding] = useState(false)
  const [newColor, setNewColor] = useState('')
  const [placed, setPlaced] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const addRow = useRef<HTMLFormElement>(null)
  useEffect(() => { if (adding) addRow.current?.scrollIntoView({ block: 'center' }) }, [adding])

  useEffect(() => {
    const controller = new AbortController()
    teamGet<Row[]>('categories/manage', controller.signal).then(setRows).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [])

  const chosen = rows?.filter(row => picked.includes(row.code)) ?? []
  const changed = drafts ? chosen.filter(row => JSON.stringify(draftOf(drafts[row.code])) !== JSON.stringify(draftOf(row))) : []
  const locked = chosen.find(row => row.isSystem || row.usageCount > 0)
  // 고르는 창에서 다른 구분이 쓰는 색을 점으로 알리고, 새 구분은 아직 안 쓴 색으로 시작한다.
  const usedColors = (except?: string) => Object.fromEntries((rows ?? []).filter(row => row.code !== except).map(row => [drafts?.[row.code]?.color ?? row.color, row.name]))
  const freshColor = colorPalette.find(([color]) => !rows?.some(row => row.color === color))?.[0] ?? colorPalette[0][0]
  const groups = [...new Set(rows?.map(row => row.groupName))]

  async function run(action: () => Promise<string>) {
    setPending(true)
    setError('')
    setFeedback('')
    setPlaced(undefined)
    let done = ''
    try {
      done = await action()
      setPicked([])
      setDrafts(undefined)
      setAdding(false)
    } catch (error) {
      setError(message(error))
    }
    // 실패해도(다른 사람이 먼저 지움·사용 중) 목록을 최신으로 맞춘다.
    await Promise.all([teamGet<Row[]>('categories/manage').then(setRows), loadWorkCategories()]).catch(() => undefined)
    setFeedback(done)
    setPending(false)
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!drafts || !changed.length) return
    void run(async () => {
      for (const row of changed) await teamWrite('categories/' + row.code, 'PUT', draftOf(drafts[row.code]))
      return `업무구분 ${changed.length}개를 저장했습니다.`
    })
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const input = draftOf({ name: String(data.get('name')), groupName: String(data.get('groupName')), color: newColor || freshColor })
    void run(async () => {
      const created = await teamWrite<Row>('categories', 'POST', input)
      setPlaced(created.code)
      setNewColor('')
      return `‘${input.name}’ 업무구분을 추가했습니다.`
    })
  }

  async function remove() {
    if (!await askConfirm({ title: '업무구분을 삭제할까요?', name: chosen.map(row => row.name).join(', '), text: '새 업무에서 더는 고를 수 없어요.', action: '삭제', tone: 'danger' })) return
    void run(async () => {
      for (const row of chosen) await teamWrite('categories/' + row.code, 'DELETE')
      return `업무구분 ${chosen.length}개를 삭제했습니다.`
    })
  }

  async function toggleManaging() {
    if (changed.length && !await askDiscard()) return
    setManaging(!managing)
    setPicked([])
    setDrafts(undefined)
    setAdding(false)
    setError('')
    setFeedback('')
  }

  return <div className="ttech-org">
    {error && <p role="alert" className="ttech-error">{error}</p>}
    <p className="sr-only" role="status">{feedback}</p>
    {feedback && <p className="ttech-feedback" aria-hidden="true">{feedback}</p>}
    {!rows && !error && <p role="status">업무구분을 불러오는 중입니다.</p>}
    {rows && <>
      <div className="ttech-org-toolbar">
        <span className="ttech-org-count">업무구분 {rows.length}개</span>
        {managing && !chosen.length && <span className="ttech-org-count ttech-org-hint">고칠 줄을 체크하세요</span>}
        <span className={'ttech-org-save' + (chosen.length ? ' ttech-org-save-dirty' : '')}>
          <span className="ttech-org-save-note">{chosen.length}개 {drafts ? '수정 중' : '선택'}</span>
          {drafts ? <>
            <button type="button" className="ttech-secondary" disabled={pending} onClick={() => { setDrafts(undefined); setPicked([]); setError('') }}>취소</button>
            <button key="save" type="submit" form="work-categories-form" disabled={pending || !changed.length}>저장</button>
          </> : <>
            <button key="edit" type="button" className="ttech-secondary" disabled={pending} onClick={() => { setDrafts(Object.fromEntries(chosen.map(row => [row.code, draftOf(row)]))); setAdding(false) }}>수정</button>
            <button type="button" className="ttech-org-delete" disabled={pending || !!locked} onClick={remove}
              title={locked ? `‘${locked.name}’은(는) ${locked.isSystem ? '기본 구분이라' : '업무에 쓰이고 있어'} 삭제할 수 없습니다.` : undefined}>삭제</button>
          </>}
        </span>
        <button type="button" className="ttech-org-add ttech-org-add-icon" aria-label="수정·삭제" title="수정·삭제" aria-pressed={managing} disabled={pending}
          onClick={toggleManaging}><Settings size={17} aria-hidden="true" /></button>
        <button type="button" className={'ttech-org-add ttech-org-add-icon' + (adding ? ' ttech-org-add-open' : '')} aria-label="업무구분 추가" title="업무구분 추가" aria-expanded={adding}
          disabled={!!drafts} onClick={() => { setAdding(value => !value); setError(''); setFeedback('') }}>{adding ? <X size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}</button>
      </div>
      <div className={'ttech-org-scroll ttech-org-groups ttech-org-table ttech-team-groups' + (managing ? ' ttech-managing' : '')}>
        <div className="ttech-org-row ttech-title-row ttech-org-row-head" aria-hidden="true"><span /><span>이름</span><span>쓰는 업무</span><span>묶음</span></div>
        <datalist id="category-groups">{groups.map(group => <option key={group} value={group} />)}</datalist>
        <form id="work-categories-form" onSubmit={save} aria-label="업무구분 수정">
          <ul className="ttech-org-rows">{rows.map(row => {
            const on = picked.includes(row.code), draft = on ? drafts?.[row.code] : undefined
            const change = (value: Partial<Draft>) => setDrafts(current => current && { ...current, [row.code]: { ...current[row.code], ...value } })
            return <li key={row.code} className={'ttech-org-row ttech-title-row' + (on ? ' ttech-org-row-picked' : '') + (placed === row.code ? ' ttech-org-placed' : '')}>
              <input type="checkbox" className="ttech-row-check" checked={on} disabled={pending || !!drafts} aria-label={row.name + ' 업무구분 고르기'}
                onChange={event => setPicked(current => event.target.checked ? [...current, row.code] : current.filter(code => code !== row.code))} />
              {draft ? <span className="ttech-team-fields ttech-category-field">
                <ColorPick name={row.name + ' 색'} value={draft.color} used={usedColors(row.code)} onPick={color => change({ color })} />
                <input aria-label={row.name + ' 이름'} required maxLength={20} value={draft.name} onChange={event => change({ name: event.target.value })} />
              </span> : <span className="ttech-category-name"><i style={{ background: row.color }} aria-hidden="true" /><strong>{row.name}</strong>
                {row.isSystem && <small title="프로그램 기능에 쓰는 구분이라 삭제할 수 없습니다.">기본</small>}</span>}
              <span>{row.usageCount}건</span>
              {draft ? <span className="ttech-team-fields ttech-category-group"><input aria-label={row.name + ' 묶음'} required maxLength={20} list="category-groups" value={draft.groupName}
                onChange={event => change({ groupName: event.target.value })} /></span> : <span>{row.groupName}</span>}
            </li>
          })}</ul>
        </form>
        {adding && <form ref={addRow} className="ttech-grid-form ttech-grid-category" onSubmit={add} aria-label="업무구분 추가">
          <ColorPick name="색" value={newColor || freshColor} used={usedColors()} onPick={setNewColor} />
          <input name="name" aria-label="업무구분 이름" placeholder="이름 (예: 출장)" required maxLength={20} autoComplete="off" autoFocus />
          <input name="groupName" aria-label="묶음" placeholder="묶음" required maxLength={20} list="category-groups" defaultValue="공통" />
          <span className="ttech-grid-actions"><button type="submit" disabled={pending}>추가</button>
            <button type="button" className="ttech-secondary" onClick={() => { setAdding(false); setError('') }}>취소</button></span>
        </form>}
      </div>
    </>}
    <p className="ttech-muted ttech-category-note">업무에 쓰이고 있는 구분(휴지통 포함)과 ‘기본’ 구분은 삭제할 수 없습니다. 이름과 색을 바꾸면 기존 업무에도 바로 적용됩니다.</p>
  </div>
}
