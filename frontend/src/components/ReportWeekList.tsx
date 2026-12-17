// 주간 업무보고 주차 목록(2026-12-11): 한 달의 주를 최근 주부터 보여 주고, 줄을 누르면 그 주의 보고 화면을 엽니다.
// 팀원 누구나 제출 인원과 미제출자를 보고, 팀원은 내 보고 상태도 봅니다. 서버: GET reports?month=YYYY-MM
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText, Megaphone, PenLine, UserRoundX } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'

type Week = { week: string; current: boolean; mine?: { submittedAt: string | null } | null; team: 'PUBLISHED' | 'DRAFT' | null
  submitted?: number; total?: number; missing?: string[] }

const seoulToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
const shortName = (name: string) => name.replace(/\s*\(.*\)$/u, '')
const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`

function shiftMonth(month: string, by: number) {
  const value = new Date(month + '-01T00:00:00Z')
  value.setUTCMonth(value.getUTCMonth() + by)
  return value.toISOString().slice(0, 7)
}

function monday(day: string) {
  const value = new Date(day + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7))
  return value.toISOString().slice(0, 10)
}

function sunday(week: string) {
  const value = new Date(week + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + 6)
  return value.toISOString().slice(0, 10)
}

export default function ReportWeekList({ teamId, readOnly, manager, open }: {
  teamId?: number; readOnly: boolean; manager: boolean; open: (week: string) => void
}) {
  const today = seoulToday()
  const memory = 'ttech-report-month'
  const [month, setMonth] = useState(() => sessionStorage.getItem(memory) ?? today.slice(0, 7))
  const [result, setResult] = useState<{ key: string; items: Week[] }>()
  const [failure, setError] = useState<{ key: string; message: string }>()
  const key = `${month}/${teamId ?? ''}`
  const items = result?.key === key ? result.items : undefined
  // 오류는 그 달·팀 목록에만 보입니다(다른 달로 넘기면 사라지고 다시 불러옵니다).
  const error = failure?.key === key ? failure.message : ''

  useEffect(() => {
    sessionStorage.setItem(memory, month)
    return watchTeamChanges(withTeam(`events?view=report&month=${month}`, teamId), signal => {
      teamGet<Week[]>(withTeam(`reports?month=${month}`, teamId), signal)
        .then(list => { if (!signal.aborted) { setResult({ key, items: list }); setError(undefined) } })
        .catch(reason => { if (!signal.aborted) setError({ key, message: reason instanceof Error ? reason.message : '목록을 불러오지 못했습니다.' }) })
    })
  }, [month, teamId, key])

  const [year, monthNumber] = month.split('-').map(Number)
  const currentWeek = monday(today)
  const thisWeek = items?.find(item => item.current)

  // 팀원은 내 보고, 팀 밖 관리자는 팀 보고가 줄의 상태입니다. 제출 인원·미제출자는 누구나 봅니다.
  function badge(item: Week): [string, number] {
    if (!manager && item.mine !== undefined) return item.mine?.submittedAt ? ['제출됨', 3] : item.mine ? ['작성 중', 1] : ['미작성', 0]
    return item.team === 'PUBLISHED' ? ['팀 보고 게시', 3] : item.team === 'DRAFT' ? ['팀 보고 초안', 1] : [readOnly ? '팀 보고 없음' : '팀 보고 미작성', 0]
  }

  return <section className="sw-rp" aria-labelledby="report-list-title">
    <header className="sw-rp-head">
      <div>
        <h2 id="report-list-title">주간 업무보고</h2>
        <p className="sw-rp-intro">{manager ? '주마다 누가 보고를 냈는지 보고, 줄을 눌러 내용과 팀 보고를 확인합니다.' : '주마다 내가 한 일을 보고하고, 누가 냈는지 함께 봅니다. 줄을 누르면 그 주 보고를 열어요.'}</p>
        <div className="sw-rp-stepper">
          <button type="button" className="sw-icon-button" aria-label="이전 달" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18} /></button>
          <span className="sw-rp-date"><strong>{year}년 {monthNumber}월</strong></span>
          <button type="button" className="sw-icon-button" aria-label="다음 달" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18} /></button>
          {month !== today.slice(0, 7) && <button type="button" className="sw-secondary sw-rp-today" onClick={() => setMonth(today.slice(0, 7))}>이번 달</button>}
        </div>
      </div>
      {!readOnly && <button type="button" className="sw-primary sw-rp-new" onClick={() => open(currentWeek)}>
        <PenLine size={16} />이번 주 보고 {thisWeek?.mine?.submittedAt ? '보기' : '쓰기'}
      </button>}
    </header>

    {error && <p role="alert" className="ttech-error">{error}</p>}
    {!items && !error && <div className="sw-page-loading" role="status" aria-label="주간보고 목록을 불러오는 중입니다."><i /><i /><i /></div>}
    {items && (items.length ? <ul className="sw-rp-list">
      {items.map(item => {
        const [label, stage] = badge(item)
        const missing = item.missing ?? []
        return <li key={item.week} className={item.current ? 'is-current' : undefined}>
          <button type="button" onClick={() => open(item.week)} aria-label={`${md(item.week)}부터 ${md(sunday(item.week))}까지 주간보고 열기, ${label}`}>
            <span className="sw-rp-list-date"><b>{md(item.week)}</b><small>~ {md(sunday(item.week))} 주</small></span>
            <span className="sw-rp-list-body">
              <b>{item.total !== undefined ? `제출 ${item.submitted}/${item.total}명` : item.mine?.submittedAt ? `내 보고 제출 (${md(item.mine.submittedAt.slice(0, 10))})` : item.mine ? '내 보고 작성 중' : '내 보고 아직 안 씀'}
                {item.current && <em className="sw-rp-now">이번 주</em>}</b>
              <small>
                {!!missing.length && <span className="sw-rp-missing"><UserRoundX size={13} />미제출 {missing.slice(0, 4).map(shortName).join(', ')}{missing.length > 4 && ` 외 ${missing.length - 4}명`}</span>}
                {item.total !== undefined && !missing.length && !!item.total && <span>모두 제출</span>}
                {manager && item.mine !== undefined && <span>내 보고 {item.mine?.submittedAt ? '제출' : item.mine ? '작성 중' : '미작성'}</span>}
                {(!manager || readOnly) && item.total === undefined && <span><Megaphone size={13} />팀 보고 {item.team === 'PUBLISHED' ? '게시됨' : '아직 없음'}</span>}
              </small>
            </span>
            <span className={`sw-rp-badge is-stage-${stage}`}>{label}</span>
          </button>
        </li>
      })}
    </ul> : <div className="sw-page-empty">
      <span><FileText size={28} /></span>
      <strong>{monthNumber}월에는 볼 주가 없어요</strong>
      <p>아직 오지 않은 달입니다. 이전 달을 눌러 보세요.</p>
    </div>)}
  </section>
}
