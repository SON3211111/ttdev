// 회의 보고서 목록: 한 달 단위로 회의록을 최근 날짜부터 보여 주고, 줄을 누르면 그 회의록(작성·상세 화면)을 엽니다.
// 상태 칸(전체·초안·결재 대기·결재 완료)을 눌러 걸러 볼 수 있습니다. 서버: GET meetings/{daily|weekly}?month=YYYY-MM
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Clock3, FileText, Link2, ListChecks, Plus, UserRound } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import { koreanDay } from './report-dates'

type Status = 'DRAFT' | 'PENDING' | 'APPROVED'
type Item = { day: string; author: string; approvalStatus: Status; approvedBy: string | null; preview: string; workCount: number
  time?: string | null; place?: string; attendeeCount?: number; followupTotal?: number; followupDone?: number }
const statusText: Record<Status, string> = { DRAFT: '초안', PENDING: '결재 대기', APPROVED: '결재 완료' }
const stage: Record<Status, number> = { DRAFT: 1, PENDING: 2, APPROVED: 3 }
const weekdays = ['일', '월', '화', '수', '목', '금', '토']

function seoulToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
}

function monday(day: string) {
  const value = new Date(day + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7))
  return value.toISOString().slice(0, 10)
}

function shiftMonth(month: string, by: number) {
  const value = new Date(month + '-01T00:00:00Z')
  value.setUTCMonth(value.getUTCMonth() + by)
  return value.toISOString().slice(0, 7)
}

function rowDate(kind: 'daily' | 'weekly', day: string) {
  const value = new Date(day + 'T00:00:00Z')
  const label = `${value.getUTCMonth() + 1}/${value.getUTCDate()}`
  if (kind === 'daily') return <><b>{label}</b><small>{weekdays[value.getUTCDay()]}요일</small></>
  const end = new Date(value)
  end.setUTCDate(end.getUTCDate() + 6)
  return <><b>{label}</b><small>~ {end.getUTCMonth() + 1}/{end.getUTCDate()} 주</small></>
}

