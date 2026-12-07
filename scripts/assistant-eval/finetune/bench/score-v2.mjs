// 오프라인 채점기 v2(2026-12-04): 스키마 v2 모델에 서버와 같은 입력(planMessagesV2: 시스템 + 이름 목록 + 별칭 + 이전 조건)을 주고,
// 나온 요청을 확정 정답(rounds/<세트>/gold.json)의 대안 중 하나와 같은지 본다. 기간은 날짜로 풀어 비교한다(rounds/gold-lib.mjs).
// 후속 턴의 이전 조건은 정답 첫 대안으로 준다(teacher forcing: 턴마다 이해력만 잰다). 서버처럼 후속 질문(followsUp)일 때만 보인다.
// --second: 서버처럼 두 번째 해석(표본 추출)을 받아 뜻이 다르면 ‘경고’로 센다 → 경고 없이 틀린 턴(질문 이해 단계 기준) 비율.
// 사용: node bench/score-v2.mjs <ollama 모델> [R1,R2,R3,persona] [--second] [--limit N]
// 결과: bench/results/score-v2-<모델>-<날짜시각>.json(턴별 질문·정답·모델 답·차이)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { planMessagesV2, planSchemaV2, serverContextV2, turnRecordV2, shownContextV2 } from '../../../../backend-next/team/assistant-llm-v2.mjs'
import { followsUp, ollamaChat } from '../../../../backend-next/team/assistant-llm-path.mjs'
import { companyAliasesFor, personAliasesFor } from '../../../../backend-next/team/assistant-aliases.mjs'
import { TODAY, diff, resolve, sameRequests, rangeObj } from './rounds/gold-lib.mjs'

process.env.OLLAMA_URL ??= 'http://127.0.0.1:11434'
const args = process.argv.slice(2)
const model = args[0] ?? 'qwen2.5:3b'
const sets = (args[1] && !args[1].startsWith('--') ? args[1] : 'R1,R2,R3,persona').split(',')
const SECOND = args.includes('--second')
// --limit N: 세트마다 앞 N문항만(채점기 확인용)
// --ids A,B,...: 이 문항(대화 id)만 채점(유형별 표본 채점용, 2026-12-07)
const IDS = args.includes('--ids') ? new Set(args[args.indexOf('--ids') + 1].split(',')) : null
const LIMIT = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity
// --examples K: 예시 찾아주기 실험(bench/fewshot.mjs). 비슷한 학습 예시 K개를 프롬프트에 넣는다. 없으면 기존과 같은 프롬프트.
const EXAMPLES = args.includes('--examples') ? Number(args[args.indexOf('--examples') + 1]) : 0
const fewshot = EXAMPLES ? await import('./fewshot.mjs') : null
const pool = fewshot ? await fewshot.loadPool() : null
if (pool) console.error(`예시 후보 ${pool.rows.length}개(평가 질문과 같은 문장 ${pool.excludedEval}개 뺌)`)
const here = new URL('./', import.meta.url)
const { companies, people } = JSON.parse(readFileSync(new URL('rounds/names-db.json', here), 'utf8'))
const companyAliases = companyAliasesFor(companies), personAliases = personAliasesFor(people)
const read = (set, file) => readFileSync(new URL(`rounds/${set}/${file}`, here), 'utf8')

async function plan(question, shown, second = false) {
  let messages = planMessagesV2(question, { companies, context: shown, people, companyAliases, personAliases }), examples = null
  if (pool) {
    const found = await fewshot.retrieve(pool, question, { hasContext: Boolean(shown), k: EXAMPLES })
    messages = fewshot.withExamples(messages, found.picked)
    examples = { top: Number(found.top.toFixed(3)), nearDropped: found.nearDropped, used: found.picked.map(p => ({ q: p.r.question, sim: Number(p.sim.toFixed(3)) })) }
  }
  const out = await ollamaChat(model, messages, planSchemaV2({ hasContext: Boolean(shown) }),
    second ? { temperature: 0.7, seed: 7 } : undefined)
  const requests = Array.isArray(out.value?.requests) ? out.value.requests.filter(r => r && typeof r === 'object' && r.action) : []
  return { requests, ms: out.ms, formatError: Boolean(out.formatError) || !requests.length, ...(examples ? { examples } : {}) }
}

