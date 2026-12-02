// 결과 집합 보관 평가 전용 조작(ttech_demo 전용). 업무 데이터는 건드리지 않고 assistant_result_sets 기록만 바꾼다.
// 실행: docker exec -i -e ACTION=<age|scope> -e CONVERSATION=<uuid> dev-backend sh -c 'cd /app && node --input-type=module' < 이 파일
//   age   — 그 대화 기록의 마지막 사용 시각을 25시간 전으로 돌린다(24시간 만료 시험)
//   scope — 그 대화 기록의 저장 당시 권한·소속 스냅숏을 다른 값으로 바꾼다(권한·소속 변경 시험)
import { database, query } from './db/db.mjs'
if (process.env.SQLSERVER_DATABASE !== 'ttech_demo') throw new Error('Use only the ttech_demo database.')
const { ACTION: action, CONVERSATION: conversation } = process.env
if (!/^[0-9a-f-]{36}$/u.test(conversation ?? '')) throw new Error('CONVERSATION required')
const db = await database()
try {
  if (action === 'age') await query(db, 'UPDATE assistant_result_sets SET last_used_at=DATEADD(hour,-25,SYSUTCDATETIME()) WHERE conversation_id=@conversation', { conversation })
  else if (action === 'scope') await query(db, "UPDATE assistant_result_sets SET scope_snapshot='changed|team|0' WHERE conversation_id=@conversation", { conversation })
  else throw new Error('ACTION must be age or scope')
  console.log('ok')
} finally {
  await db.close()
}
