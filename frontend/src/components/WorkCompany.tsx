import { useState } from 'react'
import { ChevronDown, Phone } from 'lucide-react'
import { companyKey, telHref, useCompanies } from '../api/companies'
import CompanyCard from './CompanyCard'
import CompanyForm from './CompanyForm'

/** 업무 상세의 업체 줄(2026-12-29): 이름 아래 첫 담당자와 전화, 이름을 누르면 업체 정보 전체. 등록되지 않은 이름(개인 업무)은 글자만. */
export default function WorkCompany({ name, showName, renamed }: { name: string; /** 업체 이름이 이미 제목 자리에 있으면 false */ showName: boolean; renamed: () => void }) {
  const { list, reload } = useCompanies()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const info = list?.find(item => companyKey(item.name) === companyKey(name))
  if (!info) return showName ? <p className="sw-detail-company">{name}</p> : null
  const first = info.contacts.find(item => item.phone) ?? info.contacts[0]
  const phone = first?.phone ?? info.phone
  return <div className="sw-work-company">
    <button type="button" className="sw-detail-company" aria-expanded={open} onClick={() => setOpen(value => !value)}>{showName ? name : '업체 정보'}<ChevronDown size={15} aria-hidden="true" /></button>
    {!open && (first || phone) && <p>{first && <span>{first.name}{first.role && ' ' + first.role}</span>}{phone && <a href={telHref(phone)}><Phone size={14} aria-hidden="true" />{phone}</a>}</p>}
    {open && <div className="sw-firm-box"><CompanyCard info={info} pencil edit={() => setEditing(true)} /></div>}
    {editing && <CompanyForm info={info} canDelete={false} close={() => setEditing(false)} removed={() => setEditing(false)}
      saved={saved => { setEditing(false); void reload(); if (saved.name !== info.name) renamed() }} />}
  </div>
}
