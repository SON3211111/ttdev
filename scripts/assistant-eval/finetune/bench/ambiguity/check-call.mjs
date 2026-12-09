// 애매함 점검 호출 실험(2026-12-09, 후속 6). 질문 해석(planner)이 스스로 ask를 내길 기다리지 않고,
// 별도 호출로 ‘해석에 따라 조회 결과가 달라지는 말이 있나’를 묻는다. 두 번째 해석 호출을 이것으로 바꿀지 정하는 근거를 잰다.
// 사용(저장소 루트): node scripts/assistant-eval/finetune/bench/ambiguity/check-call.mjs [모델=qwen2.5:7b] [--url http://127.0.0.1:11434]
// 지표: 애매(ask) 문항을 애매하다고 본 비율, 분명한 문항(default·대표 30턴 첫 턴)을 애매하다고 본 비율(불필요한 확인 후보).
// 대표 30턴은 정답이 하나로 정해진 문항이라 ‘분명함’ 쪽으로 센다(후속 턴은 앞 대화가 필요해 뺀다).
import { readFileSync, writeFileSync } from 'node:fs'
import { GLOSSARY } from '../../../../../backend-next/team/assistant-glossary.mjs'

const args = process.argv.slice(2)
const model = args.find(a => !a.startsWith('--')) ?? 'qwen2.5:7b'
const url = args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://127.0.0.1:11434'
const here = new URL('./', import.meta.url)
const set = JSON.parse(readFileSync(new URL('set.json', here), 'utf8')).items
const rep30 = JSON.parse(readFileSync(new URL('../rep30/gold.json', here), 'utf8')).map(c => ({ id: c.id, q: c.turns[0].q, expect: c.turns[0].accept[0][0].action === 'ask' ? 'ask' : 'clear' }))

const defaults = GLOSSARY.filter(g => g.handling === 'default').map(g => `- ${g.expression}: ${g.default}`).join('\n')
const system = `너는 사내 업무 비서의 질문 점검기다. 오늘은 2026-12-04(금)이다. 사용자는 평가검증팀 소속이다.
비서는 업무·회의록·업무보고·조직 정보를 조회한다. 질문을 조회 조건(기간, 날짜 기준, 부서, 담당자, 업체, 상태, 결재 상태)으로 바꿀 때
해석에 따라 조회 결과가 달라지는 말이 있으면 ambiguous를 true로 하고, 그 말(phrase)과 가능한 해석(options, 2~3개)을 적는다.
다음은 규칙으로 기본값이 정해져 있어 애매하지 않다:
${defaults}
- 등록된 부서 이름이 하나로 정해지는 경우, 날짜가 분명한 경우
말투·맞춤법·줄임말은 애매함이 아니다. 분명하면 ambiguous는 false, phrase는 빈 문자열, options는 빈 배열이다.`
const schema = { type: 'object', properties: { ambiguous: { type: 'boolean' }, phrase: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['ambiguous', 'phrase', 'options'] }

const rows = []
for (const item of [...set.map(i => ({ id: i.id, q: i.q, expect: i.expect })), ...rep30]) {
  const t = performance.now()
  const res = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: false, format: schema, options: { temperature: 0, seed: 1, num_ctx: 4096 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: item.q }] }) })
  const content = (await res.json()).message?.content ?? ''
  let out = null
  try { out = JSON.parse(content) } catch { out = null }
  rows.push({ ...item, flagged: out?.ambiguous === true, phrase: out?.phrase ?? '', options: out?.options ?? [], ms: Math.round(performance.now() - t), raw: out ? undefined : content })
  console.error(`${item.id} ${item.expect} → ${out ? (out.ambiguous ? `애매: ${out.phrase}` : '분명') : '형식 오류'} (${Math.round(performance.now() - t)}ms)`)
}
const rate = (list, f) => `${list.filter(f).length}/${list.length}`
const askItems = rows.filter(r => r.expect === 'ask'), eitherItems = rows.filter(r => r.expect === 'either')
const clearItems = rows.filter(r => r.expect === 'default' || r.expect === 'clear')
const summary = { model, '애매(ask)를 애매로': rate(askItems, r => r.flagged), '애매할 수 있음(either)을 애매로': rate(eitherItems, r => r.flagged),
  '분명(default·대표30)을 애매로': rate(clearItems, r => r.flagged), '형식 오류': rows.filter(r => r.raw !== undefined).length,
  '중앙값 ms': rows.map(r => r.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)] }
writeFileSync(new URL(`../results/ambiguity-check-${model.replace(/[:/]/g, '_')}.json`, here), JSON.stringify({ summary, system, rows }, null, 1))
console.log(JSON.stringify(summary))
