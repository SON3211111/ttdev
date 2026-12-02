// P0-CONTEXT-REF-01 브라우저 확인(localhost:15174, Edge, 실제 로그인). 화면이 직접 보내는 context·references로 F01~F05 연속 대화를 실행한다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node with-demo-auth.mjs context-browser.mjs [결과 폴더]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const out = process.argv[2] ?? 'results/context-20261202/browser'
mkdirSync(out, { recursive: true })
const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const T = sql(`SELECT team_id AS team FROM team_users WHERE email=N'${email}'`)[0].team
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const company = name => `REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name}'`
const turns = [
  { q: '우리 팀 KT 미완료 업무 알려줘', want: ids(`w.status<>'DONE' AND ${company('KT')}`) },
  { q: '포스코DX는?', want: ids(`w.status<>'DONE' AND ${company('포스코DX')}`) },
  { q: '그중 대기는?', want: ids(`w.status='WAITING' AND ${company('포스코DX')}`) },
  { q: '업체 조건 빼고 우리 팀 대기 업무 보여줘', want: ids(`w.status='WAITING'`), notText: /반영하지 못했습니다/u },
  { q: '방금 찾은 업무 원문 전부 보여줘', want: ids(`w.status='WAITING'`), text: /직전에 조회한 조건/u },
]
const browser = await chromium.launch({ channel: 'msedge' })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
page.setDefaultTimeout(15000)
const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
assert.equal(login.status(), 200)
await page.goto(base + '/#assistant')
const results = []
for (const [i, t] of turns.entries()) {
  try {
    const sent = page.waitForRequest(r => r.url().endsWith('/api/team/assistant') && r.method() === 'POST', { timeout: 45000 })
    const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST', { timeout: 45000 })
    await page.locator('#assistant-question').fill(t.q)
    await page.getByRole('button', { name: '질문하기', exact: true }).click()
    const request = JSON.parse((await sent).postData() ?? '{}')
    const res = await response
    assert.equal(res.status(), 200)
    const data = await res.json()
    await page.locator('.sw-assistant-pending').waitFor({ state: 'detached' }).catch(() => {})
    const shownText = await page.locator('.sw-assistant-answer').last().innerText()
    const got = (data.sources ?? []).map(s => Number(s.route.match(/work\/(\d+)/u)?.[1])).sort((a, b) => a - b)
    assert.equal(data.workSummary?.total, t.want.length, `total ${data.workSummary?.total} ≠ SQL ${t.want.length}`)
    assert.deepEqual(got, t.want, 'ID 집합 불일치')
    if (t.text) assert.match(shownText, t.text)
    if (t.notText) assert.doesNotMatch(shownText, t.notText)
    results.push({ turn: i + 1, q: t.q, passed: true, ids: got, sentReferences: request.references?.length ?? 0, sentContext: Boolean(request.context), verification: data.verification?.status ?? null })
  } catch (error) {
    results.push({ turn: i + 1, q: t.q, passed: false, error: String(error.message).slice(0, 300) })
  }
  await page.screenshot({ path: `${out}/F0${i + 1}.png`, fullPage: true })
}
await browser.close()
const summary = { base, browser: 'msedge', account: 'team5.member1', passed: `${results.filter(r => r.passed).length}/${results.length}` }
writeFileSync(`${out}/context-browser.json`, JSON.stringify({ summary, results }, null, 1))
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} F0${r.turn} ${r.q} ${r.passed ? `ids=${r.ids.join(',')} refs=${r.sentReferences} ctx=${r.sentContext} verif=${r.verification}` : r.error}`)
console.log(JSON.stringify(summary))
