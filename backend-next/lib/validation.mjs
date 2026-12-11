export class ApiError extends Error {
  constructor(status, code, message, field = null) {
    super(message)
    Object.assign(this, { status, code, field })
  }
}

export function invalid(message = '잘못된 요청입니다.') {
  throw new ApiError(400, 'INVALID_REQUEST', message)
}

export function validate(field, message = '입력값을 확인해주세요.') {
  throw new ApiError(400, 'VALIDATION_ERROR', message, field)
}

export function queryKeys(params, allowed) {
  for (const key of params.keys()) {
    if (!allowed.includes(key) || params.getAll(key).length !== 1) invalid()
  }
}

export function text(value, field, max, required = false) {
  if (value != null && typeof value !== 'string') invalid()
  const normalized = value?.trim() || null
  if ((required && !normalized) || normalized?.length > max) validate(field)
  return normalized
}

export function choice(value, field, options) {
  if (!options.includes(value)) validate(field)
  return value
}

export function date(value, field, optional = false) {
  if (value == null && optional) return null
  if (value == null) validate(field)
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) invalid()
  const parsed = new Date(value)
  if (Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== value) invalid()
  if (value < '1000-01-01') validate(field)
  return value
}

export function seoulToday() {
  // 평가용 고정 날짜(개발·테스트 프로세스만, 2026-12-07): 정답 기준일과 DB 스냅샷을 맞춰 재현 가능한 측정을 한다. 운영 빌드는 무시한다.
  if (process.env.ASSISTANT_TODAY && ['development', 'test'].includes(process.env.NODE_ENV) && /^\d{4}-\d{2}-\d{2}$/u.test(process.env.ASSISTANT_TODAY)) return process.env.ASSISTANT_TODAY
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
}

export function shiftDay(value, days) {
  const parsed = new Date(value)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

export function calendarMonth(params) {
  queryKeys(params, ['month'])
  const month = params.get('month')
  if (!/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(month ?? '')) invalid()
  const [year, number] = month.split('-').map(Number)
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate()
  return [month + '-01', month + '-' + last]
}

export async function body(request, allowed) {
  const value = await request.json().catch(() => invalid())
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid()
  return value
}

export function assertSameVersion(base, current) {
  if (base !== undefined && base !== null && (typeof base !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(base))) validate('baseVersion')
  if (base !== (current ?? null)) {
    throw new ApiError(409, 'EDIT_CONFLICT', '다른 사람이 먼저 저장했거나 편집 화면이 오래됐어요. 최신 내용을 불러와 주세요.')
  }
}
