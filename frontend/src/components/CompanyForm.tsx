import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Plus, X } from 'lucide-react'
import { teamWrite } from '../api/team'
import type { CompanyInfo } from '../api/companies'
import { askConfirm, askDiscard } from './ask-confirm'

type Draft = { name: string; role: string; phone: string; email: string; key: number }
const blank = (key: number): Draft => ({ name: '', role: '', phone: '', email: '', key })

/** 업체 등록·수정 창(2026-12-29). info가 없으면 새 업체(name은 업무에만 적혀 있던 이름을 미리 채울 때). */
export default function CompanyForm({ info, name = '', canDelete, close, saved, removed }: {
  info?: CompanyInfo; name?: string; canDelete: boolean; close: () => void; saved: (info: CompanyInfo) => void; removed: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const nextKey = useRef(info?.contacts.length || 1)
  const [contacts, setContacts] = useState<Draft[]>(() => info?.contacts.length
    ? info.contacts.map((item, key) => ({ name: item.name, role: item.role ?? '', phone: item.phone ?? '', email: item.email ?? '', key })) : [blank(0)])
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { ref.current?.showModal() }, [])

  const leave = async () => { if (!pending && (!dirty || await askDiscard())) close() }
  const change = (key: number, patch: Partial<Draft>) => setContacts(list => list.map(item => item.key === key ? { ...item, ...patch } : item))
  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : '저장하지 못했습니다.')
      setPending(false)
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    const data = new FormData(event.currentTarget)
    const filled = contacts.map(({ name, role, phone, email }) => ({ name: name.trim(), role: role.trim(), phone: phone.trim(), email: email.trim() }))
      .filter(item => item.name || item.role || item.phone || item.email)
    if (filled.some(item => !item.name)) {
      setError('담당자 이름을 적어 주세요.')
      return
    }
    const value = { name: data.get('name'), phone: data.get('phone'), address: data.get('address'), notes: data.get('notes'), contacts: filled }
    void run(async () => saved(await teamWrite<CompanyInfo>(info ? 'companies/' + info.id : 'companies', info ? 'PUT' : 'POST', info ? { ...value, version: info.version } : value)))
  }
  async function remove() {
    if (!info || !await askConfirm({ title: '업체를 삭제할까요?', name: info.name, text: '주소와 담당자 연락처도 함께 사라지고 되돌릴 수 없어요.', action: '삭제', tone: 'danger' })) return
    void run(async () => { await teamWrite('companies/' + info.id, 'DELETE'); removed() })
  }

  // 업무 창 위에 열릴 때 누르기·키·입력이 React 트리를 따라 업무 창으로 올라가지 않게 막는다.
  return createPortal(<dialog ref={ref} className="sw-company-form" aria-labelledby="sw-company-form-title" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); void leave() }}>
    <form onSubmit={submit} onChange={event => { event.stopPropagation(); setDirty(true) }}>
      <header><h2 id="sw-company-form-title">{info ? '업체 수정' : '업체 등록'}</h2><button type="button" className="sw-icon-button" aria-label="닫기" onClick={() => void leave()}><X size={20} /></button></header>
      <div className="sw-company-form-body">
        {error && <p className="sw-error" role="alert">{error}</p>}
        <label>업체 이름<input name="name" defaultValue={info?.name ?? name} required maxLength={160} autoComplete="off" autoFocus={!info} /></label>
        <label>업체 전화번호<input name="phone" type="tel" defaultValue={info?.phone ?? ''} maxLength={40} autoComplete="off" placeholder="02-0000-0000" /></label>
        <label>주소<input name="address" defaultValue={info?.address ?? ''} maxLength={300} autoComplete="off" /></label>
        <fieldset><legend>업체 담당자</legend>
          {contacts.map((item, index) => <div className="sw-company-contact-row" key={item.key} role="group" aria-label={`담당자 ${index + 1}`}>
            <input aria-label="담당자 이름" placeholder="이름" value={item.name} maxLength={50} autoComplete="off" onChange={event => change(item.key, { name: event.target.value })} />
            <input aria-label="직급·부서" placeholder="직급·부서" value={item.role} maxLength={50} autoComplete="off" onChange={event => change(item.key, { role: event.target.value })} />
            <input aria-label="연락처" type="tel" placeholder="연락처" value={item.phone} maxLength={40} autoComplete="off" onChange={event => change(item.key, { phone: event.target.value })} />
            <input aria-label="이메일" type="email" placeholder="이메일" value={item.email} maxLength={254} autoComplete="off" onChange={event => change(item.key, { email: event.target.value })} />
            <button type="button" className="sw-icon-button" aria-label={`${item.name || '담당자 ' + (index + 1)} 빼기`} title="빼기" onClick={() => { setDirty(true); setContacts(list => list.filter(other => other.key !== item.key)) }}><X size={17} /></button>
          </div>)}
          {contacts.length < 20 && <button type="button" className="sw-company-contact-add" onClick={() => setContacts(list => [...list, blank(++nextKey.current)])}><Plus size={16} aria-hidden="true" />담당자 추가</button>}
        </fieldset>
        <label>메모<textarea name="notes" rows={3} defaultValue={info?.notes ?? ''} maxLength={1000} /></label>
      </div>
      <footer>{info && canDelete && <button type="button" className="sw-company-delete" disabled={pending} onClick={() => void remove()}>삭제</button>}
        <button type="submit" className="sw-primary" disabled={pending}>{pending ? '저장 중…' : info ? '저장' : '등록'}</button></footer>
    </form>
  </dialog>, document.querySelector('.sw-system') ?? document.body)
}
