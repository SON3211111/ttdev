// 동적 연속 대화 세션 집계: 최초 응답 성공률, 후속 질문 성공률, 재질문 후 복구율, 반복 오류 수.
// 판정(verdict)은 session.mjs --verdict로 기록하며, 이후 재질문이 성공해도 앞선 실패 판정은 바꾸지 않습니다.
// 사용: node sessions-report.mjs [--out results/sessions-summary.json]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const dir = new URL('./results/sessions/', import.meta.url)
const sessions = readdirSync(dir).filter(file => file.endsWith('.json') && !file.startsWith('.')).map(file => JSON.parse(readFileSync(new URL(file, dir), 'utf8')))
const turns = sessions.flatMap(session => session.turns.map(turn => ({ session: session.name, ...turn }))).filter(turn => turn.verdict && turn.verdict.result !== 'excluded')
const rate = (list, ok = turn => turn.verdict.result === 'pass') => list.length ? `${list.filter(ok).length}/${list.length} (${(100 * list.filter(ok).length / list.length).toFixed(1)}%)` : '-'
const partialOk = turn => turn.verdict.result !== 'fail'
const byType = type => turns.filter(turn => turn.verdict.type === type)
// 사실 오류: 실제로 있는 업무·회의를 없다고 하거나(false-none) 틀린 값·조건 밖 원문을 사실처럼 답한 경우. SQL로 확인해 기록합니다.
const factErrors = turns.filter(turn => turn.verdict.factError || /사실 오류/u.test(turn.verdict.note))
const ms = turns.map(turn => turn.ms).sort((a, b) => a - b)
const summary = {
  sessions: sessions.length, judgedTurns: turns.length, excludedTurns: sessions.flatMap(s => s.turns).filter(t => t.verdict?.result === 'excluded').length,
  overallPass: rate(turns), overallPassOrPartial: rate(turns, partialOk),
  firstResponse: rate(byType('first')), firstResponsePassOrPartial: rate(byType('first'), partialOk),
  followup: rate(byType('followup')), retryRecovery: rate(byType('retry')),
  repeatedErrors: turns.filter(turn => turn.verdict.repeat).length, factErrors: factErrors.length,
  latencyMs: { p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)], max: ms.at(-1) },
  perSession: sessions.map(session => ({ name: session.name, results: session.turns.map(turn => ({ pass: 'P', partial: '~', fail: 'F', excluded: 'x' })[turn.verdict?.result] ?? '-').join('') })),
}
console.log(JSON.stringify(summary, null, 1))
const out = process.argv.indexOf('--out')
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify({ summary, turns: turns.map(({ session, n, question, mode, outcome, kind, ms, verdict }) => ({ session, n, question, route: `${mode}:${kind ?? ''}:${outcome}`, ms, verdict })) }, null, 1))
