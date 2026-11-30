// 개발 환경 전용 NLU 진단 로그·사용자 피드백 수집. DB 스키마를 바꾸지 않고 JSONL 파일에 남긴다.
// 개인정보 보호: 이메일·전화번호·확인된 사람 이름을 마스킹하고 사용자 ID는 해시로만 남긴다. 비밀번호·토큰·원문 업무 내용은 기록하지 않는다.
// 검수되지 않은 피드백은 학습에 쓰지 않는다(nlu/feedback/review.mjs로 승인한 것만 학습 데이터가 된다).
import { appendFile, mkdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { nluPath } from '../nlu/runtime/paths.mjs'

const dir = () => process.env.NLU_LOG_DIR ?? nluPath('feedback') + '/'
export const logEnabled = () => process.env.NLU_TRACE_LOG === 'true' && process.env.NODE_ENV !== 'production'
const day = () => new Date().toISOString().slice(0, 10)
const userHash = id => createHash('sha256').update('ttech-nlu:' + id).digest('hex').slice(0, 12)

export function mask(text, names = []) {
  let out = String(text)
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, '<email>')
    .replace(/\b0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}\b/gu, '<phone>')
  for (const name of names.filter(n => typeof n === 'string' && n.trim().length >= 2)) out = out.split(name.trim()).join('<person>')
  return out
}

// 같은 사용자만 자기 trace에 피드백을 남길 수 있도록 최근 trace를 메모리에 보관한다.
const recent = new Map()
let writes = Promise.resolve()
export function newTraceId() { return randomUUID() }

export async function logTrace(entry, user) {
  if (!entry?.traceId) return
  recent.set(entry.traceId, { user: user.id, question: entry.question, frame: entry.frame, at: Date.now() })
  if (recent.size > 500) recent.delete(recent.keys().next().value)
  if (!logEnabled()) return
  const line = JSON.stringify({ ...entry, user: userHash(user.id), ts: new Date().toISOString() }) + '\n'
  // 동시 요청의 기록이 한 줄 안에서 섞이지 않도록 프로세스 안에서 순서대로 쓴다.
  writes = writes.then(async () => {
    await mkdir(dir(), { recursive: true })
    await appendFile(dir() + `trace-${day()}.jsonl`, line)
  }).catch(() => { /* 진단 로그 실패가 응답에 영향을 주지 않는다 */ })
  return writes
}

const ratings = ['up', 'down']
const fields = ['domain', 'intent', 'status', 'scope', 'period', 'keyword', 'person', 'date_field', 'answer', 'other']
export async function recordFeedback(user, body) {
  const traceId = typeof body?.traceId === 'string' && /^[0-9a-f-]{36}$/u.test(body.traceId) ? body.traceId : null
  const trace = traceId && recent.get(traceId)
  if (!trace || trace.user !== user.id) return { status: 404, body: { message: '피드백할 답변을 찾지 못했습니다. 질문을 다시 해주세요.' } }
  if (!ratings.includes(body.rating)) return { status: 400, body: { message: '평가 값을 확인해 주세요.' } }
  const field = fields.includes(body.field) ? body.field : null
  const comment = typeof body.comment === 'string' ? mask(body.comment.slice(0, 300)) : null
  const record = { traceId, rating: body.rating, field, comment, question: trace.question, frame: trace.frame, user: userHash(user.id), status: 'pending', ts: new Date().toISOString() }
  if (logEnabled()) {
    await mkdir(dir(), { recursive: true })
    await appendFile(dir() + `feedback-${day()}.jsonl`, JSON.stringify(record) + '\n')
  }
  return { status: 200, body: { ok: true, stored: logEnabled() } }
}
