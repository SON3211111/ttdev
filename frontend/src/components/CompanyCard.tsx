import { Pencil, Plus } from 'lucide-react'
import { telHref, type CompanyInfo } from '../api/companies'
import { MemoText } from './MemoText'

/** 업체 기본 정보와 업체 담당자. 업체 상세와 업무 상세가 함께 쓴다. pencil: 제목 옆에 수정 단추를 둘지(업체 상세는 창 머리에 있음). owner: 우리 쪽 담당 직원. */
export default function CompanyCard({ info, edit, pencil = false, owner }: { info?: CompanyInfo; edit: () => void; pencil?: boolean; owner?: string }) {
  const none = <span className="sw-firm-none">없음</span>
  return <>
    <section className="sw-firm-section" aria-label="기본 정보">
      <h3>기본 정보{pencil && <button type="button" className="sw-icon-button" aria-label="업체 정보 수정" title="업체 정보 수정" onClick={edit}><Pencil size={15} /></button>}</h3>
      <dl className="sw-firm-facts">
        <div><dt>전화번호</dt><dd>{info?.phone ? <a href={telHref(info.phone)}>{info.phone}</a> : none}</dd></div>
        <div><dt>주소</dt><dd>{info?.address ?? none}</dd></div>
        {owner && <div><dt>담당 직원</dt><dd>{owner}</dd></div>}
        {info?.notes && <div><dt>메모</dt><dd><MemoText text={info.notes} empty="" /></dd></div>}
      </dl>
    </section>
    <section className="sw-firm-section" aria-label="업체 담당자">
      <h3>업체 담당자{!!info?.contacts.length && <small>{info.contacts.length}명</small>}</h3>
      {info?.contacts.length ? <ul className="sw-firm-people">{info.contacts.map((item, index) => <li key={index}>
        <p title={[item.name, item.role].filter(Boolean).join(' ')}><strong>{item.name}</strong>{item.role && <small>{item.role}</small>}</p>
        {item.phone && <a href={telHref(item.phone)}>{item.phone}</a>}
        {item.email && <a href={'mailto:' + item.email} className="sw-firm-mail">{item.email}</a>}
      </li>)}</ul> : <button type="button" className="sw-company-empty" onClick={edit}><Plus size={16} aria-hidden="true" />담당자 연락처 넣기</button>}
    </section>
  </>
}
