import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
const base = 'http://localhost:15174'
const api = base + '/api/team/'
const browser = await chromium.launch({ channel: 'msedge' })
const created = []

async function login(teamId) {
  const context = await browser.newContext()
  const response = await context.request.post(api + 'auth/login', {
    headers: { origin: base },
    data: { email: `team${teamId}.member1@example.test`, password: process.env.STRESS_PASSWORD },
  })
  assert.equal(response.status(), 200, '데모 직원 로그인')
  return context
}

async function create(context, path, title) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const response = await context.request.post(api + path, {
    headers: { origin: base },
    data: { title, category: 'MEETING', status: 'WAITING', startDate: today, dueDate: today },
  })
  assert.equal(response.status(), 201, '검증 업무 등록')
  const { id } = await response.json()
  created.push({ context, path: path + '/' + id })
  return id
}

try {
  const publisher = await login(1)
  const viewer = await login(3)
  const departments = await viewer.request.get(api + 'teams/calendars')
  assert.equal(departments.status(), 200, '부서 목록')
  const department = (await departments.json()).find(item => item.id === 1)
  assert.ok(department)
  const suffix = randomUUID()
  const publicTitle = '공유 검증 ' + suffix
  const privateTitle = '부서 내부 검증 ' + suffix
  const otherTitle = '다른 부서 공개 검증 ' + suffix
  const publicId = await create(publisher, 'company/work', publicTitle)
  const privateId = await create(publisher, 'work', privateTitle)
  const otherId = await create(viewer, 'company/work', otherTitle)

  const shared = await viewer.request.get(api + 'company/work?scope=summary&team=1')
  assert.equal(shared.status(), 200, '부서별 공개 업무 조회')
  const ids = new Set((await shared.json()).map(item => item.id))
  assert.deepEqual([ids.has(publicId), ids.has(privateId), ids.has(otherId)], [true, false, false])
  assert.equal((await viewer.request.get(api + 'work?scope=summary&team=1')).status(), 403, '부서 내부 업무 접근 차단')
  assert.equal((await viewer.request.delete(api + 'company/work/' + publicId + '?team=1', {
    headers: { origin: base },
  })).status(), 403, '공개 캘린더 편집 차단')

  const page = await viewer.newPage()
  await page.goto(base + '/#workspaces', { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '티앤테크', exact: true }).waitFor()
  await page.getByRole('button', { name: '테크 열기', exact: true }).click()
  await page.getByRole('heading', { name: '테크', exact: true }).waitFor()
  await page.getByRole('button', { name: '테크 닫기', exact: true }).click()
  await page.getByRole('button', { name: department.name + ' 캘린더 열기' }).click()
  await page.getByRole('heading', { name: department.name + ' 캘린더' }).waitFor()
  await page.getByText('읽기 전용', { exact: true }).waitFor()
  await page.getByText(publicTitle, { exact: true }).first().waitFor()
  assert.equal(await page.getByText(privateTitle, { exact: true }).count(), 0)
  assert.equal(await page.getByText(otherTitle, { exact: true }).count(), 0)
  console.log('부서 공개 업무 표시, 내부 업무·다른 부서 업무 제외, 읽기 전용 확인')
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : error.name)
  process.exitCode = 1
} finally {
  for (const { context, path } of created) {
    const response = await context.request.delete(api + path, { headers: { origin: base } })
    if (!response.ok()) {
      console.error('검증 업무 정리 실패', response.status())
      process.exitCode = 1
    }
  }
  await browser.close()
}
