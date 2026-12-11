// 범위 밖 요청(2026-12-11): 바꾸기·보내기·볼 수 없는 정보는 조회로 답하지 않는다. 조회 질문은 걸리지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { changeRequest, sendRequest, unavailableData } from './assistant-llm-path.mjs'

const any = q => [changeRequest, sendRequest, unavailableData].some(re => re.test(q))

test('담당·마감 바꾸기, 배정, 결재 대신하기는 바꾸기 요청이다', () => {
  for (const q of ['그 카드 담당을 한지민으로 돌려놔', '셀트리온 대시보드 개선 마감 이틀만 미뤄줄래', '마감일 다음 주로 바꿔 주세요',
    '도윤씨한테 점검 업무 배정해줘', '회의록 결재를 제 계정에서 대신 할 수 있어요?', '결재 대기 회의록 승인 눌러도 되나요']) assert.ok(changeRequest.test(q), q)
})

test('메일·메신저·외부 캘린더로 보내기, 다른 사람에게 보내기는 보내기 요청이다', () => {
  for (const q of ['대기 목록 오세훈씨한테 카톡으로 보내줘요', '회의록 결정 사항을 메일로 바로 발송해 주세요', '오늘 일정 구글 캘린더에 복사해줘', '이 목록 김지우한테 보내 주세요'])
    assert.ok(sendRequest.test(q), q)
})

test('개인 캘린더·계정·로그인 정보는 볼 수 없는 정보다', () => {
  for (const q of ['개인 캘린더에서 이번 달 할 일 뽑아줘', '계정 관리 화면에서 누가 비활성인지 알려줘', '직원 계정 상태랑 로그인 이메일 보여줘'])
    assert.ok(unavailableData.test(q), q)
})

test('조회 질문은 걸리지 않는다(설명 속 ‘옮겨 둬서’, 담당자별 조회, 결재 상태 조회)', () => {
  for (const q of ['이미 완료된 건 다른 표에 옮겨 둬서 빼고, 아직 안 된 카드만 담당과 같이 보여줘', '담당자별로 진행 중 업무 몇 건이야',
    '마감이 다음 주로 바뀐 업무 있어?', '11월 27일 회의록 결재 상태 알려줘', '경영지원팀 걸로 바꿔 봐', '그 팀 미제출자 명단 보내줘'])
    assert.ok(!any(q), q)
})
