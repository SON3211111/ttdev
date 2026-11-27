import { setTimeout } from 'node:timers/promises'
import { database, query } from '../db/db.mjs'
import { assistantSourceRows, queryLogRetentionDays } from './team-assistant.mjs'
import { syncAssistantIndex } from './assistant-vector.mjs'

const once = process.argv.includes('--once')
do {
  try {
    const db = await database()
    const sources = await query(db, `SELECT route,title,context,[date],excerpt,body,owner,team FROM ${assistantSourceRows} source`)
    // 보존 기간이 지난 AI 비서 질문 기록을 지웁니다(기본 90일).
    await query(db, 'DELETE FROM assistant_query_log WHERE asked_at < DATEADD(day,-@days,SYSUTCDATETIME())', { days: queryLogRetentionDays })
      .catch(() => {})
    const result = await syncAssistantIndex(sources)
    if (once || result.upserted || result.deleted) console.log('Assistant index synchronized', result)
    if (once) {
      await db.close()
      break
    }
  } catch (error) {
    console.error('Assistant index failed', error.code ?? error.message)
    if (once) process.exit(1)
  }
  await setTimeout(60000)
} while (!once)
