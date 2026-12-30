import { query } from '../db/db.mjs'
import { body, seoulToday, shiftDay, validate } from '../lib/validation.mjs'
import { backupFailureNotice, backupStaleNotice } from './backup-alert.mjs'

// 알림 센터(2026-12-11). 저장 알림은 일이 생길 때(업무 배정·변경, 회의 결재 요청·완료 — 결재는 2026-12-11 폐지, 예전 알림만 남음) 한 줄씩 남기고,
// 업무 알림·지연 요약·주간보고 미제출은 조회할 때 그날 한 번만 만든다(dedupe_key). 30일이 지난 알림은 지운다.
// 링크는 앱 주소의 # 뒤(work/12, team-reports?kind=daily&date=...)를 담는다.
const offsets = { '90일 전': 90, '30일 전': 30, '7일 전': 7, '3일 전': 3, '1일 전': 1, '당일': 0 }
export const statusText = { WAITING: '대기', IN_PROGRESS: '진행 중', DONE: '완료' }
export const shortName = name => String(name ?? '').replace(/\s*\(.*\)$/u, '')

// items: { userId, kind, title, body, link, actorId?, key? }. 자기 행동은 자기에게 알리지 않는다.
export async function notify(db, items) {
  for (const item of items) {
    if (!item.userId || item.userId === item.actorId) continue
    const values = { userId: item.userId, kind: item.kind, title: item.title.slice(0, 200), body: (item.body ?? '').slice(0, 300),
      link: item.link ?? '', actorId: item.actorId ?? null, key: item.key ?? null }
    // 같은 사람이 탭 두 개로 동시에 열면 그날 몫을 두 번 만들 수 있다. 고유 색인이 막으면(2601·2627) 이미 있는 것이므로 넘어간다.
    try {
      await query(db, `IF @key IS NULL OR NOT EXISTS (SELECT 1 FROM team_notifications WHERE user_id=@userId AND dedupe_key=@key)
        INSERT INTO team_notifications (user_id,kind,title,body,link,actor_id,dedupe_key) VALUES (@userId,@kind,@title,@body,@link,@actorId,@key)`, values)
    } catch (error) {
      if (![2601, 2627].includes(error?.number ?? error?.originalError?.info?.number)) throw error
    }
  }
}

// 팀원 업무 수정·삭제 권한자가 남의 업무를 휴지통으로 옮겼을 때 담당자에게 알린다. 담당자는 자기 휴지통에서 되살릴 수 있다.
export const notifyTrashed = (db, actor, work) => notify(db, [{ userId: work.assigneeId, actorId: actor.id, kind: 'CHANGED', link: `work/${work.id}`,
  title: `${shortName(actor.name)}님이 내 업무를 휴지통으로 옮겼어요`, body: `${work.title} · 휴지통에서 30일 안에 되살릴 수 있어요` }])

// 업무를 다른 사람에게 맡겼거나, 남의 업무의 날짜·상태를 바꿨을 때(team-work.mjs).
export async function notifyWork(db, actor, before, after) {
  const link = `work/${after.id}`
  // 협업자로 새로 들어간 사람에게 알린다(2026-12-21).
  const added = (after.collaborators ?? []).filter(person => !(before?.collaborators ?? []).some(old => old.id === person.id))
  if (added.length) {
    await notify(db, added.map(person => ({ userId: person.id, actorId: actor.id, kind: 'COLLAB', link,
      title: `${shortName(actor.name)}님이 업무 멤버로 넣었어요`, body: `${after.title} · 마감 ${after.dueDate}` })))
  }
  // 남이 담당자를 바꾸면 전 담당자에게도 알린다(본인이 넘긴 것은 notify가 거른다).
  if (before && before.assigneeId !== after.assigneeId) {
    await notify(db, [{ userId: before.assigneeId, actorId: actor.id, kind: 'CHANGED', link,
      title: `${shortName(actor.name)}님이 내 업무의 담당자를 바꿨어요`, body: `${after.title} · ${shortName(before.assigneeName)} → ${shortName(after.assigneeName)}` }])
  }
  if (after.assigneeId !== actor.id && (!before || before.assigneeId !== after.assigneeId)) {
    return notify(db, [{ userId: after.assigneeId, actorId: actor.id, kind: 'ASSIGNED', link,
      title: `${shortName(actor.name)}님이 업무를 맡겼어요`, body: `${after.title} · 마감 ${after.dueDate}` }])
  }
  if (!before || after.assigneeId === actor.id) return
  const parts = []
  if (before.status !== after.status) parts.push(`상태 ${statusText[before.status]} → ${statusText[after.status]}`)
  if (before.dueDate !== after.dueDate) parts.push(`마감 ${before.dueDate} → ${after.dueDate}`)
  if (before.startDate !== after.startDate) parts.push(`시작 ${before.startDate} → ${after.startDate}`)
  if (!parts.length) return
  return notify(db, [{ userId: after.assigneeId, actorId: actor.id, kind: 'CHANGED', link,
    title: `${shortName(actor.name)}님이 내 업무를 바꿨어요`, body: `${after.title} · ${parts.join(', ')}` }])
}

