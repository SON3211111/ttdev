import { useEffect, useId, useState, type FormEvent } from 'react'
import { Play } from 'lucide-react'
import { teamGet } from '../api/team'

// AI 기능 직접 실행: 자연어 해석 없이 기능과 조건을 골라 서버 실행기(/api/team/assistant/run)를 호출한다.
// 서버가 모든 값을 다시 검증하고 권한을 판단한다. 화면은 선택지만 제공한다.
export type RunParams = Record<string, string>
export type FeatureId = 'work' | 'stats' | 'compare' | 'report' | 'briefing' | 'priority' | 'workload' | 'risk' | 'schedule' | 'meetings' | 'assign'
type Field = 'scope' | 'team' | 'period' | 'periodB' | 'status' | 'groupBy' | 'metric' | 'unit' | 'kind' | 'horizon' | 'week' | 'company' | 'excludeCompany' | 'output' | 'basis' | 'person' | 'keyword' | 'exclude' | 'dateField' | 'overdue' | 'personal'

const periods: [string, string][] = [['', '기간 제한 없음'], ['today', '오늘'], ['yesterday', '어제'], ['tomorrow', '내일'], ['thisWeek', '이번 주'], ['lastWeek', '지난주'], ['nextWeek', '다음 주'], ['thisMonth', '이번 달'], ['lastMonth', '지난달'], ['nextMonth', '다음 달']]
const options: Partial<Record<Field, [string, string][]>> = {
  scope: [['self', '내 업무'], ['my_team', '우리 팀'], ['team', '팀 선택'], ['company', '회사 전체'], ['authorized', '열람 가능한 업무']],
  period: periods, periodB: periods.slice(1),
  status: [['all', '전체 상태'], ['open', '미완료'], ['progress', '진행 중'], ['waiting', '대기'], ['done', '완료'], ['done+progress', '완료·진행 중'], ['done+waiting', '완료·대기']],
  groupBy: [['none', '나누지 않음'], ['team', '팀별'], ['person', '담당자별'], ['status', '상태별']],
  metric: [['count', '건수'], ['completionRate', '완료율']],
  unit: [['week', '주간'], ['day', '일간'], ['month', '월간']],
  kind: [['morning', '출근 브리핑'], ['evening', '퇴근 브리핑']],
  horizon: [['today', '오늘'], ['week', '이번 주']],
  week: [['this', '이번 주'], ['next', '다음 주']],
  output: [['list', '업무 목록'], ['count', '건수']],
  basis: [['carryover', '이전부터 이어진 미완료 포함'], ['due', '기간 내 마감일'], ['start', '기간 내 시작일']],
  dateField: [['', '기본값'], ['overlap', '업무 기간'], ['due', '마감일'], ['start', '시작일'], ['completed', '완료일']],
  overdue: [['', '제한 없음'], ['yes', '기한 초과만']],
  personal: [['', '제한 없음'], ['only', '개인 업무만']],
}
const labels: Record<Field, string> = { scope: '범위', team: '팀 이름', period: '기간', periodB: '비교 기간', status: '상태', groupBy: '나누기', metric: '지표', unit: '보고 단위', kind: '종류', horizon: '기간', week: '주', company: '포함 업체(선택)', excludeCompany: '제외 업체(선택)', output: '결과 형식', basis: '날짜 기준',
  person: '담당자', keyword: '포함 검색어', exclude: '제외 검색어', dateField: '날짜 기준', overdue: '기한 초과', personal: '개인 업무' }
