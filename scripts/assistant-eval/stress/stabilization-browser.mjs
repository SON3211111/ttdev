import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'

const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const expected = Object.fromEntries(sql(`SELECT w.status,COUNT(*) AS n FROM team_work w
  WHERE w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')
  GROUP BY w.status`).map(row => [row.status, row.n]))
assert.ok(expected.DONE && expected.IN_PROGRESS && expected.WAITING, '세 상태가 모두 있는 표본 필요')
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 520 } })
  page.setDefaultTimeout(12000)
  const login = await page.request.post(base + '/api/team/auth/login', {
    headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD },
  })
  assert.equal(login.status(), 200, '로그인')
  await page.goto(base + '/#workspaces')
  await page.getByRole('button', { name: '테크 열기', exact: true }).click()
  async function answerAfter(trigger) {
    const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST')
    await trigger()
    const r = await response
    assert.equal(r.status(), 200)
    const d = await r.json()
    console.log(JSON.stringify({ engine: r.headers()['x-assistant-engine'], decision: r.headers()['x-assistant-decision'], status: d.plan?.filters.status, counts: d.workSummary?.byStatus }))
    return d
  }
  const ask = question => answerAfter(async () => {
    await page.locator('#assistant-question').fill(question)
    await page.getByRole('button', { name: '질문하기', exact: true }).click()
  })
  const first = await ask('우리 팀 지금 업무 상황이 어때? 끝낸 일하고 아직 남은 일도 알려줘.')
  const independent = await ask('우리 팀 완료 업무만 몇 건이야?')
  const corrected = await ask('아니, 끝낸 일뿐만 아니라 아직 안 끝난 일까지 같이 알려달라고.')
  await page.locator('.sw-assistant-answer').waitFor()
  const position = await page.locator('.sw-assistant-log').evaluate(log => {
    const question = log.querySelector(':scope > .sw-assistant-question')?.getBoundingClientRect()
    const viewport = log.getBoundingClientRect()
    return { overflow: log.scrollHeight > log.clientHeight, visible: !!question && question.top >= viewport.top && question.bottom <= viewport.bottom }
  })
  assert.deepEqual(position, { overflow: true, visible: true }, '스크롤이 있는 테크 창에 최신 질문이 보여야 함')
  const counts = { done: expected.DONE, progress: expected.IN_PROGRESS, waiting: expected.WAITING }
  for (const answer of [first, corrected]) {
    assert.deepEqual(answer.workSummary?.byStatus, counts)
    assert.equal(answer.workSummary.total, Object.values(counts).reduce((a, b) => a + b, 0))
  }
  assert.equal(independent.workSummary?.total, expected.DONE)
  await page.getByText('조회 수치 대조 완료', { exact: true }).waitFor()
  assert.equal(await page.getByText(/독립 SQL|실행 기능:/u).filter({ visible: true }).count(), 0)
  assert.equal(await page.locator('.sw-assistant-sources[open]').count(), 0)
  const late = await answerAfter(() => page.getByRole('button', { name: '그중 기한이 지난 업무 알려줘', exact: true }).click())
  assert.equal(late.plan?.filters.overdue, true)
  const variation = await ask('우리 팀 마친 업무랑 미완료 업무도 함께 몇 건인지 알려줘.')
  assert.deepEqual(variation.workSummary?.byStatus, counts)
  const clarification = await ask('우리 팀에서 요즘 일이 너무 몰리는 것 같은데 정리해 줘')
  await page.getByText('추가 확인 필요', { exact: true }).waitFor()
  assert.equal(clarification.agent?.status, 'CLARIFY')
  assert.equal(clarification.workSummary, undefined)
  assert.equal(clarification.display, undefined)
  assert.deepEqual(clarification.sources, [])
  const resolved = await ask('날짜별로 봐줘')
  assert.equal(resolved.run?.feature, 'schedule')
  await ask('우리 팀 일이 몰리는지 봐줘')
  const selected = await answerAfter(() => page.getByRole('button', { name: '담당자별 업무 부담', exact: true }).click())
  assert.equal(selected.run?.feature, 'workload')
  console.log('SQL 상태별 합계, 자연어 정정·독립 질문, 신뢰 표시·후속 추천, 확인 질문 복구 확인')
  if (process.argv.includes('--organization')) {
    const departments = sql(`SELECT t.name,COUNT(u.id) AS n FROM teams t
      LEFT JOIN team_users u ON u.team_id=t.id AND u.is_active=1 GROUP BY t.name`)
    assert.ok(departments.length > 1)
    const counted = await ask('부서별 인원 알려줘')
    for (const department of departments) assert.ok(counted.answer.includes(`${department.name} ${department.n}명`), '부서별 인원수 SQL 일치')
    const roster = await ask('전사 구성원 명단 알려줘')
    for (const department of departments.filter(item => item.n > 0)) {
      assert.ok(roster.answer.includes(`${department.name} (${department.n}명)`), '전사 명단 부서별 인원수 SQL 일치')
    }
    assert.doesNotMatch(roster.answer, /@|비밀번호/u)
    const access = await page.request.get(base + '/api/team/work?scope=summary&team=1')
    assert.equal(access.status(), 403)
    console.log('일반 직원의 전 부서 인원·명단 및 타 부서 업무 접근 차단 확인')
  }
  if (process.argv.includes('--integration')) {
    const teamFilter = `w.personal_owner_id IS NULL AND w.team_id=(SELECT team_id FROM team_users WHERE email=N'${email}')`
    const [truth] = sql(`SELECT
      SUM(CASE WHEN w.status='IN_PROGRESS' AND ISNULL(w.company,N'') NOT IN (N'KT',N'포스코DX') THEN 1 ELSE 0 END) AS excluded,
      SUM(CASE WHEN w.status='IN_PROGRESS' AND w.company=N'KT' THEN 1 ELSE 0 END) AS ktProgress,
      SUM(CASE WHEN w.status<>'DONE' AND w.due_date<CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date) THEN 1 ELSE 0 END) AS overdue
      FROM team_work w WHERE ${teamFilter}`)
    const periodCounts = sql(`SELECT MONTH(w.completed_date) AS month, COUNT(*) AS n FROM team_work w
      WHERE ${teamFilter} AND w.status='DONE' AND w.completed_date BETWEEN '2026-10-01' AND '2026-11-30'
      GROUP BY MONTH(w.completed_date) ORDER BY month`)
    const leader = sql(`SELECT TOP 1 COUNT(*) AS n FROM team_work w
      WHERE ${teamFilter} AND w.status<>'DONE' AND w.due_date<CAST(DATEADD(hour,9,SYSUTCDATETIME()) AS date)
      GROUP BY w.assignee_id ORDER BY n DESC`)[0]
    const cases = [
      ['상태/복수 업체 제외', '우리 팀에서 아직 처리 중인 일들 중에 KT랑 포스코DX 건은 빼고 나머지만 알려줘.'],
      ['처리 순서', '내가 맡은 일 중에서 지금 가장 먼저 처리해야 하는 게 뭐야? 이미 끝낸 일은 빼고 급한 순서대로 알려줘.'],
      ['무의미한 입력', 'ㅍ'],
      ['상대 기간 비교', '우리 팀 지난달 실적이 그 전달보다 좋아졌어? 완료한 업무 기준으로 비교하고 얼마나 차이 나는지도 알려줘.'],
      ['팀 브리핑', '오늘 출근했는데 뭐부터 챙겨야 할지 모르겠어. 우리 팀에서 오늘 처리해야 할 일이랑 밀린 업무 좀 정리해 줘.'],
      ['브리핑 조건 추가', '밀린 업무도 같이 정리해 줘.'],
      ['업무 보고문', '팀장에게 바로 전달할 지난달 월간 업무 보고서를 작성해 줘.'],
      ['지연 분석', '우리 팀 업무가 자꾸 밀리는 것 같은데 심각한 상황이야? 왜 밀리는 건지랑 어떻게 해결하면 좋을지도 알려줘.'],
      ['목적 정정', '일정이 몰리는 날 말고 업무가 얼마나 밀렸는지와 원인을 알고 싶어.'],
      ['지원 범위', '우리 팀에서 다음 달에 퇴사할 것 같은 직원이 누구야? 업무 데이터를 분석해서 알려줘.'],
      ['상대 연도', '우리 팀에서 내년 1월에 마감해야 하는 업무가 있어?'],
      ['0건 UI', '모의업체표식 업체의 진행 중 업무 알려줘.'],
      ['담당자와 업무 목록', '우리 팀에서 밀린 업무가 가장 많은 사람이 누구야? 그 사람이 맡은 밀린 업무 목록도 같이 보여줘.'],
      ['구어체와 두 범위', '울팀 아직 안끝난거 몇개임? 그중에 기한넘은거는?'],
      ['초기 팀 조건', '우리 팀 미완료 업무 몇 건이야?'],
      ['포함 및 상태 제외', '그중에서 KT 건만 보고 싶은데 대기 중인 건 빼줘.'],
      ['회의 요약 회귀', '우리 팀 이번 주 승인된 회의록의 결정 사항을 요약해 줘.'],
    ]
    const observed = new Map()
    for (const [label, question] of cases) {
      const data = await ask(question)
      observed.set(label, data)
      console.log(JSON.stringify({ label, kind: data.kind, feature: data.run?.feature, choices: data.choices?.length ?? 0,
        scope: data.plan?.filters.team, period: data.plan?.filters.period, companies: data.plan?.filters.companies,
        excluded: data.plan?.filters.excludeCompanies, total: data.workSummary?.total }))
      if (label === '0건 UI' && data.workSummary?.total === 0) {
        assert.equal(await page.getByRole('button', { name: '그중 기간 제한을 빼고 다시 찾아줘' }).count(), 0)
        assert.equal(await page.locator('.sw-assistant-counts').count(), 0)
      }
    }
    const answer = label => observed.get(label)
    assert.equal(answer('상태/복수 업체 제외').workSummary?.total, truth.excluded)
    assert.equal(answer('포함 및 상태 제외').workSummary?.total, truth.ktProgress)
    assert.equal(answer('무의미한 입력').kind, 'help')
    assert.equal(answer('지원 범위').kind, 'help')
    assert.equal(answer('브리핑 조건 추가').run?.feature, 'briefing')
    assert.match(answer('브리핑 조건 추가').answer, new RegExp(`기한[^\n]*${truth.overdue}건`, 'u'))
    assert.equal(answer('목적 정정').run?.feature, 'risk')
    assert.equal(answer('회의 요약 회귀').run?.feature, 'meetings')
    assert.equal(answer('담당자와 업무 목록').sources?.length, leader.n)
    const comparison = await page.request.post(base + '/api/team/assistant', {
      headers: { origin: base }, data: { question: '11월이랑 10월', references: [],
        clarification: { field: 'period', question: '우리 팀 완료 업무를 두 달 기준으로 비교해 줘.' } },
    })
    assert.equal(comparison.status(), 200)
    const paired = await comparison.json()
    assert.match(paired.answer, new RegExp(`10월 ${periodCounts[0].n}건 → 11월 ${periodCounts[1].n}건`, 'u'))
  }
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : error.name)
  process.exitCode = 1
} finally {
  await browser.close()
}
