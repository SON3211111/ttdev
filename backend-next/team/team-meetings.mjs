import { query } from '../db/db.mjs'
import { ApiError, assertSameVersion, body, date, seoulToday, text, validate } from '../lib/validation.mjs'
import { create as createWork, readWork } from './team-work.mjs'
import { changeTransaction } from './change-events.mjs'
import { canViewAll } from './team-auth.mjs'

const fields = ['agenda', 'decisions', 'followups']
// 회의록은 처음 작성한 사람만 고친다(2026-12-21 사용자 결정, 이전에는 같은 팀 누구나). 다른 팀원은 읽기만 한다.
function assertAuthor(current, user) {
  if (current && current.authorId !== user.id) throw new ApiError(403, 'MEETING_AUTHOR_ONLY', '회의록은 처음 작성한 사람만 고치거나 지울 수 있습니다.')
}
// title 회의 제목, summary 내용(무엇을 다루는 회의인지). 회의록 본문은 agenda(2026-12-30).
const detailFields = ['title', 'summary', 'time', 'place', 'attendeeIds']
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
  const [row] = await query(db, `SELECT m.author_id AS authorId,u.name AS author,m.title,m.summary,m.agenda,m.decisions,m.followups,
    m.work_ids AS workJson,m.approval_status AS approvalStatus,p.name AS approvedBy,m.approved_at AS approvedAt,
    CONVERT(char(5),m.meeting_time,108) AS time,m.place,m.attendee_ids AS attendeeJson,m.followup_work_ids AS followupJson,
    m.edit_version AS version
    FROM team_meetings m ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} JOIN team_users u ON u.id=m.author_id
    LEFT JOIN team_users p ON p.id=m.approved_by
    WHERE m.team_id=@team AND m.meeting_date=@day AND m.kind=@kind`, params)
  if (!row) return null
  const { workJson, attendeeJson, followupJson, ...report } = row
  const attendeeIds = JSON.parse(attendeeJson), followupIds = JSON.parse(followupJson)
  const attendees = attendeeIds.length ? await query(db, `SELECT u.id,u.name,t.name AS teamName FROM team_users u LEFT JOIN teams t ON t.id=u.team_id
    WHERE u.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(@ids)) ORDER BY u.name,u.id`, { ids: attendeeJson }) : []
  const followupItems = await followupWork(db, followupIds, params.team)
  return { ...report, workIds: JSON.parse(workJson), attendeeIds, attendees, followupIds, followupWork: followupItems, followupProgress: progressOf(followupItems) }
}

// 회의 보고서 목록(GET meetings/daily?month=2026-12): 한 달 안의 회의록을 최근 날짜부터. 팀은 단건 조회와 같은 규칙으로 정해져 들어옵니다.
// 목록에는 안건 앞부분(미리보기)과 연결한 업무 수만 담고, 본문 전체는 단건 조회로 읽습니다.
async function meetingList(db, request, kind, team) {
  const month = new URL(request.url).searchParams.get('month') ?? ''
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/u.test(month)) validate('month', '조회할 달을 YYYY-MM으로 보내 주세요.')
  const start = month + '-01'
  const next = new Date(start + 'T00:00:00Z')
  next.setUTCMonth(next.getUTCMonth() + 1)
  const rows = await query(db, `SELECT CONVERT(char(10),m.meeting_date,23) AS day,${kind === 'all' ? 'm.kind,' : ''}u.name AS author,m.approval_status AS approvalStatus,
    p.name AS approvedBy,m.title,LEFT(COALESCE(NULLIF(m.agenda,N''),m.summary),120) AS preview,m.work_ids AS workJson,CONVERT(char(5),m.meeting_time,108) AS time,m.place,
    (SELECT COUNT(*) FROM OPENJSON(m.attendee_ids)) AS attendeeCount,
    (SELECT COUNT(*) FROM team_work w WHERE w.team_id=m.team_id AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL
      AND w.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(m.followup_work_ids))) AS followupTotal,
    (SELECT COUNT(*) FROM team_work w WHERE w.team_id=m.team_id AND w.personal_owner_id IS NULL AND w.deleted_at IS NULL AND w.status='DONE'
      AND w.id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(m.followup_work_ids))) AS followupDone
    FROM team_meetings m JOIN team_users u ON u.id=m.author_id LEFT JOIN team_users p ON p.id=m.approved_by
    WHERE m.team_id=@team ${kind === 'all' ? '' : 'AND m.kind=@kind '}AND m.meeting_date>=@start AND m.meeting_date<@end
    ORDER BY m.meeting_date DESC${kind === 'all' ? ',m.kind' : ''}`, { team, kind, start, end: next.toISOString().slice(0, 10) })
  return rows.map(({ workJson, ...row }) => ({ ...row, workCount: JSON.parse(workJson).length }))
}

