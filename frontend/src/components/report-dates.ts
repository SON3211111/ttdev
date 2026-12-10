// 회의·보고서 화면의 날짜 계산(YYYY-MM-DD 문자열, UTC 기준으로 더하고 뺌)과 한국어 날짜 표시입니다.
const weekdays = ['일', '월', '화', '수', '목', '금', '토']

export function shiftDay(date: string, days: number) {
  const value = new Date(date + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function koreanDay(date: string, withWeekday = true) {
  const value = new Date(date + 'T00:00:00Z')
  return `${value.getUTCFullYear()}년 ${value.getUTCMonth() + 1}월 ${value.getUTCDate()}일${withWeekday ? ` (${weekdays[value.getUTCDay()]})` : ''}`
}
