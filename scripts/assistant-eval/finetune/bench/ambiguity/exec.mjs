// 애매한 질문 세트 실행·판정(2026-12-09, 후속 8). 개발 컨테이너 안에서 실제 서버 경로(assistant)와 실제 모델로 돌린다(읽기 전용).
// 실행: bash scripts/assistant-eval/finetune/bench/ambiguity/run.sh <모델> <라벨>
// 판정(set.json의 expect):
//   ask     — 되물으면 ‘물음’(성공). 바로 답하면 ‘바로 단정’.
//   default — 허용 기본값으로 답하면 ‘기본값’(성공). 되물으면 ‘불필요한 확인’. 다른 조건으로 답하면 ‘틀린 단정’.
//   either  — 되묻기나 허용 기본값이면 성공. 다른 조건이면 ‘틀린 단정’.
//   되물었고 reply가 있으면 둘째 턴을 보내 afterReply와 맞는지 본다(‘되물은 뒤 맞음’).
import { readFileSync, appendFileSync, existsSync } from 'node:fs'
import { database, query } from './db/db.mjs'
import { assistant } from './team/team-assistant.mjs'
import { issueToken, tokenHash, currentUser } from './team/team-auth.mjs'

const set = JSON.parse(readFileSync(process.env.SET, 'utf8'))
const model = process.env.MODEL
const day = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
const monday = d => day(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7))
const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a) === JSON.stringify(Array.isArray(b) ? [...b].sort() : b)
const fits = (want, r) => Object.entries(want).every(([k, v]) => k === 'week' ? Boolean(r.period_range) && monday(r.period_range.split('~')[0]) === v : same(r[k] ?? null, v))
const matches = (accept, record) => (accept ?? []).some(want => (record?.requests ?? []).some(r => fits(want, r)))

const db = await database()
const token = issueToken()
const [{ id }] = await query(db, 'SELECT id FROM team_users WHERE email=@email', { email: process.env.EMAIL })
await query(db, 'INSERT INTO team_sessions VALUES (@hash,@id,DATEADD(second,3600,SYSUTCDATETIME()))', { hash: tokenHash(token), id })
const cookie = `ttech_session=${token}`
const user = await currentUser(db, new Request('http://x/', { headers: { cookie } }))
const send = async (question, turnV2) => {
  const request = new Request('http://x/api/team/assistant', { method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie, 'x-assistant-eval-engine': `llm:${model}`, 'x-assistant-v2-arch': '1', 'x-assistant-eval-schema': 'v2' },
    body: JSON.stringify({ question, ...(turnV2 ? { turnV2 } : {}) }) })
  const t = performance.now()
  try {
    const res = await assistant(db, request, user)
    const data = await res.json()
    return { decision: res.headers.get('x-assistant-decision'), answer: data.answer ?? null, followups: data.followups ?? [], record: data.turnV2 ?? null, warnings: data.warnings ?? [], ms: Math.round(performance.now() - t) }
  } catch (error) { return { decision: 'error', answer: String(error?.message ?? error), record: null, ms: Math.round(performance.now() - t) } }
}
// 이어서 돌리기(2026-12-09): 문항마다 PARTIAL(jsonl)에 저장하고, 다시 돌리면 끝난 문항은 건너뛴다.
// 모델 응답을 받지 못하면(unavailable: 다른 모델이 메모리를 차지 등) 그 문항을 기록하지 않고 멈춘다(쓸 수 없는 결과를 남기지 않음).
const PARTIAL = process.env.PARTIAL
const rows = PARTIAL && existsSync(PARTIAL) ? readFileSync(PARTIAL, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const done = new Set(rows.map(r => r.id))
if (done.size) console.error(`이어서: 끝난 ${done.size}문항 건너뜀`)
let stopped = false
try {
  for (const item of set.items) {
    if (done.has(item.id)) continue
    const first = await send(item.q)
    if (first.decision === 'unavailable') { console.error(`${item.id} 모델 응답 없음 → 멈춤(다시 돌리면 여기서 이어감)`); stopped = true; break }
    const asked = first.decision === 'clarify'
    const answered = ['answered', 'answered-with-warning'].includes(first.decision)
    const fit = answered && matches(item.accept, first.record)
    let verdict
    if (item.expect === 'ask') verdict = asked ? '물음' : answered ? '바로 단정' : '기타'
    else if (item.expect === 'default') verdict = asked ? '불필요한 확인' : fit ? '기본값' : answered ? '틀린 단정' : '기타'
    else verdict = asked ? '물음' : fit ? '기본값' : answered ? '틀린 단정' : '기타'
    let second = null
    if (asked && item.reply) {
      second = await send(item.reply, first.record)
      second.correct = ['answered', 'answered-with-warning'].includes(second.decision) && matches(item.afterReply, second.record)
    }
    const row = { id: item.id, type: item.type, q: item.q, expect: item.expect, verdict, first, ...(second ? { reply: item.reply, second } : {}) }
    rows.push(row)
    if (PARTIAL) appendFileSync(PARTIAL, JSON.stringify(row) + '\n')
    console.error(`${item.id} ${verdict}${second ? ` → ${second.correct ? '맞음' : '틀림'}` : ''} (${first.decision})`)
  }
} finally {
  await query(db, 'DELETE FROM team_sessions WHERE token_hash=@hash', { hash: tokenHash(token) }).catch(() => {})
  await db.close()
}
if (stopped) process.exit(3)
const count = v => rows.filter(r => r.verdict === v).length
const asks = rows.filter(r => r.second)
const summary = { model, items: rows.length, ok: rows.filter(r => ['물음', '기본값'].includes(r.verdict)).length,
  '바로 단정': count('바로 단정'), '틀린 단정': count('틀린 단정'), '불필요한 확인': count('불필요한 확인'), 기타: count('기타'),
  '되물은 뒤 맞음': `${asks.filter(r => r.second.correct).length}/${asks.length}` }
console.log(JSON.stringify({ summary, rows }, null, 1))
