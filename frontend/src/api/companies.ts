import { useCallback, useEffect, useState } from 'react'
import { teamGet } from './team'

export type CompanyContact = { name: string; role: string | null; phone: string | null; email: string | null }
/** 업체(2026-12-29): 회사 전체가 함께 쓰는 정보. 등록·수정은 모든 직원, 삭제는 관리자만. */
export type CompanyInfo = { id: number; name: string; phone: string | null; address: string | null; notes: string | null; contacts: CompanyContact[]
  version: number; updatedAt: string; updatedByName: string | null
  /** 처음 등록한 직원. 기존 업무에서 자동으로 옮긴 업체는 null. */
  createdAt: string; createdByName: string | null }

/** 띄어쓰기·대소문자를 무시한 이름(서버의 같은 업체 판단과 같음). */
export const companyKey = (name: string) => name.replace(/\s+/g, '').toLowerCase()

export const telHref = (phone: string) => 'tel:' + phone.replace(/[^\d+]/g, '')
export const koreanDay = (value: string) => new Date(value).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' })

// 화면을 다시 열 때 먼저 보여 줄 마지막 목록. 열 때마다 새로 읽는다.
let last: CompanyInfo[] | undefined
export function useCompanies(on = true) {
  const [list, setList] = useState(last)
  const [error, setError] = useState(false)
  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      last = await teamGet<CompanyInfo[]>('companies', signal)
      setList(last)
      setError(false)
    } catch {
      if (!signal?.aborted) setError(true)
    }
  }, [])
  useEffect(() => {
    if (!on) return
    const controller = new AbortController()
    teamGet<CompanyInfo[]>('companies', controller.signal).then(rows => { last = rows; setList(rows); setError(false) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [on])
  return { list, error, reload }
}
