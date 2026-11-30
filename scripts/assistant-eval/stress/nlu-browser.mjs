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

  // 조건 칩(실행 Query Plan): 상태 칩을 눌러 값을 바꾸면 질문을 다시 해석하지 않고 Plan 수정으로 재조회한다.
  const conditions = page.locator('.sw-assistant-conditions')
  const answerText = async () => { await page.locator('.sw-assistant-answer-text').first().waitFor(); return (await page.locator('.sw-assistant-answer-text').first().textContent()) ?? '' }
  const editVia = async action => { const sent = page.waitForResponse(r => r.url().endsWith('/api/team/assistant')); await action(); const r = await sent; return { body: r.request().postDataJSON(), engine: r.headers()['x-assistant-engine'], text: await answerText() } }
  check('조회 조건 칩 표시', await conditions.isVisible(), (await conditions.locator('li').allTextContents()).join(' / ').slice(0, 160))
  await conditions.locator('li').filter({ hasText: '상태' }).locator('.sw-assistant-chip').click()
  const edited = await editVia(() => conditions.locator('.sw-assistant-editor').getByRole('button', { name: '미완료' }).click())
  check('칩 수정은 Query Plan 직접 수정으로 재전송', edited.body.plan?.domain === 'work' && edited.body.edit?.[0]?.field === 'status' && edited.body.edit[0].value === 'open' && edited.engine === 'plan-edit')
  check(`수정 후 미완료 = 독립 SQL ${open}`, new RegExp(`${open}건`).test(edited.text), edited.text.split('\n')[0])
  await page.screenshot({ path: `${shots}/2-corrected.png` })
  const removed = await editVia(() => conditions.getByRole('button', { name: '기간 조건 빼기' }).click())
  const noPeriod = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t1} AND w.status<>'DONE'`)[0].n
  check(`기간 칩 ✕ 후 기간 없는 미완료 = 독립 SQL ${noPeriod}`, removed.body.edit?.[0]?.op === 'remove' && new RegExp(`${noPeriod}건`).test(removed.text), removed.text.split('\n')[0])
  await conditions.getByRole('button', { name: /조건 추가/ }).click()
  await conditions.locator('.sw-assistant-editor').getByRole('button', { name: '제외 조건' }).click()
  await conditions.locator('.sw-assistant-editor input').fill('삼성')
  const excluded = await editVia(() => conditions.locator('.sw-assistant-editor').getByRole('button', { name: '추가' }).click())
  const withoutSamsung = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t1} AND w.status<>'DONE' AND CHARINDEX(N'삼성',w.title)=0 AND CHARINDEX(N'삼성',ISNULL(w.company,N'')+ISNULL(w.notes,N''))=0`)[0].n
  check(`제외 조건 추가 후 건수(독립 SQL 참고 ${withoutSamsung})`, excluded.body.edit?.[0]?.field === 'exclude' && /삼성.*제외/u.test(await conditions.textContent()), excluded.text.split('\n')[0])
  await page.screenshot({ path: `${shots}/2b-conditions.png` })
  const followup = await ask('그중 진행 중인 것만')
  check('수정한 조건 위에서 자연어 후속 질문', /진행 중/u.test(followup) && /삼성.*제외/u.test(await conditions.textContent().catch(() => '')), followup.split('\n')[0])

  // 앞 대화의 조건이 없는 새 대화에서 확인(문맥이 있으면 이어지는 질문으로 처리되는 것이 맞다).
  await page.reload()
  await page.getByRole('button', { name: 'AI 비서 열기' }).click()
  const vague = await ask('기술영업 2팀 거')
  const choices = page.getByRole('group', { name: '선택지' })
  check('모호한 질문에 선택지 제공', await choices.isVisible(), vague.split('\n')[0])
  const picked = await editVia(() => choices.getByRole('button', { name: '업무 조회' }).click())
  check('선택지 응답으로 조건 확정 후 실행', picked.body.override?.domain === 'work' && /업무 \d+건/u.test(picked.text), picked.text.split('\n')[0])
  await page.screenshot({ path: `${shots}/2c-choice.png` })

  // 실행 전 확인(Plan 구조): 제외 + AI가 정한 상태 → 조건을 보여주고 '이 조건으로 조회'를 누르면 Plan 그대로 실행
  const explicit = await ask('기술영업 1팀 대기 중인 업무에서 삼성전자 쪽 제외하면 몇 건이지')
  const waitingNoSamsung = sql(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${t1} AND w.status='WAITING' AND CHARINDEX(N'삼성전자',w.title)=0 AND CHARINDEX(N'삼성전자',ISNULL(w.notes,N''))=0`)[0].n
  check(`명시 상태 + 제외는 바로 실행 = 독립 SQL ${waitingNoSamsung}`, new RegExp(`${waitingNoSamsung}건`).test(explicit), explicit.split('\n').slice(-1)[0])
  const pre = await ask('기술영업 1팀 남은 일 중 삼성전자 빼고 견적 관련 기한 지난 것')
  const preConditions = (await conditions.textContent().catch(() => '')) ?? ''
  check('복합 조건은 실행 전 확인(조건·출처 표시)', /조회할까요/u.test(pre) && /삼성전자/u.test(preConditions) && /AI 해석|직접 지정|기본값/u.test(preConditions), pre.split('\n')[0])
  const confirmed = await editVia(() => choices.getByRole('button', { name: '이 조건으로 조회' }).click())
  check('확인 후 같은 Plan으로 실행', confirmed.engine === 'plan-edit' && /건/u.test(confirmed.text), confirmed.text.split('\n')[0])

  // AI 기능 직접 실행(자연어 없이): 기능 선택 → 조건 선택 → 실행
  await page.getByRole('button', { name: '기능 선택' }).click()
  const panel = page.locator('.sw-assistant-features')
  await panel.getByRole('button', { name: '업무 통계' }).click()
  const direct = page.waitForResponse(r => r.url().endsWith('/api/team/assistant/run'))
  await panel.getByRole('button', { name: /업무 통계 실행/ }).click()
  const directRes = await direct
  const directText = await answerText()
  check('기능 직접 실행(업무 통계)', directRes.ok() && /업무 건수/u.test(directText), directText.split('\n')[0])
  await page.getByRole('button', { name: '조건 바꿔서 다시 실행' }).click()
  await panel.getByRole('button', { name: '지연 위험' }).click()
  const risk = page.waitForResponse(r => r.url().endsWith('/api/team/assistant/run'))
  await panel.getByRole('button', { name: /지연 위험 실행/ }).click()
  await risk
  const riskText = await answerText()
  check('기능 직접 실행(지연 위험)', /지연 위험/u.test(riskText), riskText.split('\n')[0])
  await page.screenshot({ path: `${shots}/2d-direct.png` })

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
