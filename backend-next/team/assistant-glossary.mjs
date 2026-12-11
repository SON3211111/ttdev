// 애매한 표현 목록(2026-12-09, 후속 4): ‘표현 → 기본값(답에 밝힘) 또는 되묻기’를 한곳에 모은 서버 자산(업계의 business glossary).
// 평가 문장에 맞춘 개별 수정이 아니라 표현 유형 단위로 넣는다. 처리 자체는 적힌 곳(where)의 코드가 하고, 이 목록은
// ① 결정과 처리 위치의 단일 출처, ② 기본값을 적용한 답에 ‘다른 기준으로 다시 보기’ 버튼(switch)을 붙이는 데 쓴다(후속 5).
// 새 항목: 실사용 정정(버튼으로 기준을 바꾼 기록, ‘아니, …’)을 모아 늘린다(후속 7, ASSISTANT_V2_LOG의 switch 기록).
//
// handling: 'default' = 바로 조회하고 적용한 기준을 답에 밝힌다 / 'ask' = 조회 전에 되묻는다
// applies(request): 실행한 v2 요청(확정 전 모양)에 이 기본값이 적용됐는지. switch.edit(request): 다른 기준으로 바꾼 요청.

const hasPeriod = r => Boolean(String(r.period_text ?? '').trim()) || (r.period && r.period !== 'none')
const listWork = r => r.action === 'work' && r.output !== 'group_count'

