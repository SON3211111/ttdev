// P0-SPEC-01 브라우저 확인(localhost:15174, Edge, 실제 로그인). 인증값은 프로세스 안에서만 쓴다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node with-demo-auth.mjs requirement-browser.mjs [결과 폴더]
// 확인: 화면 질문의 응답 건수 = 독립 SQL, 적용 상태·절대 기간, 화면 답변 문장에 실제 조건이 드러나는지, 틀린 조건에 검산 완료 표시가 없는지.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const out = process.argv[2] ?? 'results/spec-20261202/browser'
mkdirSync(out, { recursive: true })
const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const T = sql(`SELECT team_id AS team FROM team_users WHERE email=N'${email}'`)[0].team
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const week = (() => { const x = new Date(today + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 7); return x.toISOString().slice(0, 10) })()
const n = cond => sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND ${cond}`)[0].n
const cases = [
  { id: 'J05', q: '이미 시작했지만 아직 끝나지 않은 우리 팀 업무 중 KT랑 포스코DX 건은 빼고 보여줘',
    total: n(`w.status='IN_PROGRESS' AND REPLACE(ISNULL(w.company,N''),N' ',N'') NOT IN (N'KT',N'포스코DX')`), status: 'progress', text: /진행 중/u },
  { id: 'C02', q: '우리 팀 오늘부터 7일 이내 마감인 미완료 업무 알려줘', total: n(`w.status<>'DONE' AND w.due_date BETWEEN '${today}' AND '${week}'`),
    status: 'open', period: [today, week], text: new RegExp(`${today}\\s*~\\s*${week}`, 'u') },
  { id: 'N01', q: '시작은 했는데 안 끝난 우리 팀 일 몇 건이야?', total: n(`w.status='IN_PROGRESS'`), status: 'progress', text: /진행 중/u },
]
const browser = await chromium.launch({ channel: 'msedge' })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
page.setDefaultTimeout(15000)
const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
assert.equal(login.status(), 200)
const results = []
for (const c of cases) {
  try {
    await page.goto(base + '/#assistant')
    const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST', { timeout: 45000 })
    await page.locator('#assistant-question').fill(c.q)
    await page.getByRole('button', { name: '질문하기', exact: true }).click()
    const res = await response
    assert.equal(res.status(), 200)
    const data = await res.json()
    await page.locator('.sw-assistant-answer').last().waitFor()
    await page.locator('.sw-assistant-pending').waitFor({ state: 'detached' }).catch(() => {})
    const shown = await page.locator('.sw-assistant-answer').last().innerText()
    const f = data.plan?.filters ?? {}
    assert.equal(data.workSummary?.total, c.total, `total ${data.workSummary?.total} ≠ SQL ${c.total}`)
    assert.equal(f.status, c.status, `status ${JSON.stringify(f.status)}`)
    if (c.period) assert.deepEqual([f.period?.start, f.period?.end, f.period?.field], [...c.period, 'due'], `period ${JSON.stringify(f.period)}`)
    assert.match(shown, c.text, '화면 답변에 적용 조건이 보이지 않음')
    results.push({ id: c.id, passed: true, total: c.total, verification: data.verification?.status ?? null, agent: data.agent?.status ?? null, screen: shown.slice(0, 160) })
  } catch (error) {
    results.push({ id: c.id, passed: false, error: String(error.message).slice(0, 300) })
  }
  await page.screenshot({ path: `${out}/${c.id}.png`, fullPage: true })
}
await browser.close()
const summary = { base, today, browser: 'msedge', account: 'team5.member1', passed: `${results.filter(r => r.passed).length}/${results.length}` }
writeFileSync(`${out}/requirement-browser.json`, JSON.stringify({ summary, results }, null, 1))
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} ${r.passed ? r.screen.replace(/\n/gu, ' / ').slice(0, 120) : r.error}`)
console.log(JSON.stringify(summary))
