// P0-FOLLOWUP-SCOPE-01 브라우저 확인(localhost:15174, Edge, 실제 로그인). 사례마다 새 화면에서 준비 대화 3턴 후 질문한다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node with-demo-auth.mjs scope-browser.mjs [결과 폴더]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const out = process.argv[2] ?? 'results/scope-20261202/browser'
mkdirSync(out, { recursive: true })
const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const T = sql(`SELECT team_id AS team FROM team_users WHERE email=N'${email}'`)[0].team
const A = sql(`SELECT w.assignee_id AS a FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.status<>'DONE' AND w.due_date BETWEEN '2026-10-08' AND '2026-10-09' AND REPLACE(ISNULL(w.company,N''),N' ',N'')=N'KT'`)[0].a
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND w.assignee_id=${A} AND w.status<>'DONE' AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const setup = ['우리 팀 2026년 10월 8일부터 9일까지 미완료 업무 목록을 알려줘.', '그중 KT 업무만 보여줘.', '그 업무 담당자 알려줘.']
const cases = [
  { id: 'E01', q: '그 담당자 미완료 업무를 다 보여줘.', want: ids('1=1') },
  { id: 'E02', q: '그 담당자의 업체 조건을 빼고 미완료 업무를 알려줘.', want: ids("w.due_date BETWEEN '2026-10-08' AND '2026-10-09'") },
  { id: 'E03', q: '업체 조건은 빼고 2026년 11월 1일부터 30일까지 그 담당자의 미완료 업무를 보여줘.', want: ids("w.due_date BETWEEN '2026-11-01' AND '2026-11-30'") },
]
const browser = await chromium.launch({ channel: 'msedge' })
const results = []
for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15000)
  try {
    const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
    assert.equal(login.status(), 200)
    await page.goto(base + '/#assistant')
    let data
    for (const q of [...setup, c.q]) {
      const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST', { timeout: 45000 })
      await page.locator('#assistant-question').fill(q)
      await page.getByRole('button', { name: '질문하기', exact: true }).click()
      const res = await response
      assert.equal(res.status(), 200)
      data = await res.json()
      await page.locator('.sw-assistant-pending').waitFor({ state: 'detached' }).catch(() => {})
    }
    const got = (data.sources ?? []).map(s => Number(s.route.match(/work\/(\d+)/u)?.[1])).sort((a, b) => a - b)
    assert.equal(data.workSummary?.total, c.want.length, `total ${data.workSummary?.total} ≠ SQL ${c.want.length}`)
    assert.deepEqual(got, c.want, 'ID 집합 불일치')
    results.push({ id: c.id, passed: true, ids: got, verification: data.verification?.status ?? null, answer: String(data.answer).split('\n')[0] })
  } catch (error) {
    results.push({ id: c.id, passed: false, error: String(error.message).slice(0, 300) })
  }
  await page.screenshot({ path: `${out}/${c.id}.png`, fullPage: true })
  await page.close()
}
await browser.close()
const summary = { base, browser: 'msedge', account: 'team5.member1', passed: `${results.filter(r => r.passed).length}/${results.length}` }
writeFileSync(`${out}/scope-browser.json`, JSON.stringify({ summary, results }, null, 1))
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} ${r.passed ? `ids=${r.ids.join(',')} | ${r.answer}` : r.error}`)
console.log(JSON.stringify(summary))
