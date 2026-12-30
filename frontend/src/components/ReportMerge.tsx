import { useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { addSource, hasSource, mergeFields, removeSource, type MergeSource } from './report-merge'

// 합친 이름 버튼(2026-12-30): 누르면 빠지거나 다시 들어간다.
export default function ReportMerge({ formId, sources, initial, empty, missing = [], onEdit }: {
  formId: string; sources: MergeSource[]; initial: string; empty: string; /** 아직 내지 않은 사람·팀 */ missing?: string[]; onEdit: () => void
}) {
  const [picked, setPicked] = useState(() => sources.filter(source => hasSource(initial, source)).map(source => source.id))
  const [note, setNote] = useState('')
  function change(list: MergeSource[], add: boolean) {
    const controls = (document.getElementById(formId) as HTMLFormElement | null)?.elements
    const areas = mergeFields.map(name => controls?.namedItem(name))
    if (!areas.every(area => area instanceof HTMLTextAreaElement)) return
    const texts = areas.map(area => area.value)
    for (const source of list) mergeFields.forEach((field, index) => { texts[index] = (add ? addSource : removeSource)(texts[index], source, field) })
    // 자바스크립트로 넣은 글에는 글자 수 제한이 걸리지 않으므로 여기서 막는다.
    const over = areas.find((area, index) => texts[index].length > area.maxLength)
    if (over) return setNote(`${over.maxLength.toLocaleString()}자를 넘어서 넣지 못했어요. 글을 줄인 뒤 다시 눌러 주세요.`)
    areas.forEach((area, index) => { area.value = texts[index] })
    const ids = list.map(source => source.id)
    setPicked(current => add ? [...new Set([...current, ...ids])] : current.filter(id => !ids.includes(id)))
    setNote('')
    onEdit()
  }
  const missingText = !!missing.length && <small>미제출 {missing.join(', ')}</small>
  if (!sources.length) return <div className="sw-rp-merge"><span className="sw-rp-merge-empty">{empty}</span>{missingText}</div>
  const rest = sources.filter(source => !picked.includes(source.id))
  return <div className="sw-rp-merge">
    {sources.map(source => {
      const on = picked.includes(source.id)
      return <button key={source.id} type="button" aria-pressed={on} title={on ? '빼기' : '글에 넣기'} onClick={() => change([source], !on)}>
        {on ? <Check size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}{source.name}</button>
    })}
    {rest.length > 1 && <button type="button" className="is-all" onClick={() => change(rest, true)}>모두 넣기</button>}
    {missingText}
    {note && <p role="status">{note}</p>}
  </div>
}