export const GLOSSARY = [
  {
    id: 'open-work-due',
    expression: '미완료·남은·해야 할 업무 + 기간(‘잡힌·걸린·일정’ 없이)',
    handling: 'default', default: '마감일 기준(due)', decided: '2026-12-04, 2026-12-07',
    where: 'assistant-llm-v2.mjs SYSTEM_V2 date_field 규칙(모델) · openDateField',
    applies: r => listWork(r) && hasPeriod(r) && r.status !== 'done' && r.date_field === 'due' && r.period !== 'next_days', // ‘N일 안에 마감·곧 마감’은 마감이 뜻이라 바꾸기 버튼을 달지 않는다 // 버튼으로 마감 기준으로 바꾼 뒤에도 되돌릴 수 있게 미완료만으로 좁히지 않는다
    switch: { label: '일정이 걸친 업무로 다시 보기', edit: r => ({ ...r, date_field: 'overlap' }) },
  },
  {
    id: 'period-overlap',
    expression: '기간만 있고 날짜 기준 말(마감·완료·시작)이 없음',
    handling: 'default', default: '그 기간에 일정이 걸친 업무(overlap)', decided: '2026-12-07',
    where: 'assistant-llm-v2.mjs SYSTEM_V2 date_field 규칙(모델)',
    applies: r => listWork(r) && hasPeriod(r) && r.date_field === 'overlap' && r.status !== 'done',
    switch: { label: '마감일 기준으로 다시 보기', edit: r => ({ ...r, date_field: 'due' }) },
  },
  {
    id: 'soon-due',
    expression: '‘곧 마감·마감 임박·마감 앞둔’ 업무(기간 말 없음)',
    handling: 'default', default: '미완료 · 오늘부터 7일 안 마감. 마감 지난 업무는 버튼으로', decided: '2026-12-09',
    where: 'assistant-llm-v2-answer.mjs soonDefault',
    applies: r => listWork(r) && r.status === 'open' && r.date_field === 'due' && r.period === 'next_days' && r.days === 7,
    switch: { label: '마감 지난 업무도 보기', edit: r => ({ ...r, period: 'none', days: 0, period_text: '' }) },
  },
  {
    id: 'bare-day',
    expression: '달 없는 날짜·날짜 범위(‘27일’, ‘27일부터’, ‘24일부터 27일까지’, ‘23일~29일’)',
    handling: 'default', default: '앞 대화에서 확정된 한 달 → 없으면 이번 달, 단 이미 있는 기록(회의록·업무보고·완료 업무)이 오늘 뒤가 되면 지난달',
    decided: '2026-12-07, 2026-12-09', where: 'assistant-canonical.mjs canonicalPeriod',
  },
  {
    id: 'ordinal-week',
    expression: '서수 주·요일(‘12월 둘째 주’, ‘11월 마지막 주’, ‘11월 마지막 금요일’, ‘10월 마지막 월요일 주차’)',
    handling: 'default', default: '주는 월~일, 목요일이 그 달에 있는 주를 그 달의 주로 센다(12월 둘째 주=12월 7일~13일, 11월 마지막 주=11월 23일~29일). 서수 요일은 그 달의 N번째 요일, ‘주차’가 붙으면 그 요일이 든 주',
    decided: '2026-12-11', where: 'assistant-llm-path.mjs ordinalPeriod',
  },
  {
    id: 'holiday-year-end',
    expression: '크리스마스·연말·월말',
    handling: 'default', default: '크리스마스=12월 25일, ‘크리스마스 지나고·다음 날부터’=12월 26일부터, ‘연말까지’=12월 31일까지, ‘월말까지’=그 달 말일까지. 경계 없는 ‘연말’·‘월말’은 되묻는다',
    decided: '2026-12-11', where: 'assistant-llm-path.mjs normalizeDateWords · assistant-canonical.mjs canonicalPeriod',
  },
  {
    id: 'month-open-boundary',
    expression: '날짜 없이 달만 있는 열린 기간(‘11월 이후·부터·이전·까지’)',
    handling: 'default', default: '‘11월 이후’=12월 1일부터(11월 빼고), ‘11월부터’=11월 1일부터, ‘11월까지’=11월 30일까지, ‘11월 전까지’=10월 31일까지. 뜻이 갈리는 ‘11월 이전’만 되묻는다(‘10월 31일까지 볼까요, 11월 30일까지 볼까요?’)', decided: '2026-12-11',
    where: 'assistant-canonical.mjs PeriodChoiceError → assistant-llm-v2-answer.mjs askPeriodChoice',
  },
  {
    id: 'relative-period-words',
    expression: '상대 기간 말(이번 주·지난달·다음 달·올해…)과 ‘…지금까지’',
    handling: 'default', default: '서버가 오늘 기준으로 날짜를 계산하고 모델의 기간 토큰보다 우선한다', decided: '2026-12-09',
    where: 'assistant-canonical.mjs periodTextRange·canonicalPeriod',
  },
  {
    id: 'vague-period',
    expression: '‘최근·요즘·요새’처럼 날짜가 없는 시점 말',
    handling: 'default', default: '기간 없이 오늘까지 최근 순으로 찾고, 그렇게 찾았다고 밝힌다', decided: '2026-12-09',
    where: 'assistant-canonical.mjs canonicalPeriod(vague)·periodEvidenceDoubts',
  },
  {
    id: 'approval-on-work',
    expression: '결재 조건이 붙은 업무 질문(‘결재 안 된 거’)',
    handling: 'ask', default: '‘결재는 회의록에만 있어요. 결재 대기 회의록을 볼까요?’', decided: '2026-12-09',
    where: 'assistant-llm-v2-answer.mjs(업무 요청의 approval)',
  },
  {
    id: 'company-scope-member',
    expression: '일반 팀원의 ‘전체·회사 전체’ 업무',
    handling: 'default', default: '열람할 수 있는 범위(우리 팀)로 찾고 밝힌다', decided: '2026-12-09',
    where: 'assistant-llm-v2-answer.mjs part(narrowed)',
  },
  {
    id: 'team-several',
    expression: '여러 부서에 맞는 부서 이름(‘영업팀’)',
    handling: 'ask', default: '후보 부서(최대 5)를 보이고 고르게 한다', decided: '2026-12-09',
    where: 'assistant-entities.mjs resolveTeam(candidates) → assistant-llm-v2-answer.mjs teamChoice',
  },
  {
    id: 'two-readings',
    expression: '모델이 같은 질문을 두 번 읽어 뜻이 갈림(요청 하나)',
    handling: 'default', default: '경고 없이 첫 해석으로 답하고, 두 번째 해석을 ‘○○ 보기’ 버튼으로 붙인다(업무는 결과가 같으면 버튼 없음). 2026-12-09의 되묻기를 대신함', decided: '2026-12-11',
    where: 'assistant-llm-v2-answer.mjs alternative · assistant-reading-choice.mjs readingLabel',
  },
  {
    id: 'report-show',
    expression: '‘(우리 팀) 주간 업무보고 보여줘’처럼 제출 여부를 묻지 않고 업무보고를 보여 달라는 말',
    handling: 'default', default: '업무보고 내용(금주 실적·차주 계획). 제출 현황은 ‘누가 냈어·안 낸 사람’처럼 물을 때만', decided: '2026-12-11',
    where: '모델 해석: 지시문(assistant-llm-v2.mjs SYSTEM_V2 report_target 줄) + e5 학습 대조 예시. 서버는 종류를 비운 요청의 기본값만(reportCall: 건수면 제출 현황, 그 밖에는 내용)',
  },
  {
    id: 'meeting-keyword-zero',
    expression: '회의록 검색어만으로 0건(기간·결재·종류 조건이 함께 있음)',
    handling: 'default', default: '검색어로는 없다고 밝히고, 검색어를 뺀 같은 조건의 회의록을 보인다', decided: '2026-12-09',
    where: 'assistant-llm-v2-exec.mjs runMeetingContent',
  },
  {
    id: 'work-keyword-zero',
    expression: '업무 검색어만으로 0건(기간·상태·업체·담당자 조건이 함께 있음)',
    handling: 'default', default: '검색어로는 없다고 밝히고, 검색어를 뺀 같은 조건의 건수와 ‘검색어 빼고 다시 보기’ 버튼', decided: '2026-12-09',
    where: 'assistant-llm-v2-answer.mjs part(work keywordNote)',
    applies: () => false, // 결과가 0건일 때만 붙으므로 실행 쪽에서 직접 붙인다
    switch: { label: '검색어 빼고 다시 보기', edit: r => ({ ...r, keyword: '' }) },
  },
]

// 실행한 요청에 적용된 기본값의 ‘다시 보기’ 버튼 문구(답 아래 후속 질문 버튼)
export const glossarySwitches = request => GLOSSARY.filter(g => g.switch && g.applies?.(request)).map(g => g.switch.label)
// 버튼 문구 → 요청 바꾸기(버튼 질문 경로 chipEdits에 더한다)
export const glossarySwitchEdits = () => GLOSSARY.filter(g => g.switch).map(g => [g.switch.label, g.switch.edit])
