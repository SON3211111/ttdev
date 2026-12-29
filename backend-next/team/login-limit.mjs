import { ApiError } from '../lib/validation.mjs'

// 로그인 실패 제한(2026-12-11 개정). 성공한 로그인은 세지 않고, 성공하면 그 주소·계정의 실패 기록을 지운다.
// 예전에는 계정마다 모든 시도를 세어, 남이 틀린 비밀번호를 시간당 30번 보내면 그 사람이 계속 로그인하지 못했다.
// - 주소: 1분에 실패 30번. 한 PC에서 여러 계정을 돌아가며 맞혀 보는 것을 막는다.
// - 계정+주소: 1분에 실패 8번, 1시간에 30번. 같은 곳에서 한 계정을 계속 맞혀 보는 것을 막는다.
// - 계정 전체: 1시간에 실패 100번을 넘으면(여러 주소에서 노리는 경우) 그 계정에 실패한 적이 있는 주소만 막는다.
//   실패한 적 없는 주소에서 오는 본인은 계속 로그인할 수 있다.
// 시도는 check를 통과하는 순간 실패로 미리 센다(비밀번호 확인 전). 그래야 한꺼번에 수백 개를 동시에 보내도
// 모두 0으로 보고 통과하지 못한다. 로그인에 성공하면 succeed가 그 한 번을 돌려준다.
// 막힌 곳은 그 창이 끝나면 다시 시도할 수 있다. 기록은 5만 개까지만 두고, 넘으면 오래된 것부터 지운다.
const MAX_ENTRIES = 50_000
const RULES = [
  { key: (account, ip) => ip === 'direct' ? null : 'ip:' + ip, limit: 30, window: 60_000 },
  { key: (account, ip) => 'am:' + account + '|' + ip, limit: 8, window: 60_000 },
  { key: (account, ip) => 'ah:' + account + '|' + ip, limit: 30, window: 3_600_000 },
]
const GLOBAL = { key: account => 'g:' + account, limit: 100, window: 3_600_000 }

export function loginLimiter() {
  const windows = new Map()
  let sweepAt = 0
  const live = (key, now) => {
    const entry = windows.get(key)
    return entry && now < entry.resetAt ? entry.count : 0
  }
  function sweep(now, force = false) {
    if (!force && now < sweepAt) return
    for (const [key, entry] of windows) if (now >= entry.resetAt) windows.delete(key)
    sweepAt = now + 60_000
    if (windows.size > MAX_ENTRIES) {
      let extra = windows.size - Math.floor(MAX_ENTRIES * 0.9)
      for (const key of windows.keys()) { if (extra-- <= 0) break; windows.delete(key) }
    }
  }
  function bump(key, window, now) {
    const entry = windows.get(key)
    if (entry && now < entry.resetAt) entry.count += 1
    else windows.set(key, { count: 1, resetAt: now + window })
  }
  return {
    // 비밀번호를 확인하기 전에 부른다. 막히면 기록하지 않고, 통과하면 이 시도를 실패로 미리 센다.
    check(account, ip = 'direct', now = Date.now()) {
      sweep(now, windows.size > MAX_ENTRIES)
      const blocked = RULES.some(rule => { const key = rule.key(account, ip); return key && live(key, now) >= rule.limit })
        || (live(GLOBAL.key(account), now) >= GLOBAL.limit && live('ah:' + account + '|' + ip, now) > 0)
      if (blocked) throw new ApiError(429, 'LOGIN_RATE_LIMIT', '로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.')
      for (const rule of [...RULES, GLOBAL]) { const key = rule.key(account, ip); if (key) bump(key, rule.window, now) }
    },
    // 로그인 성공: 미리 센 한 번을 돌려주고, 그 주소·계정의 실패 기록을 지운다.
    succeed(account, ip = 'direct') {
      for (const key of [RULES[0].key(account, ip), GLOBAL.key(account)]) {
        const entry = key && windows.get(key)
        if (entry && entry.count > 0) entry.count -= 1
      }
      windows.delete('am:' + account + '|' + ip)
      windows.delete('ah:' + account + '|' + ip)
    },
    // 지금 로그인이 막힌 계정과 풀리는 시각(시스템관리 화면). 주소만 막힌 것은 어느 계정인지 몰라 넣지 않는다.
    locked(now = Date.now()) {
      const accounts = new Map()
      const add = (account, until) => accounts.set(account, Math.max(until, accounts.get(account) ?? 0))
      for (const [key, entry] of windows) {
        if (now >= entry.resetAt) continue
        const kind = key.slice(0, 2), account = key.slice(3).split('|')[0]
        if (kind === 'am' && entry.count >= RULES[1].limit || kind === 'ah' && entry.count >= RULES[2].limit) add(account, entry.resetAt)
        else if (key.startsWith('g:') && entry.count >= GLOBAL.limit) add(key.slice(2), entry.resetAt)
      }
      return accounts
    },
    // 관리자가 잠금을 풀거나 비밀번호를 재설정했을 때: 그 계정의 실패 기록을 모두 지운다.
    unlock(account) {
      for (const key of windows.keys()) if (key === GLOBAL.key(account) || /^a[mh]:/.test(key) && key.slice(3).split('|')[0] === account) windows.delete(key)
    },
  }
}

// 운영에서는 Caddy가 X-Forwarded-For를 접속한 주소 하나로 새로 채운다(밖에서 보낸 값은 믿지 않음).
// 프록시를 여러 단 거치면 마지막 값이 가장 가까운 프록시가 본 주소다. 헤더가 없으면(개발 서버·평가 스크립트)
// 주소를 모르므로 주소 제한은 건너뛰고 계정 제한만 쓴다. 운영 백엔드는 Caddy를 거쳐서만 닿는다(포트 미공개).
// TEAM_CLIENT_ADDRESS=shared(운영 기본, 2026-12-14): Windows Docker Desktop은 접속한 기기 주소를 넘기지 않아
// Caddy에는 모든 직원이 Docker 게이트웨이(172.19.0.1) 하나로 보인다(운영에서 확인). 이때 주소 제한을 쓰면 회사 전체가
// 1분 실패 30번을 함께 쓰게 되어, 남이 틀린 만큼 맞는 비밀번호도 막힌다. 그래서 주소를 모르는 것으로 보고 계정 제한만 쓴다.
// 실제 주소가 보이는 서버(리눅스 호스트 등)로 옮기면 forwarded로 바꾼다.
export function clientAddress(request, env = process.env) {
  if (String(env.TEAM_CLIENT_ADDRESS ?? '').trim().toLowerCase() === 'shared') return 'direct'
  const forwarded = request.headers.get('x-forwarded-for')
  const last = forwarded?.split(',').at(-1)?.trim()
  return last || 'direct'
}
