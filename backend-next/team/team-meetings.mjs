import { query, transaction } from '../db/db.mjs'
import { ApiError, body, date, seoulToday, shiftDay, text, validate } from '../lib/validation.mjs'
import { create as createWork, readWork } from './team-work.mjs'
import { canManageTeam, isInitialAdmin, uniqueTitles } from './team-auth.mjs'
import { notify, shortName } from './team-notifications.mjs'

const fields = ['agenda', 'decisions', 'followups']
const detailFields = ['time', 'place', 'attendeeIds']
const followupFields = ['title', 'assigneeId', 'dueDate', 'category', 'company']

// 회의 후속 업무(2026-12-11): 회의 화면에서 캘린더 업무로 등록하고 회의에 이어 둔다. 진행률 = 완료 수 / 전체 수.
// 업무를 지웠거나(목록에서 빠짐) 볼 수 없게 된 것은 세지 않는다.
async function followupWork(db, ids, team) {
  if (!ids.length) return []
  const rows = await readWork(db, 'w.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(@ids))', { ids: JSON.stringify(ids) }, false, { team })
  return rows.map(({ id, title, company, assigneeName, dueDate, status, overdue }) => ({ id, title, company, assigneeName, dueDate, status, overdue }))
}
export const progressOf = work => ({ total: work.length, done: work.filter(item => item.status === 'DONE').length })

async function meeting(db, params, lock = false) {
  const [row] = await query(db, `SELECT m.author_id AS authorId,u.name AS author,m.agenda,m.decisions,m.followups,
    m.work_ids AS workJson,m.approval_status AS approvalStatus,p.name AS approvedBy,m.approved_at AS approvedAt,
    CONVERT(char(5),m.meeting_time,108) AS time,m.place,m.attendee_ids AS attendeeJson,m.followup_work_ids AS followupJson
    FROM team_meetings m ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} JOIN team_users u ON u.id=m.author_id
    LEFT JOIN team_users p ON p.id=m.approved_by
    WHERE m.team_id=@team AND m.meeting_date=@day AND m.kind=@kind`, params)
  if (!row) return null
  const { workJson, attendeeJson, followupJson, ...report } = row
  const attendeeIds = JSON.parse(attendeeJson), followupIds = JSON.parse(followupJson)
  const attendees = attendeeIds.length ? await query(db, `SELECT id,name FROM team_users
    WHERE id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(@ids)) ORDER BY name,id`, { ids: attendeeJson }) : []
  const followupItems = await followupWork(db, followupIds, params.team)
  return { ...report, workIds: JSON.parse(workJson), attendeeIds, attendees, followupIds, followupWork: followupItems, followupProgress: progressOf(followupItems) }
}

// 회의 보고서 목록(GET meetings/daily?month=2026-12): 한 달 안의 회의록을 최근 날짜부터. 팀은 단건 조회와 같은 규칙으로 정해져 들어옵니다.
// 목록에는 안건 앞부분(미리보기)과 연결한 업무 수만 담고, 본문 전체는 단건 조회로 읽습니다.
async function meetingList(db, request, kind, team) {
  const month = new URL(request.url).searchParams.get('month') ?? ''
  if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month)) validate('month', '조회할 달을 YYYY-MM으로 보내 주세요.')
  const start = month + '-01'
  const next = new Date(start + 'T00:00:00Z')
  next.setUTCMonth(next.getUTCMonth() + 1)
  const rows = await query(db, `SELECT CONVERT(char(10),m.meeting_date,23) AS day,u.name AS author,m.approval_status AS approvalStatus,
    p.name AS approvedBy,LEFT(m.agenda,120) AS preview,m.work_ids AS workJson,CONVERT(char(5),m.meeting_time,108) AS time,m.place,
    (SELECT COUNT(*) FROM OPENJSON(m.attendee_ids)) AS attendeeCount,
    (SELECT COUNT(*) FROM team_work w WHERE w.team_id=m.team_id AND w.personal_owner_id IS NULL
      AND w.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(m.followup_work_ids))) AS followupTotal,
    (SELECT COUNT(*) FROM team_work w WHERE w.team_id=m.team_id AND w.personal_owner_id IS NULL AND w.status='DONE'
      AND w.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(m.followup_work_ids))) AS followupDone
    FROM team_meetings m JOIN team_users u ON u.id=m.author_id LEFT JOIN team_users p ON p.id=m.approved_by
    WHERE m.team_id=@team AND m.kind=@kind AND m.meeting_date>=@start AND m.meeting_date<@end
    ORDER BY m.meeting_date DESC`, { team, kind, start, end: next.toISOString().slice(0, 10) })
  return rows.map(({ workJson, ...row }) => ({ ...row, workCount: JSON.parse(workJson).length }))
}

