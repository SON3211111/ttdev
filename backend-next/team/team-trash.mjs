// 업무 휴지통(2026-12-22 사용자 결정): 업무를 지우면 deleted_at만 채워 휴지통으로 보낸다.
// 휴지통은 그 업무의 주담당자만 보고, 복원하거나 바로 영구 삭제한다. 지운 지 30일이 지나면 서버가 완전히 지운다.
// 휴지통에 있는 동안 멤버·변경 이력·첨부·메모·회의록 연결·견적→납품 연결은 그대로 남아, 복원하면 모두 돌아온다.
import { query } from '../db/db.mjs'
import { ApiError } from '../lib/validation.mjs'
import { calendarTransaction } from './calendar-events.mjs'
import { readWork } from './team-work.mjs'

export const TRASH_DAYS = 30
let lastPurge = 0

// 30일 지난 휴지통 업무를 완전히 지운다. 멤버·이력·첨부는 표의 지우기 연쇄로 함께 지워진다.
// 그 견적에서 이어진 납품 업무는 남기고 연결만 끊는다(예전 바로 삭제와 같음). 1분에 한 번만 돈다.
export async function purgeExpiredWork(db, now = Date.now()) {
  if (now - lastPurge < 60_000) return 0
  lastPurge = now
  const rows = await query(db, `SELECT TOP (200) id FROM team_work WHERE deleted_at < DATEADD(day,-${TRASH_DAYS},SYSUTCDATETIME())`)
  if (!rows.length) return 0
  await purge(db, rows.map(row => row.id))
  return rows.length
}

async function purge(db, ids) {
  await query(db, `DECLARE @gone TABLE (id int PRIMARY KEY);
    INSERT INTO @gone SELECT CAST(value AS int) FROM OPENJSON(@ids);
    UPDATE team_work SET source_quote_id=NULL WHERE source_quote_id IN (SELECT id FROM @gone);
    DELETE FROM team_work WHERE id IN (SELECT id FROM @gone) AND deleted_at IS NOT NULL;`, { ids: JSON.stringify(ids) })
}

function trashId(value) {
  if (!/^\d+$/.test(String(value)) || +value < 1 || +value > 2147483647) throw new ApiError(400, 'INVALID_REQUEST', '잘못된 요청입니다.')
  return +value
}

const scopeOf = row => row.ownerId ? { owner: row.ownerId } : row.companyVisible ? { company: true } : { team: row.teamId }

async function mine(db, user, id, lock = false) {
  const [row] = await query(db, `SELECT w.id,w.personal_owner_id AS ownerId,w.team_id AS teamId,w.company_visible AS companyVisible
    FROM team_work w ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE w.id=@id AND w.deleted_at IS NOT NULL AND w.assignee_id=@userId`, { id, userId: user.id })
  if (!row) throw new ApiError(404, 'WORK_NOT_FOUND', '휴지통에서 이 업무를 찾을 수 없습니다.')
  return row
}

export async function teamTrash(db, request, path, user) {
  await purgeExpiredWork(db)
  if (request.method === 'GET' && !path.length) {
    const rows = await query(db, `SELECT w.id,w.title,w.company,w.status,CONVERT(char(10),w.start_date,23) AS startDate,CONVERT(char(10),w.due_date,23) AS dueDate,
        CASE WHEN w.personal_owner_id IS NOT NULL THEN 'personal' WHEN w.company_visible=1 THEN 'company' ELSE 'team' END AS space,
        t.name AS teamName,w.deleted_at AS deletedAt,d.name AS deletedByName,DATEADD(day,${TRASH_DAYS},w.deleted_at) AS purgeAt,
        (SELECT COUNT(*) FROM team_work_files f WHERE f.work_id=w.id) AS fileCount
      FROM team_work w LEFT JOIN teams t ON t.id=w.team_id LEFT JOIN team_users d ON d.id=w.deleted_by
      WHERE w.assignee_id=@userId AND w.deleted_at IS NOT NULL ORDER BY w.deleted_at DESC,w.id DESC`, { userId: user.id })
    return Response.json(rows)
  }
  // 복원: 주담당자만. 원래 있던 공간(팀·개인·전사 공개)으로 돌아가고 캘린더·칸반에 바로 알린다.
  if (request.method === 'POST' && path.length === 2 && path[1] === 'restore') {
    const id = trashId(path[0])
    return calendarTransaction(db, async (tx, changed) => {
      const row = await mine(tx, user, id, true)
      await query(tx, 'UPDATE team_work SET deleted_at=NULL,deleted_by=NULL,edit_version=NEWID() WHERE id=@id', { id })
      const scope = scopeOf(row)
      const [saved] = await readWork(tx, 'w.id=@id', { id }, false, scope)
      await query(tx, 'INSERT INTO team_work_history(work_id,actor_id,changes) VALUES (@id,@actor,@changes)',
        { id, actor: user.id, changes: JSON.stringify({ trash: { before: '휴지통', after: '업무 목록' } }) })
      changed(scope, saved)
      return Response.json({ ...saved, space: row.ownerId ? 'personal' : row.companyVisible ? 'company' : 'team' })
    })
  }
  // 영구 삭제: 주담당자만, 휴지통에 있는 업무만.
  if (request.method === 'DELETE' && path.length === 1) {
    const id = trashId(path[0])
    await mine(db, user, id)
    await purge(db, [id])
    return new Response(null, { status: 204 })
  }
}