const workFields: Field[] = ['company', 'excludeCompany', 'person', 'keyword', 'exclude', 'dateField', 'overdue', 'personal']
const features: { id: FeatureId; title: string; fields: Field[]; defaults: RunParams; note?: string }[] = [
  { id: 'work', title: '업무 조회', fields: ['scope', 'team', 'output', 'status', 'period', ...workFields], defaults: { scope: 'my_team', output: 'list', status: 'all', period: '' } },
  { id: 'stats', title: '업무 통계', fields: ['scope', 'team', 'metric', 'groupBy', 'status', 'period', ...workFields], defaults: { scope: 'my_team', metric: 'count', groupBy: 'status', status: 'all', period: '' } },
  { id: 'compare', title: '기간 비교', fields: ['scope', 'team', 'status', 'period', 'periodB'], defaults: { scope: 'my_team', status: 'done', period: 'lastMonth', periodB: 'thisMonth' } },
  { id: 'report', title: '자동 보고서', fields: ['scope', 'team', 'unit', 'period'], defaults: { scope: 'my_team', unit: 'week', period: '' }, note: '기간은 기준일(비우면 오늘)' },
  { id: 'briefing', title: '업무 브리핑', fields: ['scope', 'team', 'kind'], defaults: { scope: 'self', kind: 'morning' } },
  { id: 'priority', title: '업무 우선순위', fields: ['horizon', 'basis'], defaults: { horizon: 'today', basis: 'carryover' }, note: '내 미완료 업무 기준 추천' },
  { id: 'workload', title: '업무량 분석', fields: ['scope', 'team'], defaults: { scope: 'my_team' } },
  { id: 'risk', title: '지연 위험', fields: ['scope', 'team'], defaults: { scope: 'my_team' } },
  { id: 'schedule', title: '스마트 일정', fields: ['scope', 'team', 'week'], defaults: { scope: 'self', week: 'this' }, note: '마감·시작일 배치(시간대 배치 없음)' },
  { id: 'meetings', title: '회의 요약', fields: ['scope', 'team', 'period'], defaults: { scope: 'my_team', period: 'thisWeek' }, note: '승인된 회의록 원문 인용' },
  { id: 'assign', title: '업무 배정 참고', fields: ['scope', 'team', 'company'], defaults: { scope: 'my_team', company: '' }, note: '후보 현황만 표시, 결정은 직접' },
]
export type FeatureDraft = { feature: string; params: RunParams; notices?: string[] }
type Entities = { teams: string[]; people: string[]; companies: string[] }
const directoryField = { team: 'teams', person: 'people', company: 'companies', excludeCompany: 'companies' } as const
export function FeatureRunner({ pending, initial, admin, inline, onRun }: { pending: boolean; initial?: FeatureDraft; admin: boolean; inline?: boolean; onRun: (feature: FeatureId, params: RunParams, title: string) => void }) {
  const startingFeature = features.find(feature => feature.id === initial?.feature)
  const [selected, setSelected] = useState<FeatureId | null>(startingFeature?.id ?? null)
  const [params, setParams] = useState<RunParams>({ ...startingFeature?.defaults, ...initial?.params })
  const [dropped, setDropped] = useState<string[]>([])
  const [directory, setDirectory] = useState<Entities>()
  const directoryId = useId()
  useEffect(() => {
    const controller = new AbortController()
    teamGet<Entities>('assistant/options', controller.signal).then(setDirectory).catch(() => {})
    return () => controller.abort()
  }, [])
  const feature = features.find(f => f.id === selected)
  const choose = (id: FeatureId) => {
    const next = features.find(f => f.id === id)!
    const shared = Object.fromEntries(next.fields.filter(field => params[field] !== undefined).map(field => [field, params[field]]))
    const period = params.period ?? params.requestedPeriod
    if (id === 'schedule' && ['thisWeek', 'nextWeek'].includes(period)) shared.week = period === 'nextWeek' ? 'next' : 'this'
    else if (id === 'schedule' && selected !== 'schedule') shared.week = ''
    if (['workload', 'meetings', 'assign'].includes(id) && shared.scope === 'self') delete shared.scope
    if (!['work', 'stats'].includes(id) && shared.scope === 'authorized') shared.scope = ''
    const ignored = (feature?.fields ?? []).filter(field => params[field] && (!next.fields.includes(field) || shared[field] !== params[field]))
      .filter(field => !(field === 'period' && shared.week))
    setDropped([...ignored.map(field => labels[field]), ...(params.requestedPeriod && id === 'schedule' && !shared.week ? ['기간'] : [])])
    setSelected(id)
    setParams({ ...next.defaults, ...shared })
  }
  const visible = (field: Field) => (field !== 'team' || params.scope === 'team') && (field !== 'dateField' || Boolean(params.period))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!feature) return
    // 빈 값은 보내지 않는다(서버 기본값 사용). 팀 이름은 '다른 팀'을 골랐을 때만 보낸다.
    const sent = Object.fromEntries(feature.fields.filter(visible).filter(field => params[field]).map(field => [field, params[field]]))
    const summary = [sent.scope === 'team' ? sent.team : options.scope?.find(([value]) => value === sent.scope)?.[1],
      ...feature.fields.filter(field => !['scope', 'team'].includes(field) && sent[field]).map(field => {
        const value = options[field]?.find(([key]) => key === sent[field])?.[1] ?? sent[field]
        return `${labels[field].replace('(선택)', '')} ${value.replace(/\n/g, ', ')}`
      })].filter(Boolean).join(' · ')
    onRun(feature.id, sent, summary ? `${feature.title} · ${summary}` : feature.title)
  }
  return <section className="sw-assistant-features" aria-label="AI 기능 바로 실행">
    <div className="sw-assistant-feature-list">
      {!inline && features.slice(0, 3).map(f => <button key={f.id} type="button" aria-pressed={selected === f.id} disabled={pending} onClick={() => choose(f.id)}>{f.title}</button>)}
      <select aria-label="실행할 기능" value={selected ?? ''} disabled={pending} onChange={event => choose(event.target.value as FeatureId)}>
        <option value="" disabled>기능 고르기</option>
        {features.map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
      </select>
    </div>
    {dropped.length > 0 && <p className="sw-assistant-muted" role="status">새 기능에서 적용하지 않는 이전 조건 {dropped.join(', ')}</p>}
    {initial?.notices?.map(notice => <p className="sw-assistant-muted" key={notice}>{notice}</p>)}
    {feature && <form className="sw-assistant-feature-form" onSubmit={submit}>
      {feature.fields.filter(visible).map(field => <label key={field}>
        <span>{labels[field]}</span>
        {options[field]
          ? <select aria-label={labels[field]} required={field === 'week' || field === 'scope' || field === 'status'} value={params[field] ?? feature.defaults[field] ?? ''} onChange={event => setParams({ ...params, [field]: event.target.value })}>
            {['week', 'scope', 'status'].includes(field) && <option value="" disabled>선택해 주세요</option>}
            {field === 'period' && params.period && !periods.some(([key]) => key === params.period) && <option value={params.period}>{params.period}</option>}
            {options[field]!.filter(([value]) => field !== 'scope' || ((admin || !['company', 'team'].includes(value) || value === params.scope) && (value !== 'self' || !['workload', 'meetings', 'assign'].includes(feature.id)) && (value !== 'authorized' || ['work', 'stats'].includes(feature.id)))).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
          : ['work', 'stats'].includes(feature.id) && ['company', 'excludeCompany'].includes(field) && params[field]?.includes('\n')
            ? <textarea aria-label={labels[field]} rows={3} maxLength={810} placeholder="한 줄에 업체 한 곳"
                value={params[field]} onChange={event => setParams({ ...params, [field]: event.target.value })} />
            : <input aria-label={labels[field]} value={params[field] ?? ''} maxLength={80} required={field === 'team'}
              list={directory && field in directoryField ? directoryId + directoryField[field as keyof typeof directoryField] : undefined}
              onChange={event => setParams({ ...params, [field]: event.target.value })} />}
        {['work', 'stats'].includes(feature.id) && ['company', 'excludeCompany'].includes(field) && params[field] && !params[field].includes('\n') &&
          <button type="button" className="sw-assistant-edit-link" onClick={() => setParams({ ...params, [field]: params[field] + '\n' })}>업체 더 입력</button>}
      </label>)}
      {feature.note && <p className="sw-assistant-muted">{feature.note}</p>}
      <button className="sw-primary" disabled={pending}><Play size={14} aria-hidden="true" /> {feature.title} 실행</button>
    </form>}
    {directory && Object.entries(directory).map(([name, values]) => <datalist id={directoryId + name} key={name}>{values.map(value => <option key={value} value={value} />)}</datalist>)}
  </section>
}