// 회의 보고서는 팀마다 날짜·종류별로 1건입니다.
export async function teamMeetings(db, request, [kind, value, ...extra], user, team) {
  // 화면은 회의를 한 목록으로 본다(all, 2026-12-30 사용자 요청). 새 회의록은 날짜마다 하나(daily)이고, 예전 주간회의(weekly)는 그대로 읽고 고친다.
  if (['all', 'daily', 'weekly'].includes(kind) && !value && request.method === 'GET') return Response.json(await meetingList(db, request, kind, team))
  if (!['daily', 'weekly'].includes(kind) || !value || extra.length > 1 || (extra.length && !['work', 'followups'].includes(extra[0]))) return
  const day = date(value, 'meetingDate')
  if (kind === 'weekly' && new Date(day).getUTCDay() !== 1) validate('meetingDate', '주간회의는 월요일 기준으로 기록합니다.')
  const params = { kind, day, team }
  // 회의에서 다룬 업무로 고를 수 있는 것: 이 팀의 업무 전부(2026-12-21 사용자 결정, 전에는 회의 기간과 겹치는 업무만).
  // 팀 범위는 팀 캘린더와 같다(팀 업무 + 우리 팀 사람이 멤버인 업무, 개인 공간 제외).
  const available = source => readWork(source, '1=1', {}, false, { team })
  if (extra[0] === 'work') {
    if (request.method !== 'GET') return
    // 회의록 조회 권한만으로는 그 팀 업무 목록을 볼 수 없다. 회의에서 다룬 업무의 이름만 준다(2026-12-30).
    if (team !== user.teamId && !canViewAll(user)) {
      const linked = (await meeting(db, params))?.workIds ?? []
      return Response.json((await available(db)).filter(work => linked.includes(work.id))
        .map(({ id, title, company, assigneeName, dueDate, status }) => ({ id, title, company, assigneeName, dueDate, status })))
    }
    return Response.json(await available(db))
    return
  }
  if (request.method === 'GET' && !extra.length) return Response.json(await meeting(db, params))
  // 후속 업무 등록: 결재 상태와 관계없이(결재가 끝난 회의의 할 일도 등록) 팀 업무를 만들고 회의에 잇는다.
  // 후속 업무 연결은 본문 저장과 독립적이므로 편집 버전을 유지한다.
  if (extra[0] === 'followups' && request.method === 'POST') {
    const input = await body(request, followupFields)
    return changeTransaction(db, async (tx, emit) => {
      const current = await meeting(tx, params, true)
      if (!current) validate('meetingDate', '회의 보고서를 먼저 저장해 주세요.')
      assertAuthor(current, user)
      if (current.followupIds.length >= 100) validate('followups', '후속 업무는 회의마다 100건까지입니다.')
      const created = await (await createWork(tx, { ...input, category: input.category ?? 'OTHER', startDate: seoulToday() > day ? seoulToday() : day, status: 'WAITING',
        notes: `회의 ${day} 후속 업무` }, user, { team }, (scope, work) => emit({ type: 'work', scope, work }))).json()
      const ids = [...current.followupIds, created.id]
      await query(tx, 'UPDATE team_meetings SET followup_work_ids=@ids WHERE team_id=@team AND meeting_date=@day AND kind=@kind', { ...params, ids: JSON.stringify(ids) })
      emit({ type: 'meeting', team, kind, day })
      return Response.json(await meeting(tx, params), { status: 201 })
    })
  }
  // 회의록 삭제(2026-12-23 사용자 결정): 작성자만, 휴지통 없이 바로 지운다. 다룬 업무·후속 업무는 업무 목록에 그대로 남는다.
  if (request.method === 'DELETE' && !extra.length) {
    const input = await body(request, ['baseVersion'])
    return changeTransaction(db, async (tx, emit) => {
      const current = await meeting(tx, params, true)
      if (!current) throw new ApiError(404, 'NOT_FOUND', '이미 지워졌거나 없는 회의록입니다.')
      assertAuthor(current, user)
      assertSameVersion(input.baseVersion, current.version)
      await query(tx, 'DELETE FROM team_meetings WHERE team_id=@team AND meeting_date=@day AND kind=@kind', params)
      emit({ type: 'meeting', team, kind, day })
      return new Response(null, { status: 204 })
    })
  }
  if (request.method !== 'PUT') return
  // 결재 단계는 없앴다(2026-12-11 사용자 결정). 첫 저장은 같은 팀 누구나, 이후 수정은 작성자만(2026-12-21).
  // 저장한 회의록은 approval_status='APPROVED'(확정 기록)로 남겨, AI 비서의 회의·결정 조회가 그대로 읽게 한다.
  if (extra.length) return
  const input = await body(request, [...fields, ...detailFields, 'workIds', 'baseVersion'])
  return changeTransaction(db, async (tx, emit) => {
    const current = await meeting(tx, params, true)
    assertAuthor(current, user)
    assertSameVersion(input.baseVersion, current?.version)
    const [agenda, decisions, followups] = fields.map(field => text(input[field], field, 4000) ?? '')
    // 제목·내용을 보내지 않으면 저장된 값을 유지한다(시간·장소와 같음).
    const title = input.title === undefined ? current?.title ?? '' : text(input.title, 'title', 100) ?? ''
    const summary = input.summary === undefined ? current?.summary ?? '' : text(input.summary, 'summary', 2000) ?? ''
    if (![summary, agenda, decisions, followups].some(Boolean)) validate('agenda', '내용이나 회의록을 입력해 주세요.')
    const previous = current?.workIds ?? []
    let workIds = input.workIds ?? previous
    if (!Array.isArray(workIds) || workIds.length > 100 || workIds.some(id => !Number.isSafeInteger(id) || id < 1)) validate('workIds')
    if (workIds.length || previous.length) {
      const allowed = new Set((await available(tx)).map(item => item.id))
      // 새로 고른 업무만 이 팀 업무인지 본다. 이미 연결돼 있던 업무가 휴지통에 있거나 지워져 목록에 없으면(화면에서 고를 수 없음)
      // 연결을 그대로 남겨, 휴지통에서 되살리면 회의록 연결도 돌아온다(2026-12-22).
      if (workIds.some(id => !allowed.has(id) && !previous.includes(id))) validate('workIds', '이 팀의 업무 중에서 선택해 주세요.')
      workIds = [...workIds, ...previous.filter(id => !allowed.has(id))]
    }
    const workJson = JSON.stringify([...new Set(workIds)])
    // 회의 시간·장소·참석자. 참석자는 회사의 재직자 누구나(2026-12-21: 멤버처럼 팀별 목록에서 다른 팀 사람도 고름). 보내지 않으면 저장된 값을 유지한다.
    const time = input.time === undefined ? current?.time ?? null : text(input.time, 'time', 5) || null
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)) validate('time', '회의 시간을 확인해 주세요.')
    const place = input.place === undefined ? current?.place ?? '' : text(input.place, 'place', 100) ?? ''
    if (input.attendeeIds !== undefined && !Array.isArray(input.attendeeIds)) validate('attendeeIds')
    const attendeeIds = [...new Set(input.attendeeIds ?? current?.attendeeIds ?? [])]
    if (attendeeIds.length > 100 || attendeeIds.some(id => !Number.isSafeInteger(id) || id < 1)) validate('attendeeIds')
    if (attendeeIds.length) {
      const members = await query(tx, `SELECT id FROM team_users WHERE is_active=1
        AND id IN (SELECT TRY_CONVERT(int,value) FROM OPENJSON(@ids))`, { ids: JSON.stringify(attendeeIds) })
      if (members.length !== attendeeIds.length) validate('attendeeIds', '참석자를 다시 골라 주세요. 퇴사했거나 없는 사람이 있습니다.')
    }
    const approval = 'APPROVED'
    const statement = current
      ? `UPDATE team_meetings SET title=@title,summary=@summary,agenda=@agenda,decisions=@decisions,followups=@followups,work_ids=@workJson,approval_status=@approval,
          meeting_time=@time,place=@place,attendee_ids=@attendeeJson,edit_version=NEWID() WHERE team_id=@team AND meeting_date=@day AND kind=@kind`
      : `INSERT INTO team_meetings (team_id,meeting_date,kind,author_id,title,summary,agenda,decisions,followups,work_ids,approval_status,meeting_time,place,attendee_ids)
          VALUES (@team,@day,@kind,@authorId,@title,@summary,@agenda,@decisions,@followups,@workJson,@approval,@time,@place,@attendeeJson)`
    await query(tx, statement, { ...params, title, summary, agenda, decisions, followups, authorId: user.id, workJson, approval, time, place, attendeeJson: JSON.stringify(attendeeIds) })
    emit({ type: 'meeting', team, kind, day })
    return Response.json(await meeting(tx, params))
  })
}
