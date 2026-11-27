// AI 비서와 실제 화면처럼 대화를 이어가며 질문합니다(직전 조건·되묻기·참조 원문을 다음 질문에 전달).
// 사용: EVAL_URL=http://127.0.0.1:18xxx EVAL_EMAIL=... EVAL_PASSWORD=... node scripts/assistant-eval/conversation.mjs [결과.json]
// 질문 목록은 conversation.json의 대화(배열) 단위이며, 대화가 바뀌면 문맥을 초기화합니다.
import { readFile, writeFile } from 'node:fs/promises'

const base = process.env.EVAL_URL
if (!base || !/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base)) throw new Error('Use a local evaluation server.')
const login = await fetch(base + '/api/team/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: process.env.EVAL_EMAIL, password: process.env.EVAL_PASSWORD }),
})
if (!login.ok) throw new Error('Login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
const dialogs = JSON.parse(await readFile(new URL('./conversation.json', import.meta.url), 'utf8'))

const log = []
for (const dialog of dialogs) {
  let context, clarification, references = []
  console.log('\n=== ' + dialog.title)
  for (const question of dialog.questions) {
    const began = performance.now()
    const response = await fetch(base + '/api/team/assistant', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ question, context, clarification, references }),
    })
    const data = await response.json()
    const ms = Math.round(performance.now() - began)
    clarification = data.clarification
    context = data.context ?? context
    if (data.sources?.length) references = data.sources.slice(0, 5).map(source => source.route)
    const entry = { dialog: dialog.title, question, status: response.status, ms,
      mode: response.headers.get('x-assistant-mode'), outcome: response.headers.get('x-assistant-outcome'),
      kind: data.kind ?? null, answer: data.answer ?? data.message ?? null, criteria: data.criteria ?? [],
      sources: (data.sources ?? []).map(source => `${source.title} (${source.context}, ${source.date})`), unavailable: data.unavailable }
    log.push(entry)
    console.log(`\nQ: ${question}\n   [${entry.mode}/${entry.outcome}${entry.kind ? '/' + entry.kind : ''} ${ms}ms, 원문 ${entry.sources.length}건]`)
    console.log('   A: ' + String(entry.answer ?? '(답변 없음)').replace(/\n/gu, '\n      ').slice(0, 600))
    if (entry.sources.length) console.log('   원문: ' + entry.sources.slice(0, 3).join(' | '))
  }
}
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(log, null, 2))
