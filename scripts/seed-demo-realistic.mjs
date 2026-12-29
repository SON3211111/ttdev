// 데모 DB(ttech_demo)의 1~7번 팀 자동 생성 자료([테스트])를 실제 업무 흐름처럼 쓴 업무·회의록·주간보고로 바꾼다(2026-12-29 기준 날짜).
// 손으로 입력한 업무와 평가검증팀(8번)은 건드리지 않는다. 다시 실행하면 이 스크립트가 넣은 것도 지우고 새로 넣는다.
// 실행: docker exec -i dev-backend sh -c 'cd /app && node --input-type=module' < scripts/seed-demo-realistic.mjs   (확인만: DRY=1)
import { database, query, transaction } from './db/db.mjs'

if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const TODAY = '2026-12-29', DRY = process.env.DRY === '1'
const D = 'DONE', P = 'IN_PROGRESS', W = 'WAITING'
// 업무: [담당(0 팀장,1~4 팀원), 구분, 제목, 시작, 마감, 상태, 메모, { t: 시간, done: 실제 완료일, with: 함께하는 사람, key/src: 견적→납품 연결, issue: 보고에 적을 문제 }]
const teams = {
  1: { place: '본사 2층 회의실', projects: {
    삼성전자: [
      [0, 'MEETING', '비전 검사설비 도입 초도 미팅', '11-09', '11-09', D, '설비팀 요청으로 방문. 기존 육안 검사를 대체할 비전 검사설비 2대 검토 중.\n연내 1대 우선 도입 희망.', { t: '14:00-15:30', with: [1] }],
      [1, 'QUOTE', '비전 검사설비 2대 견적서 작성', '11-11', '11-17', D, '설치비와 1년 무상 유지보수 포함. 1호기와 2호기 납기를 나눠서 제출함.', { key: 'q1' }],
      [0, 'MEETING', '견적 단가 협의', '11-24', '11-24', D, '2대 동시 계약 조건으로 3% 할인 합의. 발주서는 12월 첫 주에 받기로 함.', { t: '10:00-11:00' }],
      [1, 'DELIVERY', '비전 검사설비 1호기 납품', '12-09', '12-10', D, '지게차는 고객사에서 준비. 인수증 서명 받아서 첨부 예정.', { src: 'q1' }],
      [3, 'FIELD', '1호기 설치 및 시운전', '12-10', '12-15', D, '조명 각도 조정 후 오검출이 줄어듦. 작업자 교육 2회 완료.', { with: [1] }],
      [1, 'DELIVERY', '비전 검사설비 2호기 납품', '12-28', '12-30', P, '12/28 출고 완료. 12/30 오전 하차 예정이며 1호기와 같은 라인 옆에 설치함.', {}],
      [3, 'FIELD', '2호기 설치 및 시운전', '01-04', '01-06', W, '1호기 설정값을 그대로 옮긴 뒤 샘플 100개로 확인.', {}]],
    현대자동차: [
      [2, 'MEETING', '조립라인 모니터링 요구사항 미팅', '11-26', '11-26', D, '라인 3개의 가동률과 정지 사유를 한 화면에서 보고 싶어 함. 개발은 솔루션개발 2팀과 협의.', { t: '13:30-15:00' }],
      [2, 'QUOTE', '라인 모니터링 시스템 견적 작성', '11-30', '12-04', D, '소프트웨어, 수집 장비, 설치 3개 항목으로 나눠 작성.', {}],
      [0, 'MEETING', '견적 설명회', '12-15', '12-15', D, '구매팀에서 유지보수를 1년에서 3년으로 늘린 조건을 요청함.', { t: '15:00-16:00', with: [2] }],
      [2, 'QUOTE', '유지보수 3년 조건 수정 견적 제출', '12-21', '12-24', P, '수집 장비 3년 보증 단가를 협력사에 요청했으나 아직 회신이 없음.\n12/30까지 못 받으면 1년 단가로 먼저 제출.', { issue: '협력사 보증 단가 회신이 늦어 수정 견적 제출이 밀림. 12/30까지 회신을 받기로 함' }],
      [0, 'MEETING', '계약 조건 협의', '01-05', '01-05', W, '수정 견적 기준으로 납기와 대금 지급 조건 확인.', { t: '14:00-15:00', with: [2] }]],
    LG화학: [
      [3, 'FIELD', '창고 온습도 센서 이상 점검', '12-07', '12-08', D, '센서 20개가 습도를 5% 이상 높게 표시함. 연구소에 원인 분석 요청.', {}],
      [3, 'DELIVERY', '교체용 온습도 센서 20개 납품', '12-17', '12-18', D, '무상 교체로 처리. 회수한 센서는 연구소로 전달함.', {}],
      [1, 'QUOTE', '2027년 유지보수 계약 견적', '12-28', '12-31', P, '분기 1회 정기 점검 기준. 작년 금액과 비교표를 함께 보내기로 함.', {}],
      [3, 'FIELD', '1월 정기 점검', '01-07', '01-07', W, '교체한 센서 20개 값도 함께 확인.', { t: '10:00-12:00' }]],
    '': [
      [0, 'OTHER', '12월 영업 실적 정리', '12-29', '12-31', P, '수주, 견적 진행, 이월 건으로 나눠 정리.', {}],
      [2, 'OTHER', '1분기 신규 영업 대상 조사', '01-04', '01-08', W, '검사설비 도입 사례를 바탕으로 후보 5곳 정리.', {}]] },
  weekly: [
    ['삼성전자 1호기는 12/10 납품하고 최현우 프로가 설치를 맡는다.\nLG화학 센서는 원인 확인 전이라도 교체품을 먼저 준비한다.', '이민준: 1호기 하차 장소와 지게차 확인\n최현우: 센서 이상 증상 정리해서 연구소 전달'],
    ['현대자동차 설명회에는 팀장과 박서연 프로가 참석한다.\nLG화학 센서 20개는 무상 교체로 처리한다.', '박서연: 설명회 자료 12/14까지 공유\n최현우: 센서 납품 후 회수품 연구소 전달'],
    ['현대자동차 수정 견적은 유지보수 3년 조건으로 다시 낸다.\n삼성전자 2호기 납품은 12/30으로 확정한다.', '박서연: 협력사에 3년 보증 단가 요청\n이민준: 2호기 출고 일정 확인'],
    ['협력사 단가가 12/30까지 안 오면 1년 단가로 먼저 제출한다.\nLG화학 유지보수 견적은 연내 발송한다.', '박서연: 협력사 담당자와 통화 후 결과 공유\n이민준: 12/30 2호기 하차 입회']],
  daily: [['현대자동차 수정 견적은 협력사 회신을 하루 더 기다린다.', '박서연: 오후에 협력사 재확인'], ['수정 견적 제출이 늦어지는 것을 현대자동차 구매팀에 먼저 알린다.', '박서연: 구매팀에 지연 안내 메일 발송'], ['내일 2호기 하차는 이민준 프로가 입회한다.', '이민준: 하차 완료 후 사진 공유\n박서연: 협력사 단가 회신 확인']] },
  2: { place: '본사 2층 회의실', projects: {
    두산에너빌리티: [
      [1, 'MEETING', '진동 감시 시스템 도입 상담', '11-10', '11-10', D, '터빈 시험장 설비 6대 대상. 유선 센서를 선호함.', { t: '10:00-11:30' }],
      [1, 'QUOTE', '진동 센서 및 수집기 견적', '11-16', '11-20', D, '센서 24개, 수집기 2대 기준.', { key: 'q2' }],
      [0, 'MEETING', '발주 조건 확인', '12-02', '12-02', D, '선금 30%, 검수 후 잔금 70%로 확정.', { t: '16:00-17:00' }],
      [1, 'DELIVERY', '진동 센서 24개 납품', '12-16', '12-17', D, '시리얼 번호 목록을 함께 전달함.', { src: 'q2' }],
      [3, 'FIELD', '센서 부착 및 배선 작업', '12-21', '12-30', P, '6대 중 4대 완료. 남은 2대는 설비가 멈추는 12/30에 작업.', { with: [1] }],
      [1, 'MEETING', '검수 회의', '01-07', '01-07', W, '검수 확인서 양식 미리 전달.', { t: '14:00-15:00' }]],
    HD현대중공업: [
      [2, 'MEETING', '도장 공장 환기 제어 개선 상담', '12-08', '12-08', D, '환기 팬 12대를 농도에 따라 자동 제어하고 싶어 함.', { t: '13:00-14:30' }],
      [3, 'FIELD', '환기 설비 현장 조사', '12-11', '12-11', D, '제어반 여유 공간이 부족해 별도 함체가 필요함.', { t: '09:30-12:00', with: [2] }],
      [2, 'QUOTE', '환기 제어반 견적 작성', '12-16', '12-23', P, '함체 제작 단가 확인 중. 도면이 바뀌어 다시 산출하고 있음.', { issue: '고객사가 도면을 바꿔 제어반 견적을 다시 계산하는 중' }],
      [2, 'MEETING', '견적 설명 방문', '01-06', '01-06', W, '', { t: '10:30-11:30', with: [0] }]],
    포스코: [
      [0, 'MEETING', '연간 거래 조건 협의', '12-14', '12-14', D, '내년 소모품 단가는 2% 인상으로 합의.', { t: '14:00-15:00' }],
      [0, 'APPROVAL', '연간 단가 계약서 검토', '12-22', '12-30', P, '경영지원팀 검토 의견 반영 후 날인 요청.', {}],
      [3, 'DELIVERY', '12월 정기 소모품 납품', '12-18', '12-18', D, '필터 50개, 케이블 10롤.', {}],
      [3, 'DELIVERY', '1월 정기 소모품 납품', '01-08', '01-08', W, '', {}]],
    '': [[0, 'OTHER', '12월 매출 마감 자료 제출', '12-28', '12-31', P, '경영지원팀에 12/31 오전까지 전달.', {}]] },
  weekly: [
    ['두산에너빌리티 센서는 12/17까지 납품을 마친다.\nHD현대중공업은 현장 조사 후 견적을 낸다.', '최현우: 12/11 현장 조사 준비물 정리\n이민준: 센서 시리얼 목록 작성'],
    ['포스코 소모품 단가는 2% 인상안으로 협의한다.', '박서연: 현장 조사 결과로 견적 초안 작성\n최현우: 12/18 소모품 납품'],
    ['센서 부착은 설비 정지 시간에 맞춰 나눠서 한다.\nHD현대중공업 견적은 바뀐 도면으로 다시 계산한다.', '최현우: 설비별 정지 일정 확인\n박서연: 변경 도면 받아서 함체 업체에 전달'],
    ['HD현대중공업 견적은 1/6 방문 전까지 마무리한다.\n포스코 계약서는 12/30까지 검토를 끝낸다.', '박서연: 함체 단가 12/30까지 확인\n최현우: 12/30 남은 설비 2대 센서 부착']],
  daily: [['HD현대중공업 견적 마감을 넘기게 되어 고객사에 사유를 설명한다.', '박서연: 변경 도면 기준 산출 계속'], ['센서 부착은 4대까지 끝났고 남은 2대는 30일에 한다.', '최현우: 30일 작업 인원 확인'], ['포스코 계약서 검토 의견을 오늘 반영한다.', '김지우: 경영지원팀 의견 반영\n최현우: 내일 작업 공구 준비']] },
  3: { place: '서울지사 회의실', projects: {
    SK하이닉스: [
      [0, 'MEETING', '설비 데이터 연동 제안 미팅', '11-12', '11-12', D, '기존 생산관리 시스템과 연결하는 것이 핵심 조건.', { t: '14:00-15:30', with: [1] }],
      [1, 'QUOTE', '설비 데이터 연동 견적 제출', '11-18', '11-25', D, '개발 공수는 솔루션개발 1팀에서 산정함.', {}],
      [0, 'MEETING', '착수 회의', '12-03', '12-03', D, '1차 범위는 설비 10대로 확정. 완료 목표는 1월 말.', { t: '10:00-11:30', with: [1] }],
      [1, 'MEETING', '중간 점검 회의', '12-22', '12-22', D, '6대 연동 완료 확인. 알람 항목 추가 요청은 2차로 넘김.', { t: '15:00-16:00' }],
      [1, 'OTHER', '2차 확대 제안서 작성', '12-28', '01-05', P, '설비 30대 확대안. 알람 항목 포함.', {}]],
    KT: [
      [2, 'MEETING', '통신실 환경 관제 상담', '12-01', '12-01', D, '무인 통신실 15곳의 온도와 누수를 원격으로 확인하려 함.', { t: '11:00-12:00' }],
      [2, 'QUOTE', '통신실 환경 관제 견적', '12-07', '12-11', D, '15곳 전체와 3곳 시범 설치 두 가지로 제출.', { key: 'q3' }],
      [3, 'DELIVERY', '시범 설치 3곳 장비 납품', '12-21', '12-22', D, '분당 2곳, 과천 1곳.', { src: 'q3' }],
      [3, 'FIELD', '시범 설치 및 통신 확인', '12-23', '12-28', P, '2곳 완료. 과천은 출입 승인이 늦어 대기 중.', { issue: '과천 통신실 출입 승인이 늦어 시범 설치 1곳이 남음' }],
      [2, 'MEETING', '시범 운영 결과 공유', '01-12', '01-12', W, '2주간 측정값과 알림 기록 정리해서 발표.', { t: '14:00-15:00', with: [3] }]],
    '': [
      [0, 'OTHER', '서울지사 1월 방문 일정 조율', '12-29', '12-31', P, '', {}],
      [2, 'OTHER', '전시회 참가 신청 자료 준비', '01-04', '01-08', W, '3월 스마트공장 전시회. 부스 크기 결정 필요.', { with: [0] }]] },
  weekly: [
    ['KT 견적은 전체와 시범 설치 두 가지로 낸다.', '박서연: 12/11까지 견적 제출\n최현우: 시범 설치 장비 재고 확인'],
    ['KT가 시범 설치 3곳을 먼저 하기로 했다. 장비는 12/22까지 납품한다.', '최현우: 통신실 3곳 출입 신청\n이민준: SK하이닉스 중간 점검 자료 준비'],
    ['SK하이닉스 알람 항목 추가는 2차 제안에 넣는다.', '이민준: 중간 점검 결과 개발 1팀에 공유\n최현우: 설치 순서 확정'],
    ['과천 출입 승인을 받는 대로 바로 설치한다.\nSK하이닉스 2차 제안서는 1/5까지 작성한다.', '최현우: KT 담당자에게 승인 상태 확인\n이민준: 제안서 목차 12/30 공유']],
  daily: [['분당 2곳을 먼저 설치한다.', '최현우: 설치 후 통신 상태 공유'], ['과천은 승인 전이라 다음 주로 넘긴다.', '최현우: 출입 신청서 다시 제출'], ['과천 승인이 오늘도 안 나면 KT 담당자와 통화한다.', '최현우: 오후 3시 승인 여부 확인\n김지우: 1월 방문 일정 초안 작성']] },
  4: { place: '본사 3층 개발 회의실', projects: {
    SK하이닉스: [
      [0, 'MEETING', '설비 데이터 연동 범위 정리', '12-04', '12-04', D, '설비 10대, 수집 주기 5초. 항목 목록은 고객사 문서 기준.', { t: '13:00-14:00', with: [1, 2] }],
      [1, 'DEVELOP', '설비 데이터 수집 모듈 개발', '12-07', '12-18', D, '끊겼을 때 다시 연결하는 기능 포함.', {}],
      [2, 'DEVELOP', '생산관리 시스템 연동 API 개발', '12-14', '12-30', P, '실적 전송까지 완료. 오류 재전송 처리 남음.', {}],
      [3, 'TEST', '1차 연동 테스트 6대', '12-21', '12-22', D, '6대 모두 정상 수신. 시간 표시가 어긋난 1건은 바로 수정함.', { with: [1] }],
      [3, 'TEST', '나머지 4대 연동 테스트', '01-04', '01-08', W, '', {}],
      [1, 'DELIVERY', '운영 서버 배포', '01-20', '01-20', W, '고객사 점검 시간에 맞춰 진행.', { t: '19:00-21:00', with: [2] }]],
    삼성전자: [
      [2, 'DEVELOP', '비전 검사 결과 저장 기능 개발', '11-23', '12-04', D, '불량 이미지를 90일 보관.', {}],
      [3, 'TEST', '검사 결과 저장 기능 시험', '12-07', '12-09', D, '하루 2만 건 기준으로 확인함.', {}],
      [2, 'DEVELOP', '불량 유형별 통계 화면 추가', '12-28', '01-08', P, '1호기 시운전 중 들어온 요청. 유형 5가지.', {}]],
    '': [
      [0, 'OTHER', '1분기 개발 일정 계획', '12-28', '12-31', P, '', {}],
      [1, 'TEST', '수집 모듈 자동 시험 추가', '12-23', '12-28', P, '재연결 상황 시험이 가끔 실패해 원인 확인 중.', { issue: '재연결 시험이 간헐적으로 실패해 원인을 찾는 중' }],
      [0, 'MEETING', '코드 리뷰 회의', '12-30', '12-30', W, '연동 API 오류 처리 부분 중심으로 확인.', { t: '16:00-17:00', with: [1, 2, 3] }]] },
  weekly: [
    ['수집 주기는 5초로 하고, 연결이 끊기면 저장해 두었다가 다시 보낸다.', '이민준: 수집 모듈 구조 공유\n최현우: 삼성전자 저장 기능 시험'],
    ['연동 API는 실적 전송부터 만든다.', '박서연: API 항목 표 작성\n이민준: 12/18까지 수집 모듈 마무리'],
    ['12/22 중간 점검 전에 6대 연동 테스트를 끝낸다.', '최현우: 테스트 결과표 정리\n박서연: 시간 표시 기준 통일'],
    ['오류 재전송은 최대 3번까지 하고 그 뒤에는 기록만 남긴다.\n삼성전자 통계 화면은 1/8까지 만든다.', '박서연: 재전송 처리 12/30까지 완료\n이민준: 재연결 시험 실패 원인 확인']],
  daily: [['시험 실패는 재연결 대기 시간 문제로 보고 확인한다.', '이민준: 대기 시간 바꿔서 반복 시험'], ['연휴 전에는 새 기능을 배포하지 않는다.', '박서연: 재전송 처리 초안 작성'], ['내일 코드 리뷰에서 재전송 처리를 함께 본다.', '박서연: 리뷰할 코드 오늘 중 정리\n이민준: 시험 반복 결과 공유']] },
  5: { place: '본사 3층 개발 회의실', projects: {
    현대자동차: [
      [0, 'MEETING', '라인 모니터링 화면 구성 협의', '12-02', '12-02', D, '영업 1팀 요구사항 기준. 라인별 가동률, 정지 사유, 일별 생산량.', { t: '10:00-11:00', with: [1, 4] }],
      [1, 'DEVELOP', '가동률 화면 시제품 개발', '12-07', '12-14', D, '12/15 견적 설명회에서 시연함.', {}],
      [2, 'DEVELOP', '정지 사유 입력 화면 개발', '12-16', '12-24', D, '작업자가 태블릿에서 두 번 눌러 입력.', { done: '12-24' }],
      [4, 'DEVELOP', '일별 생산량 집계 개발', '12-21', '12-31', P, '교대 시간 기준으로 집계. 야간조 날짜 처리 확인 필요.', {}],
      [3, 'TEST', '시제품 통합 시험', '01-05', '01-08', W, '', { with: [1, 4] }]],
    KT: [
      [3, 'DEVELOP', '온도·누수 알림 기능 개발', '12-14', '12-23', D, '5분 안에 같은 알림은 한 번만 보냄.', {}],
      [1, 'DEVELOP', '통신실 현황 지도 화면 개발', '12-21', '12-28', P, '지도 위치 좌표를 아직 다 받지 못함. 3곳 중 2곳 반영.', { issue: '과천 통신실 좌표를 받지 못해 지도 화면 마무리가 늦어짐' }],
      [2, 'TEST', '시범 운영 데이터 확인', '12-29', '01-08', P, '매일 오전에 누락된 데이터가 있는지 확인.', {}]],
    '': [
      [0, 'OTHER', '1월 개발 인력 배정', '12-29', '12-31', P, '', {}],
      [4, 'TEST', '업무 협업 앱 사용 의견 정리', '12-28', '12-30', P, '팀원별 불편한 점을 모아 우선순위 정하기.', {}],
      [0, 'MEETING', '1월 개발 계획 회의', '01-04', '01-04', W, '', { t: '10:00-11:30', with: [1, 2, 3, 4] }]] },
  weekly: [
    ['가동률 화면은 12/15 설명회 전에 시연할 수 있게 만든다.', '이민준: 12/14까지 시제품 완성\n최현우: KT 알림 조건 정리'],
    ['같은 알림이 반복되면 5분에 한 번만 보낸다.', '최현우: 알림 기능 개발\n박서연: 정지 사유 목록 확인'],
    ['정지 사유 화면은 태블릿 기준으로 만든다.', '손정익: 교대 시간 기준 확인\n이민준: KT 통신실 좌표 요청'],
    ['지도 화면은 받은 2곳만 먼저 올리고 과천은 좌표를 받으면 추가한다.', '이민준: 서울지사에 좌표 다시 요청\n손정익: 야간조 날짜 처리 방법 정리']],
  daily: [['KT 알림 기능은 오늘 마무리하고 시범 장비에 연결한다.', '최현우: 알림 시험 결과 공유'], ['정지 사유 화면 개발을 마쳤다. 시험은 1월에 함께 한다.', '박서연: 화면 사용 방법 정리'], ['야간조 생산량은 근무를 시작한 날짜로 집계한다.', '손정익: 집계 기준 반영\n박서연: 시범 운영 데이터 첫 확인']] },
  6: { place: '본사 2층 소회의실', projects: {
    신한은행: [
      [1, 'ACCOUNTING', '12월 급여 이체 등록', '12-21', '12-22', D, '이체일 12/24. 신규 입사자 1명 계좌 확인 완료.', {}],
      [0, 'MEETING', '법인카드 한도 조정 상담', '12-16', '12-16', D, '영업팀 출장 증가로 한도 상향 신청.', { t: '11:00-11:40' }],
      [1, 'ACCOUNTING', '법인카드 한도 변경 서류 제출', '12-28', '12-30', P, '재무제표 사본과 신청서 제출.', {}]],
    '': [
      [2, 'HR', '연차 사용 현황 정리', '12-07', '12-11', D, '남은 연차가 5일 이상인 직원에게 안내함.', {}],
      [3, 'PURCHASE', '개발팀 노트북 3대 구매', '12-09', '12-18', D, '견적 3곳 비교 후 진행.', {}],
      [1, 'ACCOUNTING', '12월 세금계산서 발행 확인', '12-28', '12-31', P, '삼성전자, 두산에너빌리티 건 우선 확인.', {}],
      [0, 'APPROVAL', '포스코 연간 단가 계약서 검토', '12-23', '12-28', D, '지체상금 조항 수정 의견 전달.', {}],
      [2, 'HR', '신입사원 면접 일정 조율', '12-21', '12-23', P, '지원자 4명 중 1명이 날짜 변경을 요청함.', { issue: '지원자 1명의 일정 변경 요청으로 면접일 확정이 늦어짐' }],
      [2, 'HR', '신입사원 1차 면접', '01-07', '01-07', W, '솔루션개발 1팀장과 함께 진행.', { t: '13:00-17:00' }],
      [3, 'PURCHASE', '사무용품 정기 구매', '12-29', '12-30', P, '', {}],
      [3, 'OTHER', '소방 안전 점검 대응', '01-05', '01-05', W, '본사 전체. 점검 업체 방문 오전 10시.', { t: '10:00-12:00' }],
      [0, 'ACCOUNTING', '2026년 결산 자료 준비', '01-04', '01-15', W, '팀별 비용 증빙은 1/8까지 받기.', { with: [1] }]] },
  weekly: [
    ['남은 연차가 5일 이상인 직원에게 개별로 안내한다.', '박서연: 연차 현황 12/11까지 정리\n최현우: 노트북 견적 3곳 받기'],
    ['법인카드 한도는 상향하는 것으로 신청한다.', '이민준: 필요한 서류 확인\n최현우: 노트북 12/18까지 입고'],
    ['급여는 휴일을 피해 12/24에 이체한다.', '이민준: 12/22까지 이체 등록\n박서연: 면접 가능일 확인'],
    ['세금계산서는 12/31까지 모두 발행한다.\n결산 자료는 1월 첫 주부터 모은다.', '이민준: 미발행 건 팀별로 확인\n박서연: 면접 일정 확정해서 공유']],
  daily: [['면접은 지원자 1명과 날짜를 다시 맞춘 뒤 확정한다.', '박서연: 지원자 연락'], ['급여 이체가 정상 처리되었다.', '이민준: 이체 결과 확인서 보관'], ['세금계산서 미발행 건을 오늘 영업팀에 확인한다.', '이민준: 영업 1팀, 2팀 확인\n최현우: 사무용품 신청 마감']] },
  7: { place: '연구소 회의실', projects: {
    LG화학: [
      [1, 'TEST', '회수한 온습도 센서 원인 분석', '12-09', '12-16', D, '습기가 센서 안쪽에 맺혀 값이 높게 나옴. 덮개 구조 문제로 판단.', {}],
      [2, 'DEVELOP', '센서 덮개 구조 개선', '12-17', '12-31', P, '통기 막을 추가한 시제품 2종 제작 중.', { with: [1] }],
      [1, 'TEST', '개선품 항온항습 시험', '01-04', '01-15', W, '습도 95%에서 72시간.', {}]],
    한국항공우주산업: [
      [0, 'MEETING', '구조물 진동 시험 협의', '11-30', '11-30', D, '시험 항목과 합격 기준을 문서로 받음.', { t: '14:00-16:00', with: [3] }],
      [3, 'TEST', '진동 시험 1차', '12-14', '12-18', D, '시료 3개 중 1개에서 고정부 풀림이 생김.', {}],
      [3, 'TEST', '고정부 보강 후 재시험', '12-22', '12-24', P, '보강 부품 입고가 늦어 12/30에 진행 예정.', { issue: '보강 부품 입고가 늦어 재시험이 12/30로 밀림' }],
      [0, 'OTHER', '시험 결과 보고서 작성', '01-04', '01-08', W, '', { with: [3] }]],
    '': [
      [2, 'DEVELOP', '저전력 무선 센서 시제품 설계', '11-23', '12-11', D, '배터리 2년 사용 목표.', {}],
      [2, 'TEST', '무선 센서 통신 거리 시험', '01-06', '01-08', W, '', {}],
      [0, 'OTHER', '2027년 연구 과제 계획서 작성', '12-21', '12-30', P, '무선 센서, 센서 내구성 2개 과제.', {}],
      [1, 'PURCHASE', '시험 장비 교정 신청', '12-28', '12-29', P, '온습도 시험기와 진동 시험기. 교정 유효기간 1월 말.', {}]] },
  weekly: [
    ['LG화학 센서는 같은 습도에서 새 제품과 비교해 원인을 찾는다.', '이민준: 비교 시험 준비\n최현우: 진동 시험 지그 확인'],
    ['센서 이상은 습기가 원인으로 보인다. 덮개를 개선한다.', '박서연: 덮개 구조 개선안 2가지 작성\n최현우: 12/18까지 1차 시험 완료'],
    ['진동 시험은 고정부를 보강한 뒤 다시 한다.', '최현우: 보강 부품 주문\n김지우: 연구 과제 계획서 초안 작성'],
    ['재시험은 부품이 들어오는 12/30에 한다.\n덮개 시제품은 12/31까지 만든다.', '최현우: 고객사에 변경된 시험일 안내\n이민준: 시험 장비 교정 신청']],
  daily: [['보강 부품이 아직 안 와서 재시험을 미룬다.', '최현우: 입고 예정일 확인'], ['부품은 12/29 입고로 확인되었다.', '최현우: 12/30 시험 일정 고객사에 안내'], ['부품이 오늘 들어오면 바로 조립하고 내일 시험한다.', '최현우: 시료 조립\n박서연: 덮개 시제품 2종 중간 확인']] },
}
// 업체: [담당 직원(팀, 순번), 전화, 주소, 메모, 담당자들]
const companies = {
  삼성전자: [[1, 1], '경기도 수원시 영통구 삼성로 129', '출입 신청은 방문 이틀 전까지. 세금계산서는 매월 말일 발행.', [['정현우', '설비팀 과장'], ['김서윤', '구매팀 대리']]],
  현대자동차: [[1, 2], '서울시 서초구 헌릉로 12', '견적은 구매팀과 생산기술팀에 함께 보낼 것.', [['최은지', '생산기술팀 책임'], ['오세훈', '구매팀 매니저']]],
  LG화학: [[1, 3], '서울시 영등포구 여의대로 128', '정기 점검은 분기 첫 달.', [['장현우', '시설관리팀 책임']]],
  두산에너빌리티: [[2, 1], '경남 창원시 성산구 두산볼보로 22', '선금 30%, 검수 후 잔금 70%.', [['임수빈', '시험팀 차장'], ['강민재', '구매팀 과장']]],
  HD현대중공업: [[2, 2], '울산시 동구 방어진순환도로 1000', '현장 방문 시 안전교육 30분 필요.', [['최수빈', '도장부 기사']]],
  포스코: [[2, 0], '경북 포항시 남구 동해안로 6261', '소모품은 매월 셋째 주 납품.', [['박민석', '자재팀 과장']]],
  SK하이닉스: [[3, 1], '경기도 이천시 부발읍 경충대로 2091', '자료는 보안 메일로만 전달.', [['정지훈', '제조IT팀 책임'], ['한소희', '구매팀 선임']]],
  KT: [[3, 2], '경기도 성남시 분당구 불정로 90', '통신실 출입은 3일 전 신청.', [['조성민', '인프라운용팀 과장']]],
  신한은행: [[6, 1], '서울시 중구 세종대로9길 20', '주거래 은행. 급여 이체와 법인카드 담당.', [['김지훈', '기업금융 담당 대리']]],
  한국항공우주산업: [[7, 0], '경남 사천시 사남면 공단1로 78', '시험 성적서는 원본 우편 발송.', [['이하은', '구조시험팀 선임']]],
}

