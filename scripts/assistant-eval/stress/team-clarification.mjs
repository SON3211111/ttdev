// Verify a team clarification against read-only demo SQL through the API and the UI.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'

const origin = process.env.STRESS_FRONTEND ?? 'http://localhost:15174'
const password = process.env.STRESS_PASSWORD
assert.ok(password, 'Missing demo authentication fixture')
const credentials = { email: 'ceo@example.test', password }
const first = '개발팀 미완료 업무 건수 알려줘'
const original = '솔루션개발 2팀 말하는 거야.'
const variation = '솔루션개발 2팀을 말하는 거예요.'
const { teamId, total, progress, waiting } = sql(`SELECT t.id AS teamId,
  COUNT(w.id) AS total, SUM(CASE WHEN w.status='IN_PROGRESS' THEN 1 ELSE 0 END) AS progress,
  SUM(CASE WHEN w.status='WAITING' THEN 1 ELSE 0 END) AS waiting
  FROM teams t JOIN team_work w ON t.id=w.team_id
  WHERE REPLACE(t.name,' ','')=N'솔루션개발2팀' AND w.personal_owner_id IS NULL AND w.status<>'DONE'
  GROUP BY t.id`)[0]
assert.ok(total && progress && waiting, 'Insufficient demo fixtures')

function check(data) {
  assert.ok(!data.clarification && data.context?.team, 'Expected a resolved team')
  assert.equal(data.context.status, 'open')
  assert.equal(data.workSummary?.total, total)
  assert.deepEqual(data.workSummary?.byStatus, { done: 0, progress, waiting })
  assert.deepEqual(data.sources, [])
  assert.match(data.answer, new RegExp(`미완료 업무 ${total}건`))
}

async function post(route, body, cookie) {
  const response = await fetch(`http://127.0.0.1:18160/api/team/${route}`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  })
  assert.ok(response.ok, `HTTP ${response.status}`)
  return response
}

if (process.argv[2] === 'browser') {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage()
    let pageErrors = 0
    page.on('pageerror', () => pageErrors++)
    await page.goto(origin)
    await page.getByRole('button', { name: '로그인', exact: true }).first().click()
    await page.locator('input[name=email]').fill(credentials.email)
    await page.locator('input[name=password]').fill(password)
    const login = page.waitForResponse(r => r.url().endsWith('/api/team/auth/login'))
    await page.locator('button[type=submit]').filter({ hasText: '로그인' }).click()
    assert.ok((await login).ok(), 'Browser login failed')
    await page.getByRole('button', { name: 'AI 비서 열기' }).click()
    async function ask(question) {
      const reply = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST')
      await page.locator('#assistant-question').fill(question)
      await page.getByRole('button', { name: '질문하기' }).click()
      const response = await reply
      assert.ok(response.ok(), `HTTP ${response.status()}`)
      return response.json()
    }
    for (const question of [original, variation]) {
      assert.equal((await ask(first)).clarification?.field, 'team')
      check(await ask(question))
      await page.getByText(new RegExp(`미완료 업무 ${total}건`)).first().waitFor()
    }
    assert.equal(pageErrors, 0)
  } finally {
    await browser.close()
  }
} else {
  const login = await post('auth/login', credentials)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  for (const question of [original, variation]) {
    const initial = await (await post('assistant', { question: first }, cookie)).json()
    assert.equal(initial.clarification?.field, 'team')
    const response = await post('assistant', { question, clarification: initial.clarification }, cookie)
    check(await response.json())
    console.log(JSON.stringify({ teamId, total, progress, waiting, engine: response.headers.get('x-assistant-engine') }))
  }
}
console.log('2/2 team clarification cases')
