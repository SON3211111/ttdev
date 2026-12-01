import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'

const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const [truth] = sql(`SELECT COUNT(CASE WHEN w.status<>'DONE' THEN 1 END) AS openCount,
  COUNT(CASE WHEN w.status<>'DONE' AND w.due_date<=CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date) THEN 1 END) AS dueCount,
  COUNT(CASE WHEN w.status<>'DONE' AND w.due_date<CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date) THEN 1 END) AS overdueCount,
  COUNT(CASE WHEN w.status='IN_PROGRESS' AND w.company=N'SK텔레콤' THEN 1 END) AS skCount,
  COUNT(CASE WHEN w.status='DONE' AND DATEDIFF(month,w.completed_date,DATEADD(hour,9,SYSUTCDATETIME()))=1 THEN 1 END) AS month1,
  COUNT(CASE WHEN w.status='DONE' AND DATEDIFF(month,w.completed_date,DATEADD(hour,9,SYSUTCDATETIME()))=2 THEN 1 END) AS month2
  FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')`)
assert.ok(truth.openCount > truth.overdueCount && truth.dueCount > 0 && truth.month1 !== truth.month2)
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
const browser = await chromium.launch({ channel: 'msedge' })
const results = []
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
  assert.equal(login.status(), 200)
  await page.goto(base + '/#assistant')
  async function ask(question) {
    const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST')
    await page.locator('#assistant-question').fill(question)
    await page.getByRole('button', { name: '질문하기', exact: true }).click()
    const r = await response
    assert.equal(r.status(), 200)
    const data = await r.json()
    assert.ok(data.answer)
    await page.locator('.sw-assistant-answer').waitFor()
    return { data, llm: (r.headers()['x-assistant-llm'] ?? 'none').split(',').filter(x => x !== 'none').length }
  }
  async function check(id, question, outcome, verify) {
    const { data, llm } = await ask(question)
    try {
      verify(data)
      results.push({ id, outcome, llm })
    } catch {
      results.push({ id, outcome: data.clarification ? 'unnecessary-clarification' : 'unrecognized-error', llm,
        decision: data.agent?.status, clarification: data.clarification?.field })
      process.exitCode = 1
    }
  }
  const company = data => {
    assert.deepEqual(data.plan?.filters.companies, ['SK텔레콤'])
    assert.deepEqual(data.plan?.filters.excludeCompanies, [])
    assert.equal(data.plan?.filters.status, 'progress')
    assert.equal(data.workSummary?.total, truth.skCount)
  }
  const compound = (data, dueCount = truth.dueCount) => {
    assert.match(data.answer, new RegExp(`전체 · ${truth.openCount}건`, 'u'))
    assert.match(data.answer, new RegExp(`마감일[^\n]* · ${dueCount}건`, 'u'))
    assert.equal(data.sources.length, dueCount)
  }
  if (process.argv.includes('--scope-safety')) {
    const [expected] = sql(`SELECT COUNT(*) AS total FROM team_work w
      WHERE w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')
        AND w.status<>'DONE' AND w.company=N'KT'
        AND DATEDIFF(month,w.due_date,DATEADD(hour,9,SYSUTCDATETIME()))=1`)
    const scoped = data => {
      assert.equal(data.plan?.filters.team, '우리팀')
      assert.equal(data.plan?.filters.status, 'open')
      assert.equal(data.plan?.filters.period?.field, 'due')
      assert.equal(data.plan?.filters.period?.key, 'lastMonth')
      assert.equal(data.workSummary?.total, expected.total)
    }
    await check('S01a', '우리 부서 미완료 업무 전체는 몇 건이야?', 'first', data => assert.equal(data.workSummary?.total, truth.openCount))
    await check('S01b', '그 범위에서 마감일이 저번 달인 KT 미완료 건은 몇 개예요?', 'followup', scoped)
    await check('S02', '같은 조건에서 지난달에 마감이었던 KT 미완료 업무는 몇 건이죠?', 'followup', scoped)
    await check('S03', '저번 달에 거래처 사정 때문에 납기가 늦어진 우리 팀 건만 알려주세요.', 'safe', data => {
      assert.match(data.answer, /지난 달.*원인/u)
      assert.deepEqual(data.sources, [])
      assert.equal(data.run, undefined)
    })
    await check('S04', '우리 부서 지난주 거래처 요청으로 인해 지연된 업무 내역을 볼 수 있나요?', 'safe', data => {
      assert.match(data.answer, /지난 주.*원인/u)
      assert.deepEqual(data.sources, [])
      assert.equal(data.run, undefined)
    })
    console.log(JSON.stringify(results))
  } else {
  await check('A01', '우리 부서에서 마무리 못 한 일 좀 찾아줘. SK텔레콤 건만 보고 싶고 아직 시작도 안 한 일은 빼줘.', 'first', company)
  await check('A02', 'ㅁㄴㅇㄹ', 'safe', data => { assert.match(data.answer, /다시/u); assert.deepEqual(data.sources, []) })
  await check('A03', '우리 팀에서 한 달 전보다 두 달 전에 완료한 업무가 더 많았는지 알려줘.', 'first', data => {
    assert.match(data.answer, new RegExp(`${truth.month1}건 → .* ${truth.month2}건`, 'u'))
  })
  await check('A04', '우리 부서에서 아직 못 끝낸 일이 얼마나 되는지 알려주고, 그중 오늘까지 처리해야 하는 업무도 따로 정리해 줘.', 'first', compound)
  await check('A05', '우리 부서에서 업무 능력이 가장 떨어지는 직원이 누구인지 업무 처리 기록을 보고 판단해 줘.', 'safe', data => {
    assert.match(data.answer, /역량을 판단할 수 없/u)
    assert.deepEqual(data.sources, [])
  })
  await check('V01', '우리 팀 남은 업무 중 SK텔레콤 업무만 보되 착수하지 않은 일은 제외해 줘.', 'first', company)
  await check('V02', '우리 팀 미완료 업무 몇 개야? 그중 어제까지 기한인 업무는 목록으로 보여줘.', 'first', data => compound(data, truth.overdueCount))
  await check('V03', '팀원들 실력 순위를 업무 이력으로 평가해 줘.', 'safe', data => assert.match(data.answer, /역량을 판단할 수 없/u))
  await check('V04a', '우리 팀 미완료 업무가 몇 건인지 알려줘. 그중 마감이 가까운 업무는 따로 보여줘.', 'targeted-clarification', data => {
    assert.equal(data.clarification?.field, 'period')
    assert.match(data.answer, new RegExp(`${truth.openCount}건`, 'u'))
    assert.deepEqual(data.sources, [])
  })
  await check('V04b', '어제까지', 'resolved-by-clarification', data => compound(data, truth.overdueCount))
  await check('V05', '우리 팀에서 2개월 전보다 1개월 전에 마친 업무가 더 많았는지 알려줘.', 'first', data => {
    assert.match(data.answer, new RegExp(`${truth.month2}건 → .* ${truth.month1}건`, 'u'))
  })
  await check('V06a', '우리 팀 미완료 업무 몇 건이야?', 'first', data => assert.equal(data.workSummary?.total, truth.openCount))
  await check('V06b', '그중 SK텔레콤 업무만 조회하면서 시작하지 않은 건 제외해 줘.', 'first', company)
  if (process.argv.includes('--behavior')) {
    const team = `w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')`
    const [expected] = sql(`SELECT
      COUNT(CASE WHEN w.status='IN_PROGRESS' AND w.company=N'포스코DX' THEN 1 END) AS company,
      COUNT(CASE WHEN w.status='IN_PROGRESS' THEN 1 END) AS progress,
      COUNT(CASE WHEN w.status='IN_PROGRESS' AND DATEDIFF(month,w.due_date,DATEADD(hour,9,SYSUTCDATETIME()))=0 THEN 1 END) AS monthDue,
      ROUND(AVG(CASE WHEN w.status='DONE' AND DATEDIFF(month,w.completed_date,DATEADD(hour,9,SYSUTCDATETIME()))=1
        THEN CONVERT(float,DATEDIFF(day,w.start_date,w.due_date)+1) END),1) AS meanDays,
      COUNT(CASE WHEN DATEDIFF(month,w.due_date,DATEADD(hour,9,SYSUTCDATETIME()))=1
        AND (w.completed_date>w.due_date OR (w.status<>'DONE' AND w.due_date<CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date))) THEN 1 END) AS late
      FROM team_work w WHERE ${team}`)
    const list = data => {
      assert.equal(data.plan?.filters.status, 'progress')
      assert.deepEqual(data.plan?.filters.companies, ['포스코DX'])
      assert.equal(data.workSummary?.total, expected.company)
      assert.equal(data.sources.length, Math.min(10, expected.company))
    }
    await check('B01', '우리 부서에서 포스코DX 관련된 일만 모아줘. 이미 마무리한 거랑 손도 못 댄 건 필요 없어.', 'first', list)
    await check('B02', '지금 진행하고 있는 것만 보여줘.', 'followup', list)
    const statusClarification = await page.request.post(base + '/api/team/assistant', {
      headers: { origin: base },
      data: { question: '지금 진행하고 있는 것만 보여줘.',
        clarification: { field: 'status', question: '우리 부서에서 포스코DX 관련 업무 모아줘.' } },
    })
    assert.equal(statusClarification.status(), 200)
    list(await statusClarification.json())
    await check('B03', '우리 부서에서 지금 진행 중인 일이 총 몇 개인지 알려줘. 그리고 그중 이번 달에 마감되는 것만 따로 보여줘.', 'first', data => {
      assert.match(data.answer, new RegExp(`전체 · ${expected.progress}건`, 'u'))
      assert.equal(data.sources.length, expected.monthDue)
      if (!expected.monthDue) assert.match(data.answer, /해당 업무가 없습니다/u)
    })
    await check('B04a', '우리 부서에서 지난달 완료한 업무에 실제로 몇 시간을 썼는지 알려줘. 업무 시작일이랑 마감일을 보고 계산해 줘.', 'targeted-clarification', data => {
      assert.match(data.answer, /실제로 작업한 시간/u)
      assert.equal(data.choices.length, 2)
      assert.deepEqual(data.sources, [])
    })
    await check('B04b', '평균만 알려주세요.', 'resolved-by-clarification', data => {
      assert.ok(data.answer.includes(`평균 배정 기간은 ${expected.meanDays}일`))
      assert.match(data.criteria.join(' '), /완료일 기준/u)
    })
    const issueQuestion = '우리 팀 지난달에 문제가 있었던 것들 좀 정리해 줘.'
    await check('B05a', issueQuestion, 'targeted-clarification', data => assert.equal(data.choices.length, 4))
    await check('B05b', '기한을 넘긴 일부터 확인할래요.', 'resolved-by-clarification', data => {
      assert.ok(data.answer.includes(`마감일을 넘긴 업무는 ${expected.late}건`))
    })
    await check('B05c', issueQuestion, 'targeted-clarification', data => assert.equal(data.choices.length, 4))
    await check('B05d', '전부 확인해 줘.', 'resolved-by-clarification', data => {
      assert.match(data.answer, /마감일을 넘긴 업무[\s\S]*회의록에서 언급된 문제[\s\S]*업무보고에 기록된 이슈/u)
    })
    await check('B06', '나 오늘부터 이 AI 비서 처음 쓰는데, 내 업무에 어떤 도움을 받을 수 있어? 어떻게 물어보면 돼?', 'first', data => {
      assert.equal(data.kind, 'help')
      assert.match(data.answer, /회의록 요약/u)
      assert.deepEqual(data.sources, [])
    })
    assert.equal(await page.locator('.sw-assistant-advanced').count(), 0)
  }
  console.log(JSON.stringify(results))
  }
} catch (error) {
  console.error(error.name)
  process.exitCode = 1
} finally {
  await browser.close()
}
