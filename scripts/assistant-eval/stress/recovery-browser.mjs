import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const browser = await chromium.launch({ channel: 'msedge' })
const base = 'http://localhost:15174'
const truths = sql(`SELECT t.id, (SELECT COUNT(*) FROM team_work w WHERE w.team_id=t.id AND w.status='IN_PROGRESS' AND REPLACE(w.company,N' ',N'')=N'KT') AS excluded,
  (SELECT COUNT(*) FROM team_work w WHERE w.team_id=t.id AND w.personal_owner_id IS NULL AND w.status='IN_PROGRESS' AND REPLACE(COALESCE(w.company,N''),N' ',N'')<>N'KT') AS expected
  FROM teams t WHERE t.id BETWEEN 1 AND 7 ORDER BY t.id`)
const truth = truths.find(row => row.excluded > 0) ?? truths[0]
const label = {
  choose:'기능 선택', change:'조건 바꿔서 다시 실행', ask:'질문하기',
  stats:'업무 통계', workload:'업무량 분석', schedule:'스마트 일정',
  briefing:'업무 브리핑', priority:'업무 우선순위', scope:'범위', state:'상태',
  group:'나누기', exclude:'제외 업체(선택)', period:'기간', basis:'날짜 기준', week:'주', execute:' 실행',
}
const questions = [
  '우리 팀에서 지금 처리 중인 일들 중 KT 쪽은 빼고 나머지가 몇 건인지 알려줘.',
  '이번 주 우리 팀의 업무 일정을 정리하고, 특정 날짜에 업무가 몰려 있는지도 확인해 줘.',
]
async function login(email) {
  const page = await browser.newPage()
  const response = await page.request.post(base+'/api/team/auth/login',{headers:{origin:base},data:{email,password:process.env.STRESS_PASSWORD}})
  assert.equal(response.status(),200)
  page.setDefaultTimeout(8000)
  await page.goto(base+'/#assistant')
  return page
}
function panel(page) { return page.locator('.sw-assistant-features') }
async function pick(page,key,value) { await panel(page).getByLabel(label[key],{exact:true}).selectOption(value) }
async function feature(page,key) {
  if (!await panel(page).isVisible()) await page.getByRole('button',{name:label.choose,exact:true}).click()
  await panel(page).getByLabel('실행할 기능').selectOption(key)
}
async function run(page,key) {
  const response = page.waitForResponse(r=>r.url().endsWith('/api/team/assistant/run') && r.request().method()==='POST')
  await panel(page).getByRole('button',{name:label[key]+label.execute,exact:true}).click()
  const res = await response
  if (res.status() !== 200) {
    const info = await res.json()
    throw new Error(new URL(res.url()).pathname + ' ' + res.status() + ' ' + info.code + ' ' + JSON.stringify(info.fieldErrors?.map(item=>item.field)))
  }
  await page.getByRole('button',{name:label.change,exact:true}).waitFor()
  return {out:await res.json(), input:res.request().postDataJSON(), engine:res.headers()['x-assistant-engine']}
}
async function ask(page,question) {
  const response = page.waitForResponse(r=>r.url().endsWith('/api/team/assistant') && r.request().method()==='POST', { timeout: 45000 })
  await page.locator('#assistant-question').fill(question)
  await page.getByRole('button',{name:label.ask,exact:true}).click()
  const res = await response
  if (res.status() !== 200) {
    const info = await res.json()
    throw new Error(new URL(res.url()).pathname + ' ' + res.status() + ' ' + info.code + ' ' + JSON.stringify(info.fieldErrors?.map(item=>item.field)))
  }
  await page.getByRole('button',{name:label.ask,exact:true}).waitFor()
  return res.json()
}
const results=[]
async function check(name,work) {
  try { results.push({name,passed:true,...await work()}) }
  catch (error) { results.push({name,passed:false,error:error.message.split('\n').slice(0,5).join(' '),actual:typeof error.actual==='number'?error.actual:undefined}) }
}
try {
  const member = await login('team'+truth.id+'.member1@example.test')
  await check('T02',async()=>{
    const initial = await ask(member,questions[0])
    assert.ok(initial.plan, 'Expected a structured plan in the answer or confirmation')
    assert.ok([...(initial.plan.filters.excludeKeywords ?? []), ...initial.plan.filters.excludeCompanies].includes('KT'))
    await member.getByRole('region',{name:'조회 조건'}).getByRole('button',{name:/^상태 /}).click()
    const response = member.waitForResponse(r=>r.url().endsWith('/api/team/assistant') && r.request().method()==='POST')
    await member.getByRole('button',{name:'진행 중',exact:true}).click()
    const edited = await response
    const out = await edited.json()
    const actual = out.workSummary?.total
    assert.equal(actual,truth.expected)
    assert.equal(edited.headers()['x-assistant-engine'],'plan-edit')
    return {actual,expected:truth.expected,excluded:truth.excluded,interactions:2}
  })
  await check('T02-draft',async()=>{
    await member.getByRole('button',{name:'실행 기능 · 업무 조회',exact:true}).click()
    const inline = member.locator('.sw-assistant-answer .sw-assistant-features')
    assert.equal(await inline.getByLabel('상태',{exact:true}).inputValue(),'progress')
    const company = await inline.getByLabel('제외 업체(선택)',{exact:true}).inputValue()
    const keyword = await inline.getByLabel('제외 검색어',{exact:true}).inputValue()
    assert.ok([company,keyword].includes('KT'))
    await member.getByRole('button',{name:'실행 기능 · 업무 조회',exact:true}).click()
    return {retained:true}
  })
  await check('T08',async()=>{
    const natural=await ask(member,questions[1])
    if(natural.run?.feature!=='workload') { await feature(member,'workload'); await run(member,'workload') }
    await member.getByRole('button',{name:'실행 기능 · 업무량 분석',exact:true}).click()
    await feature(member,'schedule')
    assert.equal(await member.locator('.sw-assistant-answer .sw-assistant-features').count(),1)
    const {out,input,engine}=await run(member,'schedule')
    assert.equal(input.params.scope,'my_team'); assert.equal(input.params.week,'this')
    assert.equal(engine,'direct')
    const [from,to] = out.criteria.find(value=>/\d{4}-\d{2}-\d{2}/.test(value)).split(' ~ ')
    assert.match(from,/^\d{4}-\d{2}-\d{2}$/); assert.match(to,/^\d{4}-\d{2}-\d{2}$/)
    const days = sql(`SELECT CONVERT(char(10),due_date,23) AS day,COUNT(*) AS total FROM team_work
      WHERE team_id=${truth.id} AND status<>'DONE' AND due_date BETWEEN '${from}' AND '${to}' GROUP BY due_date`)
    for (const row of days) {
      const [month,day] = row.day.slice(5).split('-').map(Number)
      assert.ok(out.answer.match(new RegExp(`· ${month}/${day}\\([^)]*\\)(?: 오늘)?: 마감 ${row.total}건`)))
    }
    if (days.length) assert.ok(await member.getByRole('table',{name:'일자별 미완료 업무'}).isVisible())
    return {initial:natural.run?.feature??natural.kind,scope:input.params.scope,week:input.params.week,verifiedDueDates:days.length,interactions:3}
  })
  await check('T04',async()=>{
    const admin=await login('admin@example.test')
    for(const page of [member,admin]){
      await feature(page,'briefing'); await pick(page,'scope','self')
      const {out}=await run(page,'briefing')
      assert.equal(out.run.params.scope,'self')
      assert.ok(out.sources.every(source=>!source.route.startsWith('work/')|| source.route.endsWith('?team='+truth.id)||page===admin))
    }
    await feature(member,'briefing'); await pick(member,'scope','my_team')
    const teamBriefing = (await run(member,'briefing')).out
    assert.equal(teamBriefing.run.params.scope,'my_team')
    const [teamLate] = sql(`SELECT COUNT(*) AS total FROM team_work WHERE team_id=${truth.id} AND status<>'DONE'
      AND due_date<CONVERT(date,DATEADD(hour,9,SYSUTCDATETIME()))`)
    assert.equal(Number(teamBriefing.answer.match(/기한 초과 (\d+)건/)?.[1] ?? 0),teamLate.total)
    await feature(member,'briefing')
    assert.equal(await panel(member).getByLabel(label.scope,{exact:true}).locator('option[value=company]').count(),0)
    const denied = await member.request.post(base+'/api/team/assistant/run',{headers:{origin:base},data:{feature:'briefing',params:{scope:'company'}}})
    assert.equal((await denied.json()).sources.length,0)
    await feature(admin,'briefing'); await pick(admin,'scope','company')
    assert.equal((await run(admin,'briefing')).out.run.params.scope,'company')
    return {memberCompany:'denied',adminCompany:'explicit'}
  })
  await check('T05',async()=>{
    await feature(member,'priority'); await pick(member,'period','week')
    const first=await run(member,'priority')
    assert.equal(first.out.run.params.basis,'carryover')
    await member.getByRole('button',{name:label.change,exact:true}).click()
    await pick(member,'basis','due')
    const next=await run(member,'priority')
    assert.equal(next.out.run.params.horizon,'week')
    assert.equal(next.out.run.params.basis,'due')
    assert.notDeepEqual(next.out.criteria,first.out.criteria)
    const session = await (await member.request.get(base+'/api/team/auth/session')).json()
    const [from,to] = next.out.criteria.find(value=>value.includes('마감일 기준')).match(/\d{4}-\d{2}-\d{2}/g)
    const [count] = sql(`SELECT COUNT(*) AS total FROM team_work WHERE assignee_id=${Number(session.user.id)} AND status<>'DONE'
      AND (team_id=${truth.id} OR personal_owner_id=${Number(session.user.id)}) AND due_date BETWEEN '${from}' AND '${to}'`)
    const afterPreview=Number(next.out.answer.match(/이후 (\d+)건/)?.[1] ?? 0)
    assert.equal(next.out.sources.length+afterPreview,count.total)
    return {basis:['carryover','due'],dueCount:count.total}
  })
  await check('directory-and-layout',async()=>{
    const res=await member.request.get(base+'/api/team/assistant/options')
    assert.equal(res.status(),200)
    const directory=await res.json()
    assert.equal(directory.teams.length,1)
    assert.ok(directory.companies.includes('KT'))
    await member.setViewportSize({width:390,height:844})
    await member.goto(base+'/#portal')
    await member.getByRole('button',{name:'테크 열기',exact:true}).click()
    assert.equal(await panel(member).count(),0)
    await feature(member,'stats')
    assert.ok(await member.locator('#assistant-dialog .sw-assistant-log').evaluate(el=>el.scrollWidth<=el.clientWidth))
    return {teamChoices:directory.teams.length,viewport:390}
  })
  await check('multiple-companies', async () => {
    const companies = sql(`SELECT TOP (2) company FROM team_work WHERE team_id=${truth.id} AND company IS NOT NULL GROUP BY company ORDER BY company`)
    assert.equal(companies.length, 2)
    const names = companies.map(row => row.company)
    const list = names.map(name => "N'" + name.replaceAll("'", "''") + "'").join(',')
    const [expected] = sql(`SELECT COUNT(*) AS matched FROM team_work WHERE team_id=${truth.id} AND company IN (${list})`)
    await feature(member, 'stats')
    await pick(member, 'group', 'none')
    await panel(member).getByLabel('포함 업체(선택)', { exact: true }).fill(names[0])
    await panel(member).getByRole('button', { name: '업체 더 입력', exact: true }).click()
    await panel(member).getByLabel('포함 업체(선택)', { exact: true }).fill(names.join('\n'))
    await panel(member).getByLabel('포함 검색어', { exact: true }).fill(names[0])
    const { out } = await run(member, 'stats')
    assert.equal(Number(out.answer.match(/:\s*(\d+)/)?.[1]), expected.matched)
    assert.deepEqual(out.run.params.company.split('\n'), names)
    assert.equal(out.run.params.keyword, undefined)
    assert.equal(await panel(member).count(), 0)
    await member.getByRole('button', { name: label.change, exact: true }).click()
    assert.equal(await panel(member).getByLabel('포함 업체(선택)', { exact: true }).inputValue(), names.join('\n'))
    await panel(member).getByLabel('포함 업체(선택)', { exact: true }).fill('')
    await panel(member).getByLabel('제외 업체(선택)', { exact: true }).fill(names[0])
    await panel(member).getByRole('button', { name: '업체 더 입력', exact: true }).click()
    await panel(member).getByLabel('제외 업체(선택)', { exact: true }).fill(names.join('\n'))
    await panel(member).getByLabel('제외 검색어', { exact: true }).fill(names[0])
    const [excludedExpected] = sql(`SELECT COUNT(*) AS matched FROM team_work WHERE team_id=${truth.id} AND COALESCE(company,N'') NOT IN (${list})`)
    const { out: excluded } = await run(member, 'stats')
    assert.equal(Number(excluded.answer.match(/:\s*(\d+)/)?.[1]), excludedExpected.matched)
    assert.deepEqual(excluded.run.params.excludeCompany.split('\n'), names)
    assert.equal(excluded.run.params.exclude, undefined)
    assert.equal(await panel(member).count(), 0)
    await member.getByRole('button', { name: label.change, exact: true }).click()
    assert.equal(await panel(member).getByLabel('제외 업체(선택)', { exact: true }).inputValue(), names.join('\n'))
    await member.getByRole('button', { name: label.change, exact: true }).click()
    await feature(member, 'stats')
    return { companies: names.length, included: expected.matched, afterExclusion: excludedExpected.matched }
  })
  await check('validation-and-retry',async()=>{
    await panel(member).getByLabel('포함 업체(선택)',{exact:true}).fill('KT')
    await panel(member).getByLabel('제외 업체(선택)',{exact:true}).fill('KT')
    const error = member.waitForResponse(r=>r.url().endsWith('/api/team/assistant/run'))
    await panel(member).getByRole('button',{name:'업무 통계 실행',exact:true}).click()
    assert.equal((await error).status(),400)
    await panel(member).getByLabel('제외 업체(선택)',{exact:true}).waitFor()
    assert.equal(await panel(member).getByLabel('제외 업체(선택)',{exact:true}).inputValue(),'KT')
    const unsupported=await member.request.post(base+'/api/team/assistant/run',{headers:{origin:base},data:{feature:'schedule',params:{status:'done'}}})
    assert.equal(unsupported.status(),400)
    return {rejected:['contradiction','unsupported']}
  })
  console.log(JSON.stringify(results))
  if(results.some(result=>!result.passed))process.exitCode=1
} finally { await browser.close() }