function reminderDue(work, today) {
  if (work.dueDate < today) return false
  return work.alerts.some(alert => {
    const trigger = shiftDay(work.startDate, -(offsets[alert] ?? 0))
    const days = Math.round((Date.parse(today) - Date.parse(trigger)) / 86_400_000)
    return days === 0 || (days > 0 && (work.repeat === '매일' || (work.repeat === '매주' && days % 7 === 0)))
  })
}

export function overdueNotices(user, today, overdue, personal) {
  const base = { userId: user.id, kind: 'OVERDUE' }
  if (!user.teamId) return overdue ? [{ ...base, key: `overdue:${today}`, link: 'personal-overdue', title: `기한이 지난 내 업무 ${overdue}건`, body: '마감일을 넘긴 업무를 확인해 주세요.' }] : []
  const team = overdue - personal
  return [
    ...(team ? [{ ...base, key: `overdue:${today}`, link: 'smart-overdue', title: `기한이 지난 내 담당 팀 업무 ${team}건`, body: '팀 지연 업무 목록에서 확인해 주세요.' }] : []),
    ...(personal ? [{ ...base, key: `overdue-personal:${today}`, link: 'personal-overdue', title: `기한이 지난 개인 업무 ${personal}건`, body: '개인 캘린더의 지연 업무예요.' }] : []),
  ]
}

// 조회할 때 그날 몫을 만든다: 업무 알림, 지연 업무 요약, 금요일부터 주간보고 미제출.
async function refresh(db, user) {
  const today = seoulToday()
  await query(db, 'DELETE FROM team_notifications WHERE user_id=@userId AND created_at<DATEADD(day,-30,SYSUTCDATETIME())', { userId: user.id })
  const works = await query(db, `SELECT id,title,CONVERT(char(10),start_date,23) AS startDate,CONVERT(char(10),due_date,23) AS dueDate,
    reminder_offsets AS alertJson,reminder_repeat AS repeat FROM team_work
    WHERE assignee_id=@userId AND deleted_at IS NULL AND status<>'DONE' AND due_date>=@today AND reminder_offsets<>N'[]'`, { userId: user.id, today })
  const items = works.map(work => ({ ...work, alerts: JSON.parse(work.alertJson) })).filter(work => reminderDue(work, today))
    .map(work => ({ userId: user.id, kind: 'REMINDER', key: `remind:${work.id}:${today}`, link: `work/${work.id}`,
      title: `업무 알림 · ${work.title}`, body: work.startDate === today ? '오늘 시작하는 업무예요.' : `${work.startDate} 시작 · 마감 ${work.dueDate}` }))
  // 팀 업무와 개인 업무는 목록 화면이 따로라 알림도 나눈다: 알림의 숫자와 눌러서 보는 목록이 맞게(2026-12-30). 팀이 없으면 전처럼 하나.
  const [{ overdue, personal }] = await query(db, `SELECT COUNT(*) AS overdue,COUNT(personal_owner_id) AS personal FROM team_work
    WHERE assignee_id=@userId AND deleted_at IS NULL AND status<>'DONE' AND due_date<@today`, { userId: user.id, today })
  items.push(...overdueNotices(user, today, overdue, personal))
  if (user.teamId) {
    const weekday = new Date(today).getUTCDay()
    const week = shiftDay(today, -((weekday + 6) % 7))
    const [report] = await query(db, `SELECT submitted_at AS submittedAt FROM team_reports
      WHERE team_id=@team AND week_start=@week AND user_id=@userId AND kind='personal'`, { team: user.teamId, week, userId: user.id })
    if (report?.submittedAt) {
      await query(db, `UPDATE team_notifications SET read_at=SYSUTCDATETIME() WHERE user_id=@userId AND dedupe_key=@key AND read_at IS NULL`,
        { userId: user.id, key: `report:${week}` })
    } else if (weekday === 5 || weekday === 6 || weekday === 0) {
      items.push({ userId: user.id, kind: 'REPORT', key: `report:${week}`, link: `team-reports?kind=personal&date=${week}`,
        title: `${week.slice(5).replace('-', '/')} 주 주간보고를 아직 내지 않았어요`, body: '주간 업무보고에서 제출해 주세요.' })
    }
  }
  const backupFailure = await backupFailureNotice(process.env.BACKUP_ALERT_DIR, user)
  if (backupFailure) items.push(backupFailure)
  const backupStale = await backupStaleNotice(process.env.BACKUP_ALERT_DIR, user)
  if (backupStale) items.push(backupStale)
  await notify(db, items)
}

