import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Columns3, Download, RotateCcw, Search } from 'lucide-react'
import { DateButton } from './DateField'
import PickMenu, { PickSheet } from './PickMenu'
import { categoryStyle, useWorkCategories } from './work-categories'
import { overdueDays, overlaps, type Task } from './smartwork-data'
import { listColumns, monthPeriod, movePeriod, newListQuery, type ListQuery } from './work-list'
import { xlsxFile } from './xlsx'

const firstRows = 300

/** 업무 목록(2026-12-29 사용자 요청): 조건으로 찾은 업무를 표로 보고, 체크한 줄(없으면 전부)을 인쇄하기 좋은 엑셀로 받는다. */
export default function WorkList({ tasks, today, query, setQuery, search, setSearch, showAssignee, spaceLabel, open }: {
  tasks?: Task[]; today: string; query: ListQuery; setQuery: (query: ListQuery) => void
  search: string; setSearch: (value: string) => void; showAssignee: boolean; spaceLabel: string; open: (task: Task) => void
}) {
  const categories = useWorkCategories()
  const [sort, setSort] = useState({ key: 'start', down: false })
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [all, setAll] = useState(false)
  const [columnAnchor, setColumnAnchor] = useState<HTMLElement | null>(null)
  const columns = listColumns.filter(({ key }) => query.columns.includes(key))
  const sorter = listColumns.find(({ key }) => key === sort.key)!
  const term = search.trim().toLowerCase()
  const inPeriod = (tasks ?? []).filter(task => overlaps(task, query.from, query.to))
  const rows = inPeriod.filter(task => (!term || [task.title ?? '', task.company, task.notes].some(value => value.toLowerCase().includes(term)))
    && (!query.category || task.categories.includes(query.category)) && (!query.status || task.status === query.status)
    && (!showAssignee || !query.assignee || String(task.assigneeId) === query.assignee))
    // 빈 값은 늘 맨 아래에 둔다.
    .sort((a, b) => {
      const [left, right] = [sorter.value(a), sorter.value(b)]
      if (!left || !right) return Number(!left) - Number(!right)
      return left.localeCompare(right, 'ko', { numeric: true }) * (sort.down ? -1 : 1)
    })
  const chosen = rows.filter(({ id }) => picked.has(id))
  const output = chosen.length ? chosen : rows
  const people = [...new Map(inPeriod.map(task => [String(task.assigneeId), task.assigneeName?.replace(/\s*\(.*\)$/, '') ?? ''])).entries()]
    .sort(([, a], [, b]) => a.localeCompare(b, 'ko'))
  // 고른 담당자가 바뀐 기간에 없어도 이름 칸이 비지 않게 한다.
  if (query.assignee && !people.some(([id]) => id === query.assignee)) people.push([query.assignee, '이 기간에 없는 담당자'])
  const fresh = newListQuery(today)
  const changed = !!search || (['from', 'to', 'category', 'status', 'assignee'] as const).some(key => query[key] !== fresh[key])
  const lastMonth = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 7)
  const year = today.slice(0, 4)
  const periods = [{ name: '이번 달', ...monthPeriod(today.slice(0, 7)) }, { name: '지난달', ...monthPeriod(lastMonth) }, { name: '올해', from: year + '-01-01', to: year + '-12-31' }]
  const toggle = (id: string) => setPicked(current => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const toggleColumn = (key: string) => {
    const next = query.columns.includes(key) ? query.columns.filter(item => item !== key) : [...query.columns, key]
    if (next.length) setQuery({ ...query, columns: next })
  }
  const download = () => {
    const file = xlsxFile('업무 목록', `${spaceLabel} · ${query.from} ~ ${query.to} · ${output.length}건`, columns, output.map(task => columns.map(column => column.value(task))))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = `업무목록_${query.from}_${query.to}.xlsx`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }
  return <div className="sw-list">
    <form className="sw-list-filters" aria-label="업무 찾기" onSubmit={event => event.preventDefault()}>
      <div className="sw-list-period" role="group" aria-label="기간">
        <DateButton label="기간 시작" value={query.from} from={query.from} to={query.to} onPick={date => setQuery(movePeriod(query, 'from', date))} />
        <i aria-hidden="true">~</i>
        <DateButton label="기간 끝" value={query.to} from={query.from} to={query.to} onPick={date => setQuery(movePeriod(query, 'to', date))} />
      </div>
      <label className="sw-list-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="업무 검색" placeholder="업무명, 업체, 메모 검색" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <PickMenu plain name="업무구분" className="sw-field-pick" current={query.category} onPick={category => setQuery({ ...query, category })}
        items={[{ value: '', name: '구분 전체' }, ...categories.map(({ code, name }) => ({ value: code, name }))]} />
      <PickMenu plain name="상태" className="sw-field-pick" current={query.status} onPick={status => setQuery({ ...query, status })}
        items={[{ value: '', name: '상태 전체' }, ...['대기', '진행 중', '완료'].map(value => ({ value, name: value }))]} />
      {showAssignee && <PickMenu name="담당자" className="sw-field-pick" current={query.assignee} onPick={assignee => setQuery({ ...query, assignee })}
        items={[{ value: '', name: '담당자 전체' }, ...people.map(([value, name]) => ({ value, name }))]} />}
    </form>
    <div className="sw-list-tools">
      <div className="sw-list-periods">{periods.map(({ name, from, to }) =>
        <button key={name} type="button" aria-pressed={query.from === from && query.to === to} onClick={() => setQuery({ ...query, from, to })}>{name}</button>)}
        {changed && <button type="button" onClick={() => { setSearch(''); setQuery({ ...fresh, columns: query.columns }) }}><RotateCcw size={14} aria-hidden="true" />초기화</button>}</div>
      <p role="status">{!tasks ? '불러오는 중…' : <><b>{rows.length}건</b>{chosen.length > 0 && ` 중 ${chosen.length}건 선택`}</>}</p>
      <button type="button" className="sw-list-icon" aria-label="항목" title="보여줄 항목 고르기" aria-haspopup="dialog" aria-expanded={!!columnAnchor} onClick={event => setColumnAnchor(event.currentTarget)}><Columns3 size={19} aria-hidden="true" /></button>
      <button type="button" className="sw-list-icon" aria-label="엑셀 받기" disabled={!tasks || !output.length} onClick={download}
        title={chosen.length ? `엑셀 받기 (체크한 ${chosen.length}건)` : `엑셀 받기 (찾은 ${rows.length}건 모두)`}><Download size={19} aria-hidden="true" /></button>
    </div>
    {columnAnchor && <PickSheet name="보여줄 항목" anchor={columnAnchor} close={() => setColumnAnchor(null)}>
      <div className="sw-pick-list" role="group" aria-label="보여줄 항목">{listColumns.map(({ key, name }) => {
        const on = query.columns.includes(key)
        return <button key={key} type="button" role="checkbox" aria-checked={on} disabled={on && query.columns.length === 1} onClick={() => toggleColumn(key)}><span>{name}</span>{on && <Check size={18} aria-hidden="true" />}</button>
      })}</div>
    </PickSheet>}
    <div className="sw-list-table" role="region" aria-label="업무 목록 표" tabIndex={0}>
      <table>
        <thead><tr>
          <th className="sw-list-check"><input type="checkbox" aria-label="모두 고르기" disabled={!rows.length} checked={rows.length > 0 && chosen.length === rows.length}
            ref={box => { if (box) box.indeterminate = chosen.length > 0 && chosen.length < rows.length }}
            onChange={() => setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map(({ id }) => id)))} /></th>
          {columns.map(({ key, name }) => <th key={key} aria-sort={sort.key === key ? sort.down ? 'descending' : 'ascending' : undefined}>
            <button type="button" onClick={() => setSort({ key, down: sort.key === key && !sort.down })}>{name}{sort.key === key && (sort.down ? <ArrowDown size={13} aria-hidden="true" /> : <ArrowUp size={13} aria-hidden="true" />)}</button></th>)}
        </tr></thead>
        <tbody>{(all ? rows : rows.slice(0, firstRows)).map(task => {
          const name = task.title || task.company
          return <tr key={task.id} className={picked.has(task.id) ? 'is-picked' : undefined} onClick={event => { if (!(event.target as HTMLElement).closest('input, button, .sw-list-check')) open(task) }}>
            <td className="sw-list-check"><input type="checkbox" aria-label={name + ' 고르기'} checked={picked.has(task.id)} onChange={() => toggle(task.id)} /></td>
            {columns.map(({ key, value }, index) => {
              const text = value(task)
              const late = key === 'end' && overdueDays(task, today) > 0
              return <td key={key} className={`is-${key}${late ? ' is-late' : ''}`} title={late ? '마감이 지났습니다' : key === 'notes' || key === 'title' ? text : undefined}>
                {index === 0 ? <button type="button" className="sw-list-open" onClick={() => open(task)}>{text || '열기'}</button>
                  : key === 'category' ? task.categories.map((code, at) => <span key={code} style={categoryStyle(code)}>{text.split(', ')[at]}</span>)
                    : key === 'status' ? <span data-status={text}>{text}</span> : text}</td>
            })}
          </tr>
        })}</tbody>
      </table>
      {tasks && !rows.length && <p className="sw-list-empty">조건에 맞는 업무가 없습니다.</p>}
      {!all && rows.length > firstRows && <button type="button" className="sw-secondary sw-list-more" onClick={() => setAll(true)}>나머지 {rows.length - firstRows}건 더 보기</button>}
    </div>
  </div>
}