const full = value => (value < '02' ? '2027-' : '2026-') + value
const add = (day, days) => new Date(Date.parse(day) + days * 864e5).toISOString().slice(0, 10)
const utc = (day, time) => new Date(`${day}T${time}:00+09:00`).toISOString().slice(0, 19)
const short = day => `${+day.slice(5, 7)}/${+day.slice(8)}`
const weeks = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'], days = ['2026-12-23', '2026-12-24', '2026-12-29']
// 업무 자료 점검: 주말·휴일, 상태와 날짜가 어긋난 것을 넣기 전에 잡는다.
const items = [], problems = []
for (const [team, { projects }] of Object.entries(teams)) for (const [company, list] of Object.entries(projects)) for (const [who, category, title, from, to, status, notes, extra] of list) {
  const start = full(from), due = full(to), done = status === D ? full(extra.done ?? to) : null
  for (const day of [start, due]) if ([0, 6].includes(new Date(day).getUTCDay()) || ['2026-12-25', '2027-01-01'].includes(day)) problems.push(`${title} 쉬는 날 ${day}`)
  if (start > due || (status === D && done > TODAY) || (status === P && start > TODAY) || (status === W && start <= TODAY)) problems.push(`${title} 상태와 날짜`)
  items.push({ team: +team, who, category, title, company: company || null, start, due, status, notes: notes || null, ...extra, done })
}
if (problems.length) throw new Error(problems.join('\n'))

