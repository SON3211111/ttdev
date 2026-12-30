// 결과 집합 서버 보관(로드맵 3단계, 2026-12-02 결정). 조정 계층 모듈(해석·검증 판단을 하지 않는다).
// 단위: 사용자 × 대화 × 턴 × 하위 요청. 턴마다 결과 종류를 남긴다: result(업무 조회 결과) · derived(원문이 있는 파생 답, 예: 담당자 답) · none(안내·확인 질문·실패).
// 보관: 업무 원문 경로(ID) 목록·전체 건수·적용 조건(Query Plan)·조회 시각. 원문 내용은 저장하지 않고 열 때마다 현재 권한으로 다시 읽는다.
// 만료·폐기: 마지막 사용 후 24시간, 대화 종료(새로 시작), 대화당 최근 10턴, 로그아웃, 저장 당시와 권한·소속(팀·팀장·관리자)이 다르면 읽는 순간 그 사용자의 기록 전체.
// 원문 경로가 MAX_IDS를 넘으면 조건·건수·조회 시각만 남긴다(복원 시 건수만 대조).
import { AsyncLocalStorage } from 'node:async_hooks'
import { query } from '../db/db.mjs'
import { canViewAll, canViewMeetings, canViewReports } from './team-auth.mjs'

export const RESULT_STORE = Object.freeze({ maxIds: 2000, ttlHours: 24, maxTurns: 10 })
export const validConversation = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value)
export const scopeSnapshot = user => `${user.membershipTeamId ?? ''}|${user.managedTeamId ?? ''}|${[canViewAll, canViewMeetings, canViewReports].map(can => can(user) ? 1 : 0).join('')}`

// 한 요청 안에서 만든 업무 결과(하위 요청별)를 모은다. 응답을 만든 뒤 recordTurn이 읽는다.
const collector = new AsyncLocalStorage()
export const collectResults = fn => collector.run({ parts: [] }, fn)
export function collectPart(result, plan) {
  const store = collector.getStore()
  if (!store || !Array.isArray(result?.sources)) return
  store.parts.push({ routes: result.sources.map(source => source.route), total: result.sources.length, plan: plan ?? null })
}
export const collectedParts = () => collector.getStore()?.parts ?? []

async function purge(db, user) {
  await query(db, `DELETE FROM assistant_result_sets WHERE user_id=@user AND last_used_at < DATEADD(hour,-@ttl,SYSUTCDATETIME())`, { user: user.id, ttl: RESULT_STORE.ttlHours })
}
export async function purgeUser(db, userId) {
  await query(db, 'DELETE FROM assistant_result_sets WHERE user_id=@user', { user: userId })
}
export async function endConversation(db, user, conversation) {
  if (!validConversation(conversation)) return
  await query(db, 'DELETE FROM assistant_result_sets WHERE user_id=@user AND conversation_id=@conversation', { user: user.id, conversation })
}

// 직전 결과: 가장 최근 턴부터 거슬러 올라가며 result면 그 턴, derived면 그 이전으로, none이면 없음.
// 반환: { turn, parts:[{ part, total, routes|null, plan, at }] } 또는 null. 권한·소속이 바뀌었으면 기록을 지우고 { invalidated: true }.
export async function previousResult(db, user, conversation) {
  if (!validConversation(conversation)) return null
  await purge(db, user)
  const rows = await query(db, `SELECT turn, part, kind, total, ids, conditions, scope_snapshot AS scope, CONVERT(varchar(33),created_at,126) AS at
    FROM assistant_result_sets WHERE user_id=@user AND conversation_id=@conversation ORDER BY turn DESC, part`, { user: user.id, conversation })
  if (!rows.length) return null
  if (rows.some(row => row.scope !== scopeSnapshot(user))) {
    await purgeUser(db, user.id)
    return { invalidated: true }
  }
  const turns = [...new Set(rows.map(row => row.turn))]
  for (const turn of turns) {
    const parts = rows.filter(row => row.turn === turn)
    if (parts[0].kind === 'none') return null
    if (parts[0].kind === 'derived') continue
    await query(db, `UPDATE assistant_result_sets SET last_used_at=SYSUTCDATETIME() WHERE user_id=@user AND conversation_id=@conversation`, { user: user.id, conversation })
    return { turn, parts: parts.map(row => ({ part: row.part, total: row.total, routes: row.ids ? JSON.parse(row.ids) : null, plan: row.conditions ? JSON.parse(row.conditions) : null, at: row.at })) }
  }
  return null
}

// 이번 턴을 기록한다. parts가 있으면 result, 원문이 있는 답이면 derived, 그 밖에는 none.
export async function recordTurn(db, user, conversation, { parts = [], derived = false }) {
  if (!validConversation(conversation)) return
  const [{ next }] = await query(db, 'SELECT ISNULL(MAX(turn),0)+1 AS next FROM assistant_result_sets WHERE user_id=@user AND conversation_id=@conversation', { user: user.id, conversation })
  const kind = parts.length ? 'result' : derived ? 'derived' : 'none'
  const rows = parts.length ? parts : [{ routes: null, total: null, plan: null }]
  for (const [index, part] of rows.entries()) {
    const routes = part.routes && part.routes.length <= RESULT_STORE.maxIds ? JSON.stringify(part.routes) : null
    await query(db, `INSERT INTO assistant_result_sets(user_id,conversation_id,turn,part,kind,total,ids,conditions,scope_snapshot)
      VALUES (@user,@conversation,@turn,@part,@kind,@total,@ids,@conditions,@scope)`,
    { user: user.id, conversation, turn: next, part: index, kind, total: part.total ?? null, ids: routes, conditions: part.plan ? JSON.stringify(part.plan) : null, scope: scopeSnapshot(user) })
  }
  await query(db, `UPDATE assistant_result_sets SET last_used_at=SYSUTCDATETIME() WHERE user_id=@user AND conversation_id=@conversation;
    DELETE FROM assistant_result_sets WHERE user_id=@user AND conversation_id=@conversation AND turn <= @next - @keep`, { user: user.id, conversation, next, keep: RESULT_STORE.maxTurns })
}
