import { ApiError } from '../lib/validation.mjs'

// 로그인 시도 제한. 회사 전체 합계로 막으면 한 사람이 분당 몇십 번만 보내도 전 직원 로그인이 멈추므로,
// 접속 주소(IP)와 계정마다 따로 센다.
// - 주소: 1분에 30번. 한 PC에서 여러 계정을 돌아가며 맞혀 보는 것을 막는다.
// - 계정: 1분에 8번, 1시간에 30번. 여러 주소에서 한 계정을 노려도 하루 720번을 넘지 못한다.
// 막힌 사람은 그 창이 끝나면 다시 시도할 수 있다(영구 잠금은 남이 일부러 잠글 수 있어 두지 않는다).
const RULES = [
  { key: (account, ip) => ip === 'direct' ? null : 'ip:' + ip, limit: 30, window: 60_000 },
  { key: account => 'm:' + account, limit: 8, window: 60_000 },
  { key: account => 'h:' + account, limit: 30, window: 3_600_000 },
]

export function loginLimiter() {
  const windows = new Map()
  let sweepAt = 0

  return (account, ip = 'direct', now = Date.now()) => {
    if (now >= sweepAt) {
      for (const [key, entry] of windows) if (now >= entry.resetAt) windows.delete(key)
      sweepAt = now + 60_000
    }
    const entries = RULES.flatMap(rule => {
      const key = rule.key(account, ip)
      if (!key) return []
      let entry = windows.get(key)
      if (!entry || now >= entry.resetAt) {
        entry = { count: 0, resetAt: now + rule.window }
        windows.set(key, entry)
      }
      return [{ entry, limit: rule.limit }]
    })
    if (entries.some(({ entry, limit }) => entry.count >= limit)) {
      throw new ApiError(429, 'LOGIN_RATE_LIMIT', '로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.')
    }
    for (const { entry } of entries) entry.count += 1
  }
}

// 운영에서는 Caddy가 X-Forwarded-For를 접속한 주소 하나로 새로 채운다(밖에서 보낸 값은 믿지 않음).
// 프록시를 여러 단 거치면 마지막 값이 가장 가까운 프록시가 본 주소다. 헤더가 없으면(개발 서버·평가 스크립트)
// 주소를 모르므로 주소 제한은 건너뛰고 계정 제한만 쓴다. 운영 백엔드는 Caddy를 거쳐서만 닿는다(포트 미공개).
export function clientAddress(request) {
  const forwarded = request.headers.get('x-forwarded-for')
  const last = forwarded?.split(',').at(-1)?.trim()
  return last || 'direct'
}