const rows = [], summary = {}
for (const set of sets) {
  const questions = new Map(read(set, 'questions.jsonl').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(q => [q.id, q]))
  const gold = JSON.parse(read(set, 'gold.json')).filter(conv => !IDS || IDS.has(conv.id)).slice(0, LIMIT)
  const s = summary[set] = { turns: 0, correct: 0, formatErrors: 0, warned: 0, wrongUnwarned: 0, byAction: {}, ms: [] }
  for (const conv of gold) {
    let record = null, prevRanges = []
    for (const [i, turn] of conv.turns.entries()) {
      const q = turn.q
      const shownRecord = record && followsUp(q) ? record : null
      const shown = shownContextV2(shownRecord)
      const got = await plan(q, shown)
      // 모델 답: 서버처럼 period_text를 원문으로 읽어 날짜로(이전 조건은 서버 기록에서)
      const mine = got.requests.map((r, j) => resolve(r, { question: q, context: serverContextV2(shownRecord, j), prev: prevRanges[j] ?? prevRanges.at(-1) ?? null }))
      const alts = turn.accept.map(alt => alt.map((r, j) => resolve(r, { prev: prevRanges[j] ?? prevRanges.at(-1) ?? null })))
      const ok = !got.formatError && alts.some(a => sameRequests(a, mine))
      let warned = false
      if (SECOND && !got.formatError) {
        const again = await plan(q, shown, true)
        const theirs = again.requests.map((r, j) => resolve(r, { question: q, context: serverContextV2(shownRecord, j), prev: prevRanges[j] ?? prevRanges.at(-1) ?? null }))
        warned = !sameRequests(theirs, mine)
      }
      const action = turn.accept[0][0].action
      const a = s.byAction[action] ??= { turns: 0, correct: 0 }
      s.turns++; a.turns++; s.ms.push(got.ms)
      if (ok) { s.correct++; a.correct++ }
      if (got.formatError) s.formatErrors++
      if (warned) s.warned++
      if (!ok && !warned) s.wrongUnwarned++
      rows.push({ set, id: conv.id, turn: i + 1, q, ok, warned, formatError: got.formatError, ms: got.ms, model: got.requests, gold: turn.accept[0], ...(got.examples ? { examples: got.examples } : {}),
        ...(ok ? {} : { diff: alts[0].length === mine.length ? alts[0].flatMap((r, j) => diff(r, mine[j]).map(k => `${k}: 정답=${JSON.stringify(r[k])} 모델=${JSON.stringify(mine[j][k])}`)) : [`요청 수: 정답 ${alts[0].length} 모델 ${mine.length}`] }) })
      console.log(`${ok ? 'O' : 'X'}${warned ? '!' : ' '} ${set} ${conv.id}#${i + 1} ${q}${ok ? '' : `\n     ${rows.at(-1).diff.join(' | ')}`}`)
      // 다음 턴 이전 조건 = 정답 첫 대안(서버 기록 모양)
      const first = turn.accept[0]
      if (!['ask', 'unsupported'].includes(first[0].action)) {
        record = turnRecordV2(first.map(r => ({ ...r, ...(r.period_range ? { period: 'none' } : {}) })), { today: TODAY })
        if (record) record.requests.forEach((r, j) => { if (first[j]?.period_range) r.period_range = `${first[j].period_range[0] ?? ''}~${first[j].period_range[1] ?? ''}` })
        prevRanges = alts[0].map(r => rangeObj(r.range))
      }
    }
  }
}
const median = xs => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0
console.log(`\n모델 ${model}${SECOND ? ' (두 번째 해석 포함)' : ''}`)
for (const [set, s] of Object.entries(summary)) {
  console.log(`${set}: 정답 ${s.correct}/${s.turns} = ${(s.correct / s.turns * 100).toFixed(1)}%, 형식 오류 ${s.formatErrors}, 응답 중앙값 ${median(s.ms)}ms${SECOND ? `, 경고 ${s.warned}, 경고 없이 틀림 ${s.wrongUnwarned} = ${(s.wrongUnwarned / s.turns * 100).toFixed(1)}%` : ''}`)
  console.log('   ', Object.entries(s.byAction).map(([k, v]) => `${k} ${v.correct}/${v.turns}`).join(' · '))
}
mkdirSync(new URL('results/', here), { recursive: true })
const out = new URL(`results/score-v2-${model.replace(/[:/]/gu, '_')}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/gu, '')}.json`, here)
writeFileSync(out, JSON.stringify({ model, sets, second: SECOND, today: TODAY, ...(EXAMPLES ? { examples: EXAMPLES, near: fewshot.NEAR } : {}), summary: Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, { ...v, ms: undefined, medianMs: median(v.ms) }])), rows }, null, 1))
console.log('saved', out.pathname)
