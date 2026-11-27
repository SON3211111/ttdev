// 학습 NLU 경로의 실제 브라우저 검증(localhost:15174). 사용: PLAYWRIGHT_MODULE_PATH=... node with-demo-auth.mjs nlu-browser.mjs [스크린샷 폴더]
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = process.env.STRESS_FRONTEND ?? 'http://localhost:15174'
const shots = process.argv[2] ?? 'results/nlu-s0/browser'
mkdirSync(shots, { recursive: true })
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + detail : ''}`) }
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const ws = shift(today, -weekday), we = shift(ws, 6)
const t1 = sql(`SELECT id FROM teams WHERE REPLACE(name,' ','')=N'기술영업1팀'`)[0].id
const open = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t1} AND w.start_date<='${we}' AND w.due_date>='${ws}' AND w.status<>'DONE'`)[0].n
const all = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t1} AND w.start_date<='${we}' AND w.due_date>='${ws}'`)[0].n

async function ask(question) {
  const done = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST')
  await page.locator('#assistant-question').fill(question)
  await page.getByRole('button', { name: '질문하기' }).click()
  await done
  await page.locator('.sw-assistant-answer-text, .sw-assistant-notice').first().waitFor()
  return (await page.locator('.sw-assistant-answer-text').first().textContent().catch(() => '')) ?? ''
}
try {
  await page.goto(base)
  await page.getByRole('button', { name: '로그인', exact: true }).first().click()
  await page.locator('input[name=email]').fill('ceo@example.test')
  await page.locator('input[name=password]').fill(process.env.STRESS_PASSWORD)
  const login = page.waitForResponse(r => r.url().endsWith('/api/team/auth/login'))
  await page.locator('button[type=submit]').filter({ hasText: '로그인' }).click()
  check('로그인', (await login).ok())
  await page.getByRole('button', { name: 'AI 비서 열기' }).click()

  const first = await ask('기술영업 1팀 이번주 업무')
  const chips = page.locator('.sw-assistant-interpretation')
  check('해석 칩 표시', await chips.isVisible(), (await chips.locator('li').allTextContents()).join(' / ').slice(0, 160))
  check(`전체 건수 = 독립 SQL ${all}`, new RegExp(`${all}건`).test(first), first.split('\n')[0])
  await page.screenshot({ path: `${shots}/1-interpretation.png` })

  const status = chips.locator('li').filter({ hasText: '상태' })
  const reask = page.waitForResponse(r => r.url().endsWith('/api/team/assistant'))
  await status.getByRole('button', { name: '미완료' }).click()
  const body = await (await reask).request().postDataJSON()
  await page.locator('.sw-assistant-answer-text').first().waitFor()
  const corrected = (await page.locator('.sw-assistant-answer-text').first().textContent()) ?? ''
  check('칩 수정은 허용 값 override로 재전송', body.override?.status === 'open' && body.question === '기술영업 1팀 이번주 업무')
  check(`수정 후 미완료 = 독립 SQL ${open}`, new RegExp(`${open}건`).test(corrected), corrected.split('\n')[0])
  await page.screenshot({ path: `${shots}/2-corrected.png` })

  const conflict = await ask('기술영업 1팀 이번 주 끝난 거 빼고 업무 몇 개야')
  check('모순 시 실행 전 확인 질문', /어느 쪽을 확인할까요|확인할까요/u.test(conflict), conflict)
  await page.screenshot({ path: `${shots}/3-clarify.png` })

  await ask('오늘도 수고했어')
  const fb = page.waitForResponse(r => r.url().endsWith('/api/team/assistant/feedback'))
  await page.getByRole('button', { name: '정확함' }).click()
  check('피드백 저장', (await fb).ok() && await page.getByText('의견을 받았습니다').isVisible())
  await page.screenshot({ path: `${shots}/4-feedback.png` })
} catch (error) {
  check('브라우저 시나리오 실행', false, error.message.split('\n')[0])
  await page.screenshot({ path: `${shots}/error.png` }).catch(() => {})
} finally { await browser.close() }
console.log(`${results.filter(r => r.ok).length}/${results.length} 통과`)
