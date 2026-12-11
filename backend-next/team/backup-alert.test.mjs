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
