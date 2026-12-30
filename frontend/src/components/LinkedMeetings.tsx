import { useEffect, useState } from 'react'
import { CalendarDays, ChevronRight, Users } from 'lucide-react'
import { teamGet, withTeam } from '../api/team'
import { watchTeamChanges } from '../api/team-changes'

type MeetingLink = { kind: 'daily' | 'weekly'; day: string; title?: string }

export default function LinkedMeetings({ workId, teamId, onCount }: { workId: string; teamId?: number; onCount?: (count: number) => void }) {
  const [meetings, setMeetings] = useState<MeetingLink[]>()
  const [error, setError] = useState('')
  useEffect(() => { if (meetings) onCount?.(meetings.length) }, [meetings, onCount])
  useEffect(() => {
    return watchTeamChanges(withTeam('events?view=links', teamId), signal => {
      teamGet<MeetingLink[]>(withTeam('work/' + workId + '/meetings', teamId), signal)
        .then(value => { if (!signal.aborted) { setMeetings(value); setError('') } }).catch(error => {
          if (!signal.aborted) setError(error instanceof Error ? error.message : '연결된 회의를 읽지 못했습니다.')
        })
    })
  }, [workId, teamId])

  // 첨부 카드와 같은 모양(2026-12-17): 제목+개수, 회의마다 한 줄(아이콘·날짜·종류·화살표).
  const niceDay = (value: string) => { const day = new Date(value + 'T00:00:00'); return `${day.getMonth() + 1}월 ${day.getDate()}일(${'일월화수목금토'[day.getDay()]})` }
  return <section className="sw-work-files sw-files" aria-labelledby="sw-meetings-title">
    <h3 id="sw-meetings-title"><Users size={16} aria-hidden="true" />연계 회의{!!meetings?.length && <span className="sw-files-count">{meetings.length}</span>}</h3>
    {error && <p role="alert" className="sw-error">{error}</p>}
    {meetings?.length === 0 && <p className="sw-files-empty">이 업무를 다룬 회의가 아직 없습니다. 회의록에서 업무를 체크하면 여기에 나옵니다.</p>}
    {!!meetings?.length && <ul className="sw-files-list">{meetings.map(({ kind, day, title }) => <li key={kind + day}>
      <a className="sw-files-row" href={`#team-reports?kind=${kind}&date=${day}${teamId ? '&team=' + teamId : ''}`}>
        <span className={'sw-files-icon ' + (kind === 'daily' ? 'is-daily' : 'is-weekly')} aria-hidden="true"><CalendarDays size={17} /></span>
        <span className="sw-files-meta"><b>{niceDay(day)}</b><small>{title || '회의록'}</small></span>
        <ChevronRight size={16} aria-hidden="true" className="sw-files-go" />
      </a>
    </li>)}</ul>}
  </section>
}
