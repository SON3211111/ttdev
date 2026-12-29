import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// 백업 알림(회사 관리자만). deploy/db-backup.sh가 알림 폴더에 남긴 시각(서울, YYYY-MM-DD-HHMMSS)을 읽는다.
// - last-failure.txt: 백업·검증·복사 실패. 30일 동안 한 번 알린다.
// - last-success.txt: 마지막 성공(2026-12-15). 26시간 넘게 새 성공이 없으면 알린다.
//   (알림 제목 '최근 백업이 없어요') PC가 꺼져 백업이 아예 돌지 않은 경우는 실패 기록이 남지 않아서, 이것으로 잡는다.
//   백업 서비스는 켜질 때 놓친 백업을 바로 하므로, 서버가 켜진 지 30분이 지난 뒤에만 본다(아침에 켜자마자 잘못 알리지 않게).
const STALE_AFTER = 26 * 3600000
const STARTUP_GRACE_SECONDS = 1800

async function readStamp(dir, name) {
  const stamp = (await readFile(join(dir, name), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') console.error('[backup-alert] 백업 상태 읽기 실패', error.code)
    return ''
  })).trim()
  const match = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp)
  if (!match) return
  const [, day, hour, minute, second] = match
  const time = `${hour}:${minute}:${second}`
  const at = Date.parse(`${day}T${time}+09:00`)
  if (!Number.isFinite(at)) return
  return { stamp, day, time, at }
}

// 시스템관리 화면의 백업 상태. state: off(백업 폴더 없음, 개발 서버), none(기록 없음), failed(마지막 시도 실패), stale(26시간 넘게 성공 없음), ok
export async function backupStatus(dir, now = Date.now()) {
  if (!dir) return { state: 'off', lastSuccessAt: null, lastFailureAt: null }
  const [success, failure] = await Promise.all([readStamp(dir, 'last-success.txt'), readStamp(dir, 'last-failure.txt')])
  const state = !success && !failure ? 'none' : failure && failure.at > (success?.at ?? 0) ? 'failed' : now - success.at >= STALE_AFTER ? 'stale' : 'ok'
  const iso = stamp => stamp ? new Date(stamp.at).toISOString() : null
  return { state, lastSuccessAt: iso(success), lastFailureAt: iso(failure) }
}

export async function backupFailureNotice(dir, user, now = Date.now()) {
  if (!dir || !user.isAdmin) return
  const failure = await readStamp(dir, 'last-failure.txt')
  if (!failure || now - failure.at >= 30 * 86400000) return
  return { userId: user.id, kind: 'BACKUP_FAILED', key: `backup-failed:${failure.stamp}`,
    title: '운영 DB 백업에 실패했어요', body: `${failure.day} ${failure.time} (서울) · 운영 PC의 백업 로그를 확인해 주세요.` }
}

export async function backupStaleNotice(dir, user, now = Date.now(), uptimeSeconds = process.uptime()) {
  if (!dir || !user.isAdmin || uptimeSeconds < STARTUP_GRACE_SECONDS) return
  const success = await readStamp(dir, 'last-success.txt')
  if (!success || now - success.at < STALE_AFTER) return
  const [, month, date] = success.day.split('-').map(Number)
  return { userId: user.id, kind: 'BACKUP_STALE', key: `backup-stale:${success.stamp}`,
    title: '최근 백업이 없어요', body: `마지막 백업: ${month}월 ${date}일 ${success.time.slice(0, 5)} · 운영 PC가 켜져 있는지 확인해 주세요.` }
}
