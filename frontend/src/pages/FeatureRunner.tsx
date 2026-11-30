import { useState, type FormEvent } from 'react'
import { Play } from 'lucide-react'

// AI 기능 직접 실행: 자연어 해석 없이 기능과 조건을 골라 서버 실행기(/api/team/assistant/run)를 호출한다.
// 서버가 모든 값을 다시 검증하고 권한을 판단한다. 화면은 선택지만 제공한다.
export type RunParams = Record<string, string>
export type FeatureId = 'stats' | 'compare' | 'report' | 'briefing' | 'priority' | 'workload' | 'risk' | 'schedule' | 'meetings' | 'assign'
type Field = 'scope' | 'team' | 'period' | 'periodB' | 'status' | 'groupBy' | 'metric' | 'unit' | 'kind' | 'horizon' | 'week' | 'company'

const periods: [string, string][] = [['', '기간 제한 없음'], ['today', '오늘'], ['yesterday', '어제'], ['tomorrow', '내일'], ['thisWeek', '이번 주'], ['lastWeek', '지난주'], ['nextWeek', '다음 주'], ['thisMonth', '이번 달'], ['lastMonth', '지난달'], ['nextMonth', '다음 달']]
const options: Partial<Record<Field, [string, string][]>> = {
  scope: [['self', '내 업무'], ['my_team', '우리 팀'], ['team', '다른 팀(이름 입력)'], ['company', '회사 전체']],
  period: periods, periodB: periods.slice(1),
  status: [['all', '전체 상태'], ['open', '미완료'], ['progress', '진행 중'], ['waiting', '대기'], ['done', '완료']],
  groupBy: [['none', '나누지 않음'], ['team', '팀별'], ['person', '담당자별'], ['status', '상태별']],
  metric: [['count', '건수'], ['completionRate', '완료율']],
  unit: [['week', '주간'], ['day', '일간'], ['month', '월간']],
  kind: [['morning', '출근 브리핑'], ['evening', '퇴근 브리핑']],
  horizon: [['today', '오늘'], ['week', '이번 주']],
  week: [['this', '이번 주'], ['next', '다음 주']],
}
const labels: Record<Field, string> = { scope: '범위', team: '팀 이름', period: '기간', periodB: '비교 기간', status: '상태', groupBy: '나누기', metric: '지표', unit: '보고 단위', kind: '종류', horizon: '기간', week: '주', company: '업체(선택)' }
const features: { id: FeatureId; title: string; fields: Field[]; defaults: RunParams; note?: string }[] = [
  { id: 'stats', title: '업무 통계', fields: ['scope', 'team', 'metric', 'groupBy', 'status', 'period'], defaults: { scope: 'my_team', metric: 'count', groupBy: 'status', status: 'all', period: '' } },
  { id: 'compare', title: '기간 비교', fields: ['scope', 'team', 'status', 'period', 'periodB'], defaults: { scope: 'my_team', status: 'done', period: 'lastMonth', periodB: 'thisMonth' } },
  { id: 'report', title: '자동 보고서', fields: ['scope', 'team', 'unit', 'period'], defaults: { scope: 'my_team', unit: 'week', period: '' }, note: '기간은 기준일(비우면 오늘)' },
  { id: 'briefing', title: '업무 브리핑', fields: ['kind'], defaults: { kind: 'morning' } },
  { id: 'priority', title: '업무 우선순위', fields: ['horizon'], defaults: { horizon: 'today' }, note: '내 미완료 업무 기준 추천' },
  { id: 'workload', title: '업무량 분석', fields: ['scope', 'team'], defaults: { scope: 'my_team' } },
  { id: 'risk', title: '지연 위험', fields: ['scope', 'team'], defaults: { scope: 'my_team' } },
  { id: 'schedule', title: '스마트 일정', fields: ['scope', 'team', 'week'], defaults: { scope: 'self', week: 'this' }, note: '마감·시작일 배치(시간대 배치 없음)' },
  { id: 'meetings', title: '회의 요약', fields: ['scope', 'team', 'period'], defaults: { scope: 'my_team', period: 'thisWeek' }, note: '승인된 회의록 원문 인용' },
  { id: 'assign', title: '업무 배정 참고', fields: ['scope', 'team', 'company'], defaults: { scope: 'my_team', company: '' }, note: '후보 현황만 표시, 결정은 직접' },
]

export function FeatureRunner({ pending, initial, onRun }: { pending: boolean; initial?: { feature: FeatureId; params: RunParams }; onRun: (feature: FeatureId, params: RunParams, title: string) => void }) {
  const [selected, setSelected] = useState<FeatureId | null>(initial?.feature ?? null)
  const [params, setParams] = useState<RunParams>(initial?.params ?? {})
  const feature = features.find(f => f.id === selected)
  const choose = (id: FeatureId) => { const f = features.find(x => x.id === id)!; setSelected(id); setParams({ ...f.defaults }) }
  const visible = (field: Field) => field !== 'team' || params.scope === 'team'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!feature) return
    // 빈 값은 보내지 않는다(서버 기본값 사용). 팀 이름은 '다른 팀'을 골랐을 때만 보낸다.
    const sent = Object.fromEntries(Object.entries(params).filter(([k, v]) => v !== '' && (k !== 'team' || params.scope === 'team')))
    onRun(feature.id, sent, feature.title)
  }
  return <section className="sw-assistant-features" aria-label="AI 기능 바로 실행">
    <h3>AI 기능 바로 실행 <span className="sw-assistant-muted">질문하지 않고 기능과 조건을 골라 실행합니다</span></h3>
    <div className="sw-assistant-feature-list" role="group" aria-label="기능">
      {features.map(f => <button key={f.id} type="button" aria-pressed={selected === f.id} disabled={pending} onClick={() => choose(f.id)}>{f.title}</button>)}
    </div>
    {feature && <form className="sw-assistant-feature-form" onSubmit={submit}>
      {feature.fields.filter(visible).map(field => <label key={field}>
        <span>{labels[field]}</span>
        {options[field]
          ? <select value={params[field] ?? ''} onChange={event => setParams({ ...params, [field]: event.target.value })}>
            {options[field]!.filter(([value]) => !(feature.id === 'priority' && field === 'scope') && (field !== 'scope' || feature.id !== 'workload' || value !== 'self')).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
          : <input value={params[field] ?? ''} maxLength={80} required={field === 'team'} placeholder={field === 'team' ? '예: 기술영업 2팀' : '예: 현대자동차'} onChange={event => setParams({ ...params, [field]: event.target.value })} />}
      </label>)}
      {feature.note && <p className="sw-assistant-muted">{feature.note}</p>}
      <button className="sw-primary" disabled={pending}><Play size={14} aria-hidden="true" /> {feature.title} 실행</button>
    </form>}
  </section>
}