export async function teamNotifications(db, request, path, user) {
  if (request.method === 'GET' && !path.length) {
    await refresh(db, user)
    // 업무 알림의 링크는 읽을 때 지금 업무 상태로 다시 정한다(2026-12-22): 개인 업무는 personal-work/, 남의 팀 전사 공개 업무는 company-work/,
    // 지워졌거나 더는 볼 수 없는 업무는 링크를 비우고 gone으로 알린다. 예전엔 모두 work/로 열어 "항목을 찾을 수 없습니다"가 떴다.
    const items = await query(db, `SELECT TOP (100) n.id,n.kind,n.title,n.body,n.created_at AS createdAt,n.read_at AS readAt,
      CASE WHEN n.link NOT LIKE 'work/%' THEN n.link
        WHEN w.id IS NULL OR w.deleted_at IS NOT NULL THEN N''
        WHEN w.personal_owner_id IS NOT NULL THEN CASE WHEN w.personal_owner_id=@userId THEN CONCAT('personal-work/',w.id) ELSE N'' END
        WHEN w.team_id=@team OR w.assignee_id=@userId OR EXISTS (SELECT 1 FROM team_work_collaborators c WHERE c.work_id=w.id AND c.user_id=@userId) THEN CONCAT('work/',w.id)
        WHEN w.company_visible=1 THEN CONCAT('company-work/',w.id)
        ELSE N'' END AS link,
      CASE WHEN n.link LIKE 'work/%' THEN 1 ELSE 0 END AS isWork
      FROM team_notifications n LEFT JOIN team_work w ON n.link LIKE 'work/%' AND w.id=TRY_CAST(SUBSTRING(n.link,6,20) AS int)
      WHERE n.user_id=@userId ORDER BY n.created_at DESC,n.id DESC`, { userId: user.id, team: user.teamId ?? null })
    // id는 bigint라 드라이버가 문자열로 준다. 화면이 그대로 돌려보낼 수 있게 숫자로 바꾼다.
    return Response.json({ items: items.map(({ isWork, ...item }) => ({ ...item, id: Number(item.id), gone: !!isWork && !item.link })), unread: items.filter(item => !item.readAt).length })
  }
  // 읽음 처리: { ids: [..] }는 그 알림만, ids가 없으면 모두.
  if (request.method === 'POST' && path.length === 1 && path[0] === 'read') {
    const input = await body(request, ['ids'])
    if (input.ids !== undefined && (!Array.isArray(input.ids) || input.ids.length > 100 || input.ids.some(id => !Number.isSafeInteger(id) || id < 1))) validate('ids')
    await query(db, `UPDATE team_notifications SET read_at=SYSUTCDATETIME() WHERE user_id=@userId AND read_at IS NULL
      AND (@ids IS NULL OR id IN (SELECT TRY_CONVERT(bigint,value) FROM OPENJSON(@ids)))`, { userId: user.id, ids: input.ids ? JSON.stringify(input.ids) : null })
    return new Response(null, { status: 204 })
  }
}
