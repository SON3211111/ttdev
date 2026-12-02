// 에이전트 대화 화면 브라우저 확인(localhost:15174, Edge). 인증값은 프로세스 안에서만 쓴다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node with-demo-auth.mjs agent-browser.mjs [스크린샷 폴더]
// 확인: ① 명확한 질문 즉시 답변 ② 잘못된 첫 해석의 자동 복구(복수 업체 제외) ③ 필요한 것만 묻고 선택지로 이어서 답변 ④ 이전 대화 표시 ⑤ 보조 기능은 접힘
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const out = process.argv[2] ?? 'results/agent-20261201/browser'
mkdirSync(out, { recursive: true })
const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const me = sql(`SELECT id, team_id AS team FROM team_users WHERE email=N'${email}'`)[0]
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const open = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${me.team} AND w.status<>'DONE'`)[0].n
const progressNoKtPosco = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${me.team} AND w.status='IN_PROGRESS'
  AND REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (N'KT',N'포스코DX')`)[0].n

const browser = await chromium.launch({ channel: 'msedge' })
const results = []
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
page.setDefaultTimeout(15000)
const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
assert.equal(login.status(), 200)
await page.goto(base + '/#assistant')
async function waitAnswer(trigger) {
  const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST', { timeout: 45000 })
  await trigger()
  const res = await response
  assert.equal(res.status(), 200)
  await page.locator('.sw-assistant-answer').waitFor()
  await page.locator('.sw-assistant-pending').waitFor({ state: 'detached' }).catch(() => {})
  return res.json()
}
const ask = question => waitAnswer(async () => {
  await page.locator('#assistant-question').fill(question)
  await page.getByRole('button', { name: '질문하기', exact: true }).click()
})
async function check(name, work) {
  try { results.push({ name, passed: true, ...await work() }) } catch (error) { results.push({ name, passed: false, error: String(error.message).slice(0, 300) }) }
  await page.screenshot({ path: `${out}/${results.length}-${name.replace(/[^\p{L}\p{N}]+/gu, '-')}.png`, fullPage: true })
}

await check('명확한 질문 즉시 답변', async () => {
  const data = await ask('우리 팀 미완료 업무 알려줘')
  const text = await page.locator('.sw-assistant-answer .sw-assistant-answer-text').innerText()
  assert.match(text, new RegExp(`미완료 업무는 ${open}건입니다`, 'u'))
  assert.equal(data.workSummary.total, open)
  assert.match(await page.locator('.sw-assistant-verify').innerText(), /독립 SQL 건수 \d+건 일치/u)
  assert.equal(await page.locator('.sw-assistant-advanced').getAttribute('open'), null, '보조 기능은 접혀 있어야 함')
  assert.equal(await page.locator('#assistant-answer').innerText().then(t => t.trim()), '업무 조회')
  return { total: data.workSummary.total, sql: open }
})

await check('잘못된 첫 해석 자동 복구', async () => {
  const data = await ask('우리 팀에서 진행 중인 업무 중 KT와 포스코DX를 제외하면 몇 건이 남아?')
  const text = await page.locator('.sw-assistant-answer .sw-assistant-answer-text').innerText()
  assert.match(text, new RegExp(`KT와 포스코DX를 제외하면 ${progressNoKtPosco}건이 남습니다`, 'u'))
  assert.equal(data.agent.status, 'REPAIR')
  // 자동 복구 내역은 기본 화면에 없고, 접힌 해석 상세를 열어야 보인다.
  assert.equal(await page.locator('.sw-assistant-repair').isVisible(), false)
  await page.locator('.sw-assistant-advanced > summary').click()
  assert.match(await page.locator('.sw-assistant-repair').innerText(), /제외할 업체/u)
  assert.equal(await page.locator('.sw-assistant-choices').count(), 0, '확인 질문 없이 답해야 함')
  // 이전 대화가 대화 흐름으로 남아 있다.
  assert.match(await page.locator('.sw-assistant-history').innerText(), /우리 팀 미완료 업무 알려줘/u)
  return { total: data.workSummary.total, sql: progressNoKtPosco, repairs: data.agent.repairs }
})

await check('필요한 것만 확인 후 이어서 답변', async () => {
  const asked = await ask('우리 팀에서 요즘 일이 너무 몰리는 것 같은데 정리해 줘')
  assert.equal(asked.agent.status, 'CLARIFY')
  const choices = page.locator('.sw-assistant-answer .sw-assistant-choices button')
  assert.deepEqual(await choices.allInnerTexts(), ['담당자별 업무 부담', '날짜별 일정 집중도', '둘 다 확인'])
  const data = await waitAnswer(() => page.getByRole('button', { name: '둘 다 확인', exact: true }).click())
  const text = await page.locator('.sw-assistant-answer .sw-assistant-answer-text').innerText()
  assert.match(text, /업무량 분석[\s\S]*스마트 일정/u)
  assert.equal(data.verification.status, 'verified')
  // 자연어 답도 같은 경로: 다시 묻고 "날짜별로 봐줘"
  await ask('우리 팀 일이 몰리는지 봐줘')
  const typed = await ask('날짜별로 봐줘')
  assert.equal(typed.run.feature, 'schedule')
  return { first: asked.answer, merged: data.run.title, typed: typed.run.title }
})

await check('조건 바꾸기 보조 기능은 펼쳐서 사용', async () => {
  await ask('우리 팀 미완료 업무 알려줘')
  await page.locator('.sw-assistant-advanced > summary').click()
  await page.getByRole('button', { name: /실행 기능 · 업무 조회/u }).waitFor()
  assert.ok(await page.locator('.sw-assistant-conditions').isVisible())
  return {}
})

const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } })
await mobile.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
await mobile.goto(base + '/#assistant')
await mobile.locator('#assistant-question').fill('우리 팀 완료율 알려줘')
await mobile.getByRole('button', { name: '질문하기', exact: true }).click()
await mobile.locator('.sw-assistant-answer .sw-assistant-answer-text').waitFor()
const mobileText = await mobile.locator('.sw-assistant-answer .sw-assistant-answer-text').innerText()
results.push({ name: '390px 완료율 답변', passed: /완료율은 [\d.]+%입니다/u.test(mobileText) && !/율는/u.test(mobileText), text: mobileText.slice(0, 160) })
await mobile.screenshot({ path: `${out}/${results.length}-mobile.png`, fullPage: true })
await browser.close()
writeFileSync(`${out}/result.json`, JSON.stringify({ today, results }, null, 1))
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? ' — ' + r.error : ''}`)
console.log(JSON.stringify({ passed: results.filter(r => r.passed).length, total: results.length }))
process.exit(results.every(r => r.passed) ? 0 : 1)
