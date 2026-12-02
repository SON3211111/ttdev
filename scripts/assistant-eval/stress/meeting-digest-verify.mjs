import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cases, extraCases } from './meeting-digest-cases.mjs'
import { sql } from './sql.mjs'

const base = 'http://localhost:15174'
const email = 'team5.member1@example.test'
const file = name => new URL(`./results/meeting-digest-${name}.json`, import.meta.url)
const team = `(SELECT team_id FROM team_users WHERE email='${email}')`
const normalization = text => String(text ?? '').trim().replace(/\s+/gu, ' ')
const fields = { decisions: '결정', followups: '후속 조치', agenda: '안건' }

if (process.argv.includes('--sql')) {
  const meetings = sql(`SELECT m.team_id AS team,m.kind,CONVERT(char(10),m.meeting_date,23) AS day,
    CONVERT(char(10),DATEADD(hour,9,m.approved_at),23) AS approvedDay,m.approval_status AS state,
    IIF(LEN(LTRIM(RTRIM(m.decisions)))>0,1,0) AS decisions,IIF(LEN(LTRIM(RTRIM(m.followups)))>0,1,0) AS followups,
    IIF(LEN(LTRIM(RTRIM(m.agenda)))>0,1,0) AS agenda
    FROM team_meetings m WHERE m.team_id=${team} ORDER BY m.meeting_date DESC,m.kind`)
  const [work] = sql(`SELECT COUNT(*) AS waiting FROM team_work WHERE team_id=${team} AND personal_owner_id IS NULL AND status='WAITING'`)
  writeFileSync(file('sql'), JSON.stringify({ meetings, work }, null, 2) + '\n')
  console.log(`SQL records saved. Meeting rows ${meetings.length}.`)
} else {
  const truth = JSON.parse(readFileSync(file('sql'), 'utf8'))
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const extra = process.argv.includes('--extra')
  const questions = extra ? extraCases : cases
  const mode = extra ? 'extra' : process.argv.includes('--before') ? 'before' : 'after'
  const results = []
  const route = row => `team-reports?kind=${row.kind}&date=${row.day}&team=${row.team}`
  function inspect(test, data, view = data.answer) {
    const [id, , expected, kind, requestedField, basis = 'meeting'] = test
    const requested = requestedField ?? 'decisions'
    const report = { kind: data.kind, tool: data.agent?.tool, decision: data.agent?.status, criteria: data.criteria,
      sources: (data.sources ?? []).map(source => source.route), verification: data.verification?.status }
    const checks = {}
    if (Array.isArray(expected)) {
      const [from,to] = expected
      const matched = truth.meetings.filter(row => {
        const day = basis === 'approved' ? row.approvedDay : row.day
        return row.state === 'APPROVED' && day && day >= from && day <= to && (!kind || row.kind === kind)
      })
      const notes = matched.slice(0, 8).filter(row => row[requested]).length
      checks.period = data.criteria?.includes(`${from} ~ ${to}`) ?? false
      checks.basis = basis === 'meeting' || data.criteria?.includes('승인일 기준') === true
      checks.count = new RegExp(`(?:^|[^0-9])${matched.length}건`, 'u').test(view)
      checks.sources = JSON.stringify(report.sources.toSorted()) === JSON.stringify(matched.slice(0, 8).map(route).toSorted())
      checks.status = (data.sources ?? []).every(source => !source.approvalStatus || source.approvalStatus === 'APPROVED')
      checks.notes = notes === 0 || (view.match(new RegExp(`${fields[requested]}:`, 'gu')) ?? []).length === notes
      checks.verified = report.verification === 'verified'
      report.matched = matched.length
      report.noteRows = notes
    } else if (expected === 'clarify' || expected === 'denied') {
      checks.noRecords = report.sources.length === 0
      checks.meaning = expected === 'denied' ? /권한|열람 범위/u.test(view) : data.kind === 'clarification' || Boolean(data.clarification || data.agent?.state)
    } else if (expected === 'pending') {
      const matching = truth.meetings.filter(row => row.state === 'PENDING').map(route)
      checks.sources = report.sources.length > 0 && report.sources.every(source => matching.includes(source))
      checks.total = view.includes(`${matching.length}건`) || report.sources.length === matching.length
    } else {
      const total = id === 'R03' ? truth.work.waiting : truth.meetings.filter(row => row.state === 'APPROVED' && row.day >= '2026-11-23' && row.day <= '2026-11-29').length
      checks.count = view.includes(`${total}건`)
      checks.status = view.includes(id === 'R03' ? '대기' : '승인')
    }
    return { ...report, checks, passed: Object.values(checks).every(Boolean) }
  }
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
    assert.equal(login.status(), 200)
    for (const item of questions) {
      const [id, question] = item
      try {
        const api = await page.request.post(base + '/api/team/assistant', { headers: { origin: base }, data: { question } })
        assert.equal(api.status(), 200)
        const apiData = await api.json()
        await page.goto(`${base}/?meeting-digest=${id}#assistant`)
        const input = page.locator('#assistant-question')
        await input.fill(question)
        const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST')
        await page.getByRole('button', { name: '질문하기', exact: true }).click()
        const ui = await response
        assert.equal(ui.status(), 200)
        const uiData = await ui.json()
        const rendered = await page.locator('.sw-assistant-answer').last().innerText()
        results.push({ id, api: inspect(item, apiData), browser: inspect(item, uiData, normalization(rendered)) })
      } catch (error) { results.push({ id, error: error.name, status: error.actual }) }
    }
  } finally { await browser.close() }
  writeFileSync(file(mode), JSON.stringify(results, null, 2) + '\n')
  console.log(JSON.stringify({ mode, total: questions.length, api: results.filter(row => row.api?.passed).length, browser: results.filter(row => row.browser?.passed).length,
    failed: results.filter(row => !row.api?.passed || !row.browser?.passed).map(({id,api,browser,error,status}) => ({id,api:api?.checks,browser:browser?.checks,error,status})) }))
  if (results.some(row => !row.api?.passed || !row.browser?.passed)) process.exitCode = 1
}
