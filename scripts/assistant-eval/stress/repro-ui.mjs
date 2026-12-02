// 화면 오류 재현: 질문을 보내고 콘솔 오류·페이지 예외·화면 상태를 기록한다.
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
const questions = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const errors = []
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)) })
page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 300)))
await page.goto('http://localhost:15174')
await page.getByRole('button', { name: '로그인', exact: true }).first().click()
await page.locator('input[name=email]').fill('ceo@example.test')
await page.locator('input[name=password]').fill(process.env.STRESS_PASSWORD)
await page.locator('button[type=submit]').filter({ hasText: '로그인' }).click()
await page.waitForResponse(r => r.url().endsWith('/api/team/auth/login'))
await page.getByRole('button', { name: '테크 열기' }).click()
for (const q of questions) {
  const before = errors.length
  const res = page.waitForResponse(r => r.url().endsWith('/api/team/assistant'), { timeout: 30000 })
  await page.locator('#assistant-question').fill(q)
  await page.getByRole('button', { name: '질문하기' }).click()
  const r = await res
  await page.waitForTimeout(800)
  const dialogVisible = await page.locator('#assistant-question').isVisible().catch(() => false)
  const answer = (await page.locator('.sw-assistant-answer-text').first().textContent().catch(() => null)) ?? '(답변 영역 없음)'
  console.log(`■ ${q} | HTTP ${r.status()} | 입력창 표시=${dialogVisible} | ${answer.slice(0, 80).replace(/\n/g, ' ')}`)
  for (const e of errors.slice(before)) console.log('   ' + e)
  if (!dialogVisible) { await page.screenshot({ path: 'results/nlu-s0/browser/crash.png' }); break }
}
await browser.close()