const db = await database()
try {
  await transaction(db, async tx => {
    const people = {}
    for (const row of await query(tx, 'SELECT id,team_id AS team,name,role FROM team_users WHERE is_active=1 AND team_id BETWEEN 1 AND 7 ORDER BY team_id,CASE WHEN role=\'LEAD\' THEN 0 ELSE 1 END,id'))
      (people[row.team] ??= []).push({ id: row.id, name: row.name.replace(/\s*\(.*\)+$/u, '') })
    const mine = JSON.stringify(items.map(item => ({ team: item.team, title: item.title })))
    // 지우는 것: 1~7번 팀·전체 공개의 [테스트] 업무, 이 스크립트가 넣었던 업무, 권한 시험이 남긴 업무 1건.
    const gone = `SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND ISNULL(w.team_id,w.company_team_id)<>8 AND (LEFT(w.title,5)=N'[테스트]' OR w.title=N'권한검증 팀업무'
      OR EXISTS (SELECT 1 FROM OPENJSON(@mine) WITH (team int,title nvarchar(200)) m WHERE m.team=w.team_id AND m.title=w.title))`
    await query(tx, `UPDATE team_work SET source_quote_id=NULL WHERE source_quote_id IN (${gone})`, { mine })
    const [removed] = await query(tx, `DELETE FROM team_work WHERE id IN (${gone}); SELECT @@ROWCOUNT AS work`, { mine })
    const [meetings] = await query(tx, `DELETE FROM team_meetings WHERE team_id BETWEEN 1 AND 7 AND (LEFT(agenda,5)=N'[테스트]' OR LEFT(agenda,6)=N'진행 업무 ' OR agenda LIKE N'%진행 상황'+CHAR(10)+CHAR(10)+N'진행 업무'+CHAR(10)+N'%'); SELECT @@ROWCOUNT AS meetings`)
    const [reports] = await query(tx, `DELETE FROM team_reports WHERE team_id BETWEEN 1 AND 7 AND (LEFT(accomplishments,5)=N'[테스트]' OR (week_start>='2026-11-30' AND week_start<='2026-12-21' AND LEFT(accomplishments,2)=N'- ')); SELECT @@ROWCOUNT AS reports`)
    await query(tx, `DELETE FROM team_notifications WHERE link LIKE 'work/%' AND NOT EXISTS (SELECT 1 FROM team_work w WHERE team_notifications.link='work/'+CAST(w.id AS varchar(12)));
      DELETE n FROM team_notifications n JOIN team_users u ON u.id=n.user_id WHERE n.kind='OVERDUE' AND u.team_id BETWEEN 1 AND 7`)

    const keys = {}
    for (const item of items) {
      const user = people[item.team][item.who], lead = people[item.team][0], [time, endTime] = item.t?.split('-') ?? []
      const created = utc(add(item.start < TODAY ? item.start : TODAY, item.start < TODAY ? -4 : -1), '10:20')
      const [row] = await query(tx, `INSERT INTO team_work (title,company,category,categories,start_date,due_date,notes,status,assignee_id,created_by,source_quote_id,completed_date,work_time,end_time,reminder_offsets,reminder_repeat,team_id,created_at,company_visible)
        OUTPUT INSERTED.id VALUES (@title,@company,@category,@category,@start,@due,@notes,@status,@user,@creator,@source,@done,@time,@endTime,@offsets,@repeat,@team,@created,0)`,
      { ...pick(item, ['title', 'company', 'category', 'start', 'due', 'notes', 'status', 'done', 'team']), user: user.id, creator: item.category === 'MEETING' ? lead.id : user.id, source: keys[item.src] ?? null, time: time ?? null, endTime: endTime ?? null, offsets: '[]', repeat: '없음', created })
      item.id = row.id; item.userId = user.id; item.name = user.name
      if (item.key) keys[item.key] = row.id
      for (const index of item.with ?? []) await query(tx, 'INSERT INTO team_work_collaborators(work_id,user_id,added_at) VALUES (@id,@user,@created)', { id: row.id, user: people[item.team][index].id, created })
      const log = (before, after, at) => query(tx, 'INSERT INTO team_work_history(work_id,actor_id,changed_at,changes) VALUES (@id,@user,@at,@changes)', { id: row.id, user: user.id, at, changes: JSON.stringify({ status: { before, after } }) })
      if (item.status !== W && !(item.t && item.status === D)) await log(W, P, utc(item.start, '09:10'))
      if (item.status === D) await log(item.t ? W : P, D, utc(item.done, item.t ? endTime : '17:20'))
    }

    let met = 0, reported = 0
    for (const [key, team] of Object.entries(teams)) {
      const id = +key, group = people[id], own = items.filter(item => item.team === id)
      const known = (item, day) => item.start <= add(day, 4) && (!item.done || item.done >= day)
      const save = async (kind, day, [decisions, followups], author) => {
        const last = kind === 'weekly' ? add(day, 4) : day
        const now = own.filter(item => item.start <= last && (item.done ? item.done >= day : true) && known(item, day))
        // 그 주에 진행 업무가 없으면 다음 주에 시작하는 업무를 준비 안건으로 삼는다.
        const list = now.length ? now : own.filter(item => item.start > last && item.start <= add(day, 14))
        const names = [...new Set(list.map(item => item.company).filter(Boolean))]
        const agenda = `${names.length ? names.slice(0, 3).join(', ') + ' 진행 상황' : '팀 업무 진행 상황'}\n\n진행 업무\n` + list.map(item => `- ${item.company ? item.company + ' ' : ''}${item.title} (${item.name}, ${item.due < day ? '마감 지남 ' : '~'}${short(item.due)})`).join('\n')
        await query(tx, `IF NOT EXISTS (SELECT 1 FROM team_meetings WHERE team_id=@id AND meeting_date=@day AND kind=@kind)
          INSERT INTO team_meetings (team_id,meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,meeting_time,place,attendee_ids) VALUES (@id,@day,@kind,@author,@agenda,@decisions,@followups,@works,'APPROVED',@time,@place,@people)`,
        { id, day, kind, author: author.id, agenda, decisions: '결정 사항\n' + bullets(decisions), followups: '할 일\n' + bullets(followups), works: JSON.stringify(list.map(item => item.id)), time: kind === 'weekly' ? '10:00' : '09:00', place: team.place, people: JSON.stringify(group.map(user => user.id)) }); met++
      }
      for (const [index, day] of weeks.entries()) await save('weekly', day, team.weekly[index], group[0])
      for (const [index, day] of days.entries()) await save('daily', day, team.daily[index], group[index + 1])

      for (const week of ['2026-11-30', ...weeks.slice(0, 3)]) {
        const end = add(week, 6), next = add(week, 7), nextEnd = add(week, 13), brief = item => ({ id: item.id, title: item.title, startDate: item.start, dueDate: item.due, status: item.status })
        const soon = (list, until, from) => list.filter(item => item.start <= until && (!item.done || item.done >= from))
        const parts = list => ({ completed: list.filter(item => item.done && item.done >= week && item.done <= end), ongoing: list.filter(item => item.start <= end && (!item.done || item.done > end)),
          upcoming: soon(list, nextEnd, next).length ? soon(list, nextEnd, next) : soon(list, add(nextEnd, 14), next) })
        const write = async (kind, user, list) => {
          const { completed, ongoing, upcoming } = parts(list), label = item => `${item.company ? item.company + ' ' : ''}${item.title}${kind === 'team' ? ` (${item.name})` : ''}`
          const done = [...completed.map(item => `- ${label(item)} (완료)`), ...ongoing.map(item => `- ${label(item)} (진행 중, ~${short(item.due)})`)].join('\n') || upcoming.slice(0, 2).map(item => `- ${label(item)} 준비`).join('\n') || '- 진행 업무 자료 정리'
          const plan = upcoming.map(item => `- ${label(item)} (~${short(item.due)})`).join('\n') || '- 다음 업무 일정 확인'
          const issues = ongoing.filter(item => item.issue && item.due <= end).map(item => `- ${label(item)}: ${item.issue}`).join('\n')
          const friday = week === '2026-12-21' ? '2026-12-24' : add(week, 4)
          await query(tx, `IF NOT EXISTS (SELECT 1 FROM team_reports WHERE team_id=@id AND week_start=@week AND user_id=@user AND kind=@kind)
            INSERT INTO team_reports (week_start,user_id,kind,accomplishments,issues,next_plan,snapshot,submitted_at,team_id) VALUES (@week,@user,@kind,@done,@issues,@plan,@snapshot,@submitted,@id)`,
          { id, week, user: user.id, kind, done, issues, plan, submitted: utc(friday, kind === 'team' ? '17:50' : '17:' + String(10 + user.id % 30).padStart(2, '0')),
            snapshot: kind === 'personal' ? JSON.stringify({ completed: completed.map(brief), upcoming: upcoming.map(brief) }) : null }); reported++
        }
        for (const user of group) await write('personal', user, own.filter(item => item.userId === user.id || item.with?.some(index => group[index] === user)))
        await write('team', group[0], own)
      }
    }

    // 업체: 업무가 하나도 없는 자동 등록 업체는 지우고, 남은 업체의 연락처를 맞춘다(전화·메일은 실제가 아닌 번호).
    const [dropped] = await query(tx, `DELETE FROM companies WHERE notes=N'[테스트] 화면 확인용으로 넣은 연락처입니다.' AND NOT EXISTS (SELECT 1 FROM team_work w WHERE w.company=companies.name); SELECT @@ROWCOUNT AS companies`)
    let number = 10
    for (const [name, [[team, who], address, notes, contacts]] of Object.entries(companies)) {
      const no = String(++number), user = people[team][who].id
      const [row] = await query(tx, `UPDATE companies SET phone=@phone,address=@address,notes=@notes,version=1,created_by=@user,updated_by=@user,created_at=@at,updated_at=@at WHERE name=@name;
        IF @@ROWCOUNT=0 INSERT INTO companies(name,phone,address,notes,created_by,updated_by,created_at,updated_at) VALUES (@name,@phone,@address,@notes,@user,@user,@at,@at);
        SELECT id FROM companies WHERE name=@name`, { name, phone: `02-0000-10${no}`, address, notes, user, at: utc('2026-11-06', '11:00') })
      await query(tx, 'DELETE FROM company_contacts WHERE company_id=@id', { id: row.id })
      for (const [index, [person, role]] of contacts.entries()) await query(tx, `INSERT INTO company_contacts(company_id,sort_order,name,role,phone,email) VALUES (@id,@index,@person,@role,@phone,@email)`,
        { id: row.id, index, person, role, phone: `010-0000-${no}0${index + 1}`, email: `contact${no}${index + 1}@example.com` })
    }
    console.log(JSON.stringify({ ...removed, ...meetings, ...reports, dropped: dropped.companies, addedWork: items.length, meetingsAdded: met, reportsAdded: reported }))
    if (DRY) throw new Error('DRY')
  })
} catch (error) {
  if (error.message !== 'DRY') throw error
  console.log('확인만 하고 되돌렸습니다.')
} finally {
  await db.close()
}

function bullets(text) { return text.split('\n').map(line => '- ' + line).join('\n') }
function pick(source, names) { return Object.fromEntries(names.map(name => [name, source[name] ?? null])) }
