import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function backupFailureNotice(dir, user, now = Date.now()) {
  if (!dir || !user.isAdmin) return
  const stamp = (await readFile(join(dir, 'last-failure.txt'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') console.error('[backup-alert] 백업 상태 읽기 실패', error.code)
    return ''
  })).trim()
  const match = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp)
  if (!match) return
  const [, day, hour, minute, second] = match
  const time = `${hour}:${minute}:${second}`
  const failedAt = Date.parse(`${day}T${time}+09:00`)
  if (!Number.isFinite(failedAt) || now - failedAt >= 30 * 86400000) return
  return { userId: user.id, kind: 'BACKUP_FAILED', key: `backup-failed:${stamp}`,
    title: '운영 DB 백업에 실패했어요', body: `${day} ${time} (서울) · 운영 PC의 백업 로그를 확인해 주세요.` }
}
