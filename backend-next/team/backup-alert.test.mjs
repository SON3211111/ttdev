import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('an administrator receives a deduplicated notice for the recorded backup failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ttech-backup-alert-'))
  try {
    const { backupFailureNotice } = await import('./backup-alert.mjs')
    const now = Date.parse('2026-12-11T02:00:00Z')
    assert.equal(await backupFailureNotice(dir, { id: 5, isAdmin: true }, now), undefined)
    await writeFile(join(dir, 'last-failure.txt'), '2026-12-11-023000\n')
    assert.equal(await backupFailureNotice(dir, { id: 6, isAdmin: false }, now), undefined)
    const notice = await backupFailureNotice(dir, { id: 5, isAdmin: true }, now)
    assert.equal(notice.userId, 5)
    assert.equal(notice.kind, 'BACKUP_FAILED')
    assert.equal(notice.key, 'backup-failed:2026-12-11-023000')
    assert.equal(await backupFailureNotice(dir, { id: 5, isAdmin: true }, now + 31 * 86400000), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an administrator is told when no backup has succeeded for more than 26 hours', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ttech-backup-stale-'))
  try {
    const { backupStaleNotice } = await import('./backup-alert.mjs')
    const admin = { id: 5, isAdmin: true }
    const lastSuccess = Date.parse('2026-12-12T12:30:00+09:00')
    const hour = 3600000
    // 기록이 없으면(이 기능 전이거나 개발 환경) 알리지 않는다.
    assert.equal(await backupStaleNotice(dir, admin, lastSuccess + 48 * hour, 7200), undefined)
    await writeFile(join(dir, 'last-success.txt'), '2026-12-12-123000\n')
    assert.equal(await backupStaleNotice(dir, admin, lastSuccess + 25 * hour, 7200), undefined)
    assert.equal(await backupStaleNotice(dir, { id: 6, isAdmin: false }, lastSuccess + 48 * hour, 7200), undefined)
    // 서버가 막 켜졌으면 백업 서비스가 놓친 백업을 하는 동안 기다린다.
    assert.equal(await backupStaleNotice(dir, admin, lastSuccess + 48 * hour, 60), undefined)
    const notice = await backupStaleNotice(dir, admin, lastSuccess + 48 * hour, 7200)
    assert.equal(notice.kind, 'BACKUP_STALE')
    assert.equal(notice.key, 'backup-stale:2026-12-12-123000')
    assert.equal(notice.title, '최근 백업이 없어요')
    assert.equal(notice.body, '마지막 백업: 12월 12일 12:30 · 운영 PC가 켜져 있는지 확인해 주세요.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
