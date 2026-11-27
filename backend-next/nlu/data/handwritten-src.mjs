// 수작성 자유 표현 평가셋(합성, 템플릿 미사용). 학습·검증·임계값 조정에 쓰지 않는다.
// 사용자 독립 브라우저 평가와는 별개다. 실행: node handwritten-src.mjs → handwritten.jsonl
import { writeFileSync } from 'node:fs'

// [text, 'domain.intent', {라벨 덮어쓰기}, {span 라벨: [원문 조각...]}]
const W = (text, intent, extra = {}, spans = {}) => [text, 'work.' + intent, extra, spans]
const items = [
  // ── 일상 대화·안내·지원 밖 ──
  ['안녕 반가워요', 'chat.greeting'], ['굿 애프터눈~', 'chat.greeting'], ['좋은 하루 보내세요 ㅎㅎ', 'chat.thanks'], ['오 고마워 진짜 도움 됐다', 'chat.thanks'],
  ['수고 많으셨어요', 'chat.thanks'], ['넌 어떤 일 하는 애야?', 'chat.identity'], ['너는 챗GPT야?', 'chat.identity'], ['여기서 뭘 물어볼 수 있는 거야', 'chat.help'],
  ['질문 예시 좀 줘봐', 'chat.help'], ['이거 어떻게 사용하는 거예요', 'chat.help'], ['내일 비 와?', 'chat.out_of_scope'], ['저녁 메뉴 골라줘', 'chat.out_of_scope'],
  ['엑셀 함수 vlookup 쓰는 법', 'chat.out_of_scope'], ['삼성전자 주가 얼마야', 'chat.out_of_scope'], ['다음 주 수요일에 미팅 하나 잡아줘', 'chat.action'],
  ['TSK-12 완료로 바꿔줘', 'chat.action'], ['새로운 할 일 추가해줘', 'chat.action'], ['이 회의록 승인해줘', 'chat.action'],
  // ── 회의·결재·보고서·조직·원문·브리핑 ──
  ['어제 회의에서 무슨 얘기 했어?', 'meeting.summary'], ['이번 주 주간 회의록 있어?', 'meeting.list'], ['이번 달에 회의 몇 번이나 했지', 'meeting.count'],
  ['기술영업 2팀 일일회의 기록 좀 보자', 'meeting.list', {}, { team: ['기술영업 2팀'] }], ['가격 정책 논의했던 회의 찾아줘', 'meeting.search', { has_target: 1 }, { keyword: ['가격 정책'] }],
  ['승인 대기 걸린 회의록 몇 개야', 'approval.count'], ['반려 난 회의록 있나', 'approval.list'], ['제가 승인해야 하는 회의록 목록', 'approval.list'],
  ['지난주 보고서 요약 부탁해', 'report.summary'], ['솔루션개발 1팀 주간 보고 보여줘', 'report.list', {}, { team: ['솔루션개발 1팀'] }],
  ['우리 회사 사람 몇 명이야', 'org.count'], ['경영지원팀에 누가 있어?', 'org.list', {}, { team: ['경영지원팀'] }], ['각 팀 팀장 이름 알려줘', 'org.list'],
  ['본부장 빼고 직원 몇 명', 'org.count'], ['팀마다 인원이 몇 명인지', 'org.aggregate', { group_by: 'team' }],
  ['한화솔루션 계약이 왜 늦어졌는지 기록 있어?', 'document.search', { has_target: 1 }, { company: ['한화솔루션'], keyword: ['계약'] }],
  ['장비 반입 일정 바뀐 이유 알려줘', 'document.search', { has_target: 1 }, { keyword: ['장비 반입 일정'] }],
  ['네이버 요청사항 정리된 메모 찾아줘', 'document.search', { has_target: 1 }, { company: ['네이버'] }],
  ['오늘 아침 브리핑 좀 해줄래', 'briefing.summary'], ['퇴근 전에 오늘 정리 좀', 'briefing.summary'], ['출근했는데 오늘 뭐부터 보면 돼', 'briefing.summary'],
  // ── 업무: 목록·건수·상태 ──
  W('내가 아직 안 끝낸 거 뭐 있어', 'list', { status: 'open', scope: 'self' }), W('끝낸 일 몇 개야', 'count', { status: 'done' }), W('남은 일 몇 개야', 'count', { status: 'open' }),
  W('시작도 안 한 업무 있어?', 'list', { status: 'waiting' }), W('지금 손대고 있는 업무만 보여줘', 'list', { status: 'progress' }),
  W('끝낸 일은 빼고 보여줘', 'list', { status: 'open' }), W('끝낸 일만 보여줘', 'list', { status: 'done' }), W('대기 상태 말고 전부 몇 건이야', 'count', { status: 'done+progress' }),
  W('진행중인 건 제외하고 나머지 보여줘', 'list', { status: 'done+waiting' }), W('완료 안 된 게 아닌 업무', 'list', { status: 'done' }),
  W('상태 관계없이 우리 팀 업무 전체 몇 건?', 'count', { status: 'all', scope: 'my_team' }), W('회사 전체 업무 보여줘', 'list', { scope: 'company' }),
  W('우리 팀 업무 보여줘', 'list', { scope: 'my_team' }), W('전체 팀 업무 보여줘', 'list', { scope: 'company' }),
  W('이번 주에 마감 걸린 거 있어?', 'list', { date_field: 'due' }), W('다음 주 시작 예정인 작업 알려줘', 'list', { date_field: 'start' }),
  W('오늘까지 해야 하는 일 뭐야', 'list', { status: 'open', date_field: 'due' }), W('기한 넘긴 업무 몇 건이야', 'count', { overdue: 1 }),
  W('마감 지났는데 아직 안 끝난 거 있어?', 'list', { overdue: 1 }), W('솔개2팀 이번주 지연 업무 몇 건?', 'count', { overdue: 1 }, { team: ['솔개2팀'] }),
  W('연구소 이번 주에 해야 할 일', 'list', { status: 'open' }, { team: ['연구소'] }), W('모레 마감인 업무 있나', 'list', { date_field: 'due' }),
  W('11월 3일부터 7일까지 업무 보여줘', 'list'), W('12/1~12/5 마감 업무', 'list', { date_field: 'due' }),
  W('LG화학 미완료 건 몇 개 남았어', 'count', { status: 'open', has_target: 1 }, { company: ['LG화학'] }),
  W('현대차 관련해서 진행 중인 일 다 보여줘', 'list', { status: 'progress', has_target: 1 }, { company: ['현대차'] }),
  W('삼성전자 쪽 일 어떻게 돌아가고 있어?', 'summary', { has_target: 1 }, { company: ['삼성전자'] }),
  W('SK하이닉스 샘플 테스트 누가 맡았어', 'assignee', { has_target: 1 }, { company: ['SK하이닉스'], keyword: ['샘플 테스트'] }),
  W('견적서 작성 건 담당자 누구지', 'assignee', { has_target: 1 }, { keyword: ['견적서 작성'] }),
  W('기아 납품 건 진행 상황', 'summary', { has_target: 1 }, { company: ['기아'], keyword: ['납품'] }),
  W('카카오 업무 중에 완료 안 된 거만', 'list', { status: 'open', has_target: 1 }, { company: ['카카오'] }),
  W('포스코 말고 다른 업체 업무 보여줘', 'list'), W('김지우 님이 맡은 업무 뭐 있어', 'list', {}, { person: ['김지우'] }),
  W('박서연 프로 일 몇 개 남았지?', 'count', { status: 'open' }, { person: ['박서연'] }), W('내 업무 뭐 있어', 'list', { scope: 'self' }),
  W('제일 급한 거 하나만 골라줘', 'priority'), W('우리 팀에서 먼저 처리해야 할 것들', 'priority', { scope: 'my_team' }),
  W('마감 임박한 내 업무', 'priority', { scope: 'self' }), W('TSK-41 변경 이력', 'history'),
  // ── 업무: 집계·비교 (최소 대조 포함) ──
  W('어느 팀이 일을 많이 했어?', 'aggregate', { group_by: 'team', status: 'done' }), W('어느 팀에 일이 많이 남았어?', 'aggregate', { group_by: 'team', status: 'open' }),
  W('팀별 완료율 보여줘', 'aggregate', { group_by: 'team' }), W('담당자별로 남은 업무 정리', 'aggregate', { group_by: 'person', status: 'open' }),
  W('업체별 진행 중 건수', 'aggregate', { group_by: 'company', status: 'progress' }), W('상태별로 이번 달 업무 몇 건씩', 'aggregate', { group_by: 'status' }),
  W('팀별로 지연 업무 몇 건인지 순서대로', 'aggregate', { group_by: 'team', overdue: 1 }), W('지난주 업무 보여줘', 'list'),
  W('지난주보다 일이 늘었어?', 'compare'), W('이번 달 완료 건수 지난달이랑 비교해줘', 'compare', { status: 'done' }),
  W('우리 팀 미완료가 지난주 대비 줄었나', 'compare', { status: 'open', scope: 'my_team' }), W('10월하고 11월 업무량 차이', 'compare'),
  // ── 대화 행위(문맥 필요) ──
  ['아니 저번 달로 바꿔서', null, { dialogue: 'correction' }], ['아니, 회사 전체로 보여줘', null, { dialogue: 'correction', scope: 'company' }],
  ['끝난 건 제외해줘', null, { dialogue: 'followup', status: 'open' }], ['그 중에 LG화학만', null, { dialogue: 'followup', has_target: 1 }, { company: ['LG화학'] }],
  ['다음 달은 어때?', null, { dialogue: 'followup' }], ['담당자 기준으로 다시', null, { dialogue: 'followup' }], ['좀 더 보여줄래', null, { dialogue: 'pagination' }],
  ['남은 거 마저 보여줘', null, { dialogue: 'pagination' }], ['아냐 2팀 말한 거야', null, { dialogue: 'correction' }],
  ['솔루션개발 2팀 거만 보여줘', null, { dialogue: 'followup' }, { team: ['솔루션개발 2팀'] }],
]

const defaults = { status: 'none', overdue: 0, scope: 'none', date_field: 'none', group_by: 'none', dialogue: 'new', has_target: 0 }
const rows = items.map(([text, di, extra = {}, spanSrc = {}], i) => {
  const [domain, intent] = di ? di.split('.') : [null, null]
  const spans = []
  for (const [label, parts] of Object.entries(spanSrc)) for (const part of parts) {
    const start = text.indexOf(part)
    if (start < 0) throw new Error(`span not found: ${part} in ${text}`)
    spans.push({ start, end: start + part.length, label, text: part })
  }
  const hasTarget = spans.some(s => ['company', 'keyword'].includes(s.label)) ? 1 : 0
  return { id: `hw-${i + 1}`, group_id: `hw-g${i + 1}`, text, domain, intent, ...defaults, ...extra, has_target: hasTarget, spans, tags: ['handwritten'], label_source: 'handwritten-v1', split: 'handwritten' }
})
writeFileSync(new URL('handwritten.jsonl', import.meta.url), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
console.log(rows.length)