// 회의 보고서는 팀마다 날짜·종류별로 1건입니다.
export async function teamMeetings(db, request, [kind, value, ...extra], user, team) {
  if (['daily', 'weekly'].includes(kind) && !value && request.method === 'GET') return Response.json(await meetingList(db, request, kind, team))
  if (!['daily', 'weekly'].includes(kind) || !value || extra.length > 1 || (extra.length && !['work', 'approval', 'followups'].includes(extra[0]))) return
  const day = date(value, 'meetingDate')
  if (kind === 'weekly' && new Date(day).getUTCDay() !== 1) validate('meetingDate', '주간회의는 월요일 기준으로 기록합니다.')
  const params = { kind, day, team }
  const kindLabel = kind === 'daily' ? '일일회의' : '주간회의'
  const meetingLink = `team-reports?kind=${kind}&date=${day}`
  const end = kind === 'weekly' ? shiftDay(day, 6) : day
  const available = source => readWork(source, 'w.start_date<=@end AND w.due_date>=@day', { day, end }, false, { team })
  if (extra[0] === 'work') {
    if (request.method === 'GET') return Response.json(await available(db))
    return
  }
  if (request.method === 'GET' && !extra.length) return Response.json(await meeting(db, params))
  // 후속 업무 등록: 결재 상태와 관계없이(결재가 끝난 회의의 할 일도 등록) 팀 업무를 만들고 회의에 잇는다.
  // 업무를 만드는 권한은 업무 등록과 같다(다른 팀원에게 배정은 팀장만). 다른 팀을 조회 중인 관리자는 막힌다(라우트가 GET만 허용).
  if (extra[0] === 'followups' && request.method === 'POST') {
    const input = await body(request, followupFields)
    return transaction(db, async tx => {
      const current = await meeting(tx, params, true)
      if (!current) validate('meetingDate', '회의 보고서를 먼저 저장해 주세요.')
      if (current.followupIds.length >= 100) validate('followups', '후속 업무는 회의마다 100건까지입니다.')
      const created = await (await createWork(tx, { ...input, category: input.category ?? 'OTHER', startDate: seoulToday() > day ? seoulToday() : day, status: 'WAITING',
        notes: `${kindLabel} ${day} 후속 업무` }, user, { team })).json()
      const ids = [...current.followupIds, created.id]
      await query(tx, 'UPDATE team_meetings SET followup_work_ids=@ids WHERE team_id=@team AND meeting_date=@day AND kind=@kind', { ...params, ids: JSON.stringify(ids) })
      return Response.json(await meeting(tx, params), { status: 201 })
    })
  }
  if (request.method !== 'PUT') return
  const input = extra[0] === 'approval' ? { action: 'approve' } : await body(request, [...fields, ...detailFields, 'workIds', 'action'])
  if (input.action !== undefined && !['draft', 'submit', 'approve'].includes(input.action)) validate('action')
  return transaction(db, async tx => {
    const current = await meeting(tx, params, true)
    if (input.action === 'approve') {
      if (!(user.isAdmin && (isInitialAdmin(user) || uniqueTitles.includes(user.title))) && !canManageTeam(user, team)) {
        throw new ApiError(403, 'FORBIDDEN', '회사 관리자 또는 해당 팀의 팀장만 결재할 수 있습니다.')
      }
      if (current?.approvalStatus !== 'PENDING') throw new ApiError(409, 'INVALID_APPROVAL', '결재 대기 중인 보고서만 결재할 수 있습니다.')
      await query(tx, "UPDATE team_meetings SET approval_status='APPROVED',approved_by=@actor,approved_at=SYSUTCDATETIME() WHERE team_id=@team AND meeting_date=@day AND kind=@kind", { ...params, actor: user.id })
      await notify(tx, [{ userId: current.authorId, actorId: user.id, kind: 'APPROVED', link: meetingLink,
        title: `${kindLabel} 결재가 끝났어요`, body: `${day} · 결재 ${shortName(user.name)}` }])
      return Response.json(await meeting(tx, params))
    }
    if (current && !canManageTeam(user, team) && user.id !== current.authorId) {
      throw new ApiError(403, 'FORBIDDEN', '작성자와 팀장만 회의 보고서를 수정할 수 있습니다.')
    }
    if (current && current.approvalStatus !== 'DRAFT') throw new ApiError(409, 'REPORT_LOCKED', '상신된 보고서는 수정할 수 없습니다.')
    const [agenda, decisions, followups] = fields.map(field => text(input[field], field, 4000) ?? '')
    if (![agenda, decisions, followups].some(Boolean)) validate('agenda', '회의 내용을 입력해 주세요.')
    const workIds = input.workIds ?? current?.workIds ?? []
    if (!Array.isArray(workIds) || workIds.length > 100 || workIds.some(id => !Number.isSafeInteger(id) || id < 1)) validate('workIds')
    if (workIds.length) {
      const allowed = new Set((await available(tx)).map(item => item.id))
      if (workIds.some(id => !allowed.has(id))) validate('workIds', '해당 기간에 있는 팀 업무를 선택해 주세요.')
    }
    const workJson = JSON.stringify([...new Set(workIds)])
    // 회의 시간·장소·참석자(참석자는 이 팀의 활성 구성원만). 보내지 않으면 저장된 값을 유지한다.
    const time = input.time === undefined ? current?.time ?? null : text(input.time, 'time', 5) || null
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)) validate('time', '회의 시간을 확인해 주세요.')
    const place = input.place === undefined ? current?.place ?? '' : text(input.place, 'place', 100) ?? ''
    const attendeeIds = [...new Set(input.attendeeIds ?? current?.attendeeIds ?? [])]
    if (attendeeIds.length > 100 || attendeeIds.some(id => !Number.isSafeInteger(id) || id < 1)) validate('attendeeIds')
    if (attendeeIds.length) {
      const members = await query(tx, `SELECT id FROM team_users WHERE is_active=1 AND (team_id=@team OR managed_team_id=@team)
        AND id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(@ids))`, { team, ids: JSON.stringify(attendeeIds) })
      if (members.length !== attendeeIds.length) validate('attendeeIds', '참석자는 이 팀의 구성원 중에서 골라 주세요.')
    }
    const approval = input.action === 'submit' ? 'PENDING' : 'DRAFT'
    const statement = current
      ? `UPDATE team_meetings SET agenda=@agenda,decisions=@decisions,followups=@followups,work_ids=@workJson,approval_status=@approval,
          meeting_time=@time,place=@place,attendee_ids=@attendeeJson WHERE team_id=@team AND meeting_date=@day AND kind=@kind`
      : `INSERT INTO team_meetings (team_id,meeting_date,kind,author_id,agenda,decisions,followups,work_ids,approval_status,meeting_time,place,attendee_ids)
          VALUES (@team,@day,@kind,@authorId,@agenda,@decisions,@followups,@workJson,@approval,@time,@place,@attendeeJson)`
    await query(tx, statement, { ...params, agenda, decisions, followups, authorId: user.id, workJson, approval, time, place, attendeeJson: JSON.stringify(attendeeIds) })
    if (approval === 'PENDING') {
      const leads = await query(tx, 'SELECT id FROM team_users WHERE managed_team_id=@team AND is_active=1', { team })
      await notify(tx, leads.map(lead => ({ userId: lead.id, actorId: user.id, kind: 'APPROVAL', link: meetingLink,
        title: `${kindLabel} 결재 요청`, body: `${day} · 작성 ${shortName(user.name)}` })))
    }
    return Response.json(await meeting(tx, params))
  })
}
