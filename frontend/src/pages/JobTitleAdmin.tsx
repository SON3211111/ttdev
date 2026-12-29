import { askConfirm } from '../components/ask-confirm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Settings, X } from 'lucide-react'
import { teamWrite, type JobTitle } from '../api/team'

const message = (error: unknown) => error instanceof Error ? error.message : '다시 시도해 주세요.'
const rules: Record<string, string> = { 대표: '회사에 1명', 본부장: '회사에 1명', 팀장: '팀에 1명, 팀을 맡음', 프로: '기본 직급' }

// 조직관리 > 직급: 직급을 추가·수정·삭제한다. 사용자·팀 탭처럼 톱니바퀴를 켜고 체크한 뒤 위쪽 버튼으로 처리하며, 추가 줄은 맨 아래에 생긴다.
// 규칙에 쓰는 기본 직급 4개와 직원이 쓰는 직급은 서버가 삭제를 막는다.
export default function JobTitleAdmin({ rows, reload }: { rows: JobTitle[]; reload: () => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>([])
  const [managing, setManaging] = useState(false)
  const [names, setNames] = useState<Record<string, string>>()
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const addRow = useRef<HTMLFormElement>(null)
  useEffect(() => { if (adding) addRow.current?.scrollIntoView({ block: 'center' }) }, [adding])

  const chosen = rows.filter(row => picked.includes(row.code))
  const changed = names ? chosen.filter(row => names[row.code].trim() !== row.name) : []
  const locked = chosen.find(row => row.isSystem || row.usageCount > 0)

  async function run(action: () => Promise<string>) {
    setPending(true)
    setError('')
    setFeedback('')
    let done = ''
    try {
      done = await action()
      setPicked([])
      setNames(undefined)
      setAdding(false)
    } catch (error) {
      setError(message(error))
    }
    // 실패해도(다른 사람이 먼저 지움·사용 중) 목록을 최신으로 맞춘다.
    await reload().catch(() => undefined)
    setFeedback(done)
    setPending(false)
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!names || !changed.length) return
    void run(async () => {
      for (const row of changed) await teamWrite('titles/' + encodeURIComponent(row.code), 'PUT', { name: names[row.code].trim() })
      return `직급 ${changed.length}개의 이름을 저장했습니다.`
    })
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name')).trim()
    void run(async () => {
      await teamWrite('titles', 'POST', { name })
      return `‘${name}’ 직급을 추가했습니다.`
    })
  }

  async function remove() {
    if (!await askConfirm({ title: '직급을 삭제할까요?', name: chosen.map(row => row.name).join(', '), text: '더는 이 직급을 고를 수 없어요.', action: '삭제', tone: 'danger' })) return
    void run(async () => {
      for (const row of chosen) await teamWrite('titles/' + encodeURIComponent(row.code), 'DELETE')
      return `직급 ${chosen.length}개를 삭제했습니다.`
    })
  }

  return <>
    {error && <p role="alert" className="ttech-error">{error}</p>}
    <p className="sr-only" role="status">{feedback}</p>
    {feedback && <p className="ttech-feedback" aria-hidden="true">{feedback}</p>}
    <div className="ttech-org-toolbar">
      <span className="ttech-org-count">직급 {rows.length}개</span>
      {managing && !chosen.length && <span className="ttech-org-count ttech-org-hint">고칠 줄을 체크하세요</span>}
      <span className={'ttech-org-save' + (chosen.length ? ' ttech-org-save-dirty' : '')}>
        <span className="ttech-org-save-note">{chosen.length}개 {names ? '수정 중' : '선택'}</span>
        {names ? <>
          <button type="button" className="ttech-secondary" disabled={pending} onClick={() => { setNames(undefined); setPicked([]) }}>취소</button>
          <button key="save" type="submit" form="org-titles-form" disabled={pending || !changed.length}>저장</button>
        </> : <>
          <button key="edit" type="button" className="ttech-secondary" disabled={pending} onClick={() => { setNames(Object.fromEntries(chosen.map(row => [row.code, row.name]))); setAdding(false) }}>수정</button>
          <button type="button" className="ttech-org-delete" disabled={pending || !!locked} onClick={remove}
            title={locked ? `‘${locked.name}’은(는) ${locked.isSystem ? '기본 직급이라' : '직원이 쓰고 있어'} 삭제할 수 없습니다.` : undefined}>삭제</button>
        </>}
      </span>
      <button type="button" className="ttech-org-add ttech-org-add-icon" aria-label="수정·삭제" title="수정·삭제" aria-pressed={managing} disabled={pending}
        onClick={() => { setManaging(!managing); setPicked([]); setNames(undefined); setAdding(false) }}><Settings size={17} aria-hidden="true" /></button>
      <button type="button" className={'ttech-org-add ttech-org-add-icon' + (adding ? ' ttech-org-add-open' : '')} aria-label="직급 추가" title="직급 추가" aria-expanded={adding}
        disabled={!!names} onClick={() => { setAdding(value => !value); setError(''); setFeedback('') }}>{adding ? <X size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}</button>
    </div>
    <div className={'ttech-org-scroll ttech-org-groups ttech-org-table ttech-team-groups' + (managing ? ' ttech-managing' : '')}>
      <div className="ttech-org-row ttech-title-row ttech-org-row-head" aria-hidden="true"><span /><span>이름</span><span>직원</span><span>규칙</span></div>
      <form id="org-titles-form" onSubmit={save} aria-label="직급 수정">
        <ul className="ttech-org-rows">{rows.map(row => {
          const on = picked.includes(row.code)
          return <li key={row.code} className={'ttech-org-row ttech-title-row' + (on ? ' ttech-org-row-picked' : '')}>
            <input type="checkbox" className="ttech-row-check" checked={on} disabled={pending || !!names} aria-label={row.name + ' 직급 고르기'}
              onChange={event => setPicked(current => event.target.checked ? [...current, row.code] : current.filter(code => code !== row.code))} />
            {names && on ? <span className="ttech-team-fields ttech-title-field"><input aria-label={row.name + ' 직급 이름'} required maxLength={10} value={names[row.code]}
              onChange={event => setNames({ ...names, [row.code]: event.target.value })} /></span> : <strong>{row.name}</strong>}
            <span>{row.usageCount}명</span>
            <span>{row.isSystem ? rules[row.code] : ''}</span>
          </li>
        })}</ul>
      </form>
      {adding && <form ref={addRow} className="ttech-grid-form ttech-grid-title" onSubmit={add} aria-label="직급 추가">
        <input name="name" aria-label="직급 이름" placeholder="직급 이름 (예: 과장)" required maxLength={10} autoComplete="off" autoFocus />
        <span className="ttech-grid-actions"><button type="submit" disabled={pending}>추가</button>
          <button type="button" className="ttech-secondary" onClick={() => setAdding(false)}>취소</button></span>
      </form>}
    </div>
    <p className="ttech-muted ttech-category-note">기본 직급(대표·본부장·팀장·프로)은 이름만 바꿀 수 있고, 직원이 쓰는 직급은 삭제할 수 없습니다. 직급에 따라 권한이 달라지지는 않습니다.</p>
  </>
}