export default function MeetingList({ kind, teamId, readOnly, open }: {
  kind: 'daily' | 'weekly'; teamId?: number; readOnly: boolean; open: (day: string) => void
}) {
  const today = seoulToday()
  const current = kind === 'daily' ? today : monday(today)
  // 상세에 들어갔다 돌아와도 보던 달이 유지되도록 이 탭(브라우저 탭)에 기억합니다.
  const memory = `ttech-meeting-month-${kind}`
  const [month, setMonth] = useState(() => sessionStorage.getItem(memory) ?? today.slice(0, 7))
  const [result, setResult] = useState<{ key: string; items: Item[] }>()
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Status | 'ALL'>('ALL')
  const key = `${kind}/${month}/${teamId ?? ''}`
  const items = result?.key === key ? result.items : undefined

  useEffect(() => {
    sessionStorage.setItem(memory, month)
    const controller = new AbortController()
    teamGet<Item[]>(withTeam(`meetings/${kind}?month=${month}`, teamId), controller.signal)
      .then(list => setResult({ key: `${kind}/${month}/${teamId ?? ''}`, items: list }))
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '목록을 불러오지 못했습니다.') })
    return () => controller.abort()
  }, [kind, month, teamId, memory])

  const counts = { ALL: items?.length ?? 0, DRAFT: 0, PENDING: 0, APPROVED: 0 }
  items?.forEach(item => { counts[item.approvalStatus]++ })
  const shown = items?.filter(item => filter === 'ALL' || item.approvalStatus === filter) ?? []
  // 오늘(이번 주) 회의록이 이 목록에 보이면 ‘열기’, 이번 달 목록인데 없으면 ‘작성’, 다른 달을 보는 중이면 알 수 없으므로 그냥 ‘회의록’.
  const showsCurrent = month === current.slice(0, 7) && !!items
  const hasCurrent = items?.some(item => item.day === current)
  const unit = kind === 'daily' ? '오늘' : '이번 주'
  const [year, monthNumber] = month.split('-').map(Number)

  return <section className="sw-rp" aria-labelledby="meeting-list-title">
    <header className="sw-rp-head">
      <div>
        <h2 id="meeting-list-title">{kind === 'daily' ? '일일회의 보고서' : '주간회의 보고서'}</h2>
        <p className="sw-rp-intro">{kind === 'daily' ? '그날' : '그 주'} 팀 회의 내용을 기록하고 팀장에게 결재를 올립니다. 팀에 한 장씩 씁니다.</p>
        <div className="sw-rp-stepper">
          <button type="button" className="sw-icon-button" aria-label="이전 달" onClick={() => { setMonth(shiftMonth(month, -1)); setFilter('ALL') }}><ChevronLeft size={18} /></button>
          <span className="sw-rp-date"><strong>{year}년 {monthNumber}월</strong></span>
          <button type="button" className="sw-icon-button" aria-label="다음 달" onClick={() => { setMonth(shiftMonth(month, 1)); setFilter('ALL') }}><ChevronRight size={18} /></button>
          {month !== today.slice(0, 7) && <button type="button" className="sw-secondary sw-rp-today" onClick={() => { setMonth(today.slice(0, 7)); setFilter('ALL') }}>이번 달</button>}
        </div>
      </div>
      {!readOnly && <button type="button" className="sw-primary sw-rp-new" onClick={() => open(current)}>
        <Plus size={16} />{hasCurrent ? `${unit} 회의록 열기` : showsCurrent ? `${unit} 회의록 작성` : `${unit} 회의록`}
      </button>}
    </header>

    {error && <p role="alert" className="ttech-error">{error}</p>}
    {!items && !error && <div className="sw-page-loading" role="status" aria-label="회의록 목록을 불러오는 중입니다."><i /><i /><i /></div>}
    {items && <>
      <div className="sw-rp-filter" role="group" aria-label="결재 상태로 거르기">
        {(['ALL', 'DRAFT', 'PENDING', 'APPROVED'] as const).map(value => <button key={value} type="button" aria-pressed={filter === value}
          className={value === 'ALL' ? '' : `is-stage-${stage[value]}`} onClick={() => setFilter(value)}>
          {value === 'ALL' ? '전체' : statusText[value]}<b>{counts[value]}</b>
        </button>)}
      </div>
      {shown.length ? <ul className="sw-rp-list">
        {shown.map(item => <li key={item.day}>
          <button type="button" onClick={() => open(item.day)} aria-label={`${koreanDay(item.day)} ${kind === 'daily' ? '일일회의' : '주간회의'} 보고서 열기, ${statusText[item.approvalStatus]}`}>
            <span className="sw-rp-list-date">{rowDate(kind, item.day)}</span>
            <span className="sw-rp-list-body">
              <b>{item.preview.split('\n')[0] || '안건 없이 저장된 회의록'}</b>
              <small><UserRound size={13} />{item.author}{item.approvedBy && <> · 결재 {item.approvedBy}</>}{!!item.workCount && <><Link2 size={13} />업무 {item.workCount}건</>}
                {(item.time || item.place) && <><Clock3 size={13} />{[item.time, item.place].filter(Boolean).join(' · ')}</>}
                {!!item.followupTotal && <><ListChecks size={13} />후속 {item.followupDone}/{item.followupTotal} 완료</>}</small>
            </span>
            <span className={`sw-rp-badge is-stage-${stage[item.approvalStatus]}`}>{statusText[item.approvalStatus]}</span>
          </button>
        </li>)}
      </ul> : <div className="sw-page-empty">
        <span><FileText size={28} /></span>
        <strong>{filter === 'ALL' ? `${monthNumber}월 회의록이 없어요` : `${statusText[filter]}인 회의록이 없어요`}</strong>
        <p>{filter === 'ALL' ? (readOnly ? '이 팀이 이 달에 쓴 회의록이 없습니다.' : `${unit} 회의 내용을 기록해 보세요.`) : '다른 상태를 눌러 보세요.'}</p>
        {filter === 'ALL' && !readOnly && month === today.slice(0, 7) && <div className="sw-buttons">
          <button type="button" className="sw-primary" onClick={() => open(current)}><Plus size={16} />{unit} 회의록 작성</button>
        </div>}
      </div>}
    </>}
  </section>
}
