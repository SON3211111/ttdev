import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const base = 'http://localhost:15174'
const paths = { personal: 'personal/work', team: 'work', company: 'company/work' }

async function verifyBrowser(title, teammate) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
  const browser = await chromium.launch({ channel: 'msedge' })
  let step = '로그인 화면'
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
    await page.goto(`${base}/#workspaces`, { waitUntil: 'networkidle' })
    await page.getByLabel('이메일').fill('team1.member1@example.test')
    await page.getByLabel('비밀번호').fill(process.env.STRESS_PASSWORD)
    const loginResponse = page.waitForResponse(response => response.url().endsWith('/auth/login'))
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    assert.equal((await loginResponse).status(), 200, '브라우저 로그인')

    step = '개인 캘린더 업무 열기'
    await page.goto(`${base}/#personal-calendar`, { waitUntil: 'networkidle' })
    await page.getByText(title, { exact: true }).first().click()
    const drawer = page.getByRole('dialog')
    // 2026-12-17: 저장된 업무는 읽기 화면으로 열리고 '수정'을 눌러야 입력 칸이 열린다.
    await drawer.getByRole('button', { name: '수정', exact: true }).click()
    const group = drawer.getByRole('group', { name: '공개 범위', exact: true })
    assert.equal(await group.getByRole('button', { name: '개인' }).getAttribute('aria-pressed'), 'true', '패널에서 현재 범위 선택')
    step = '캘린더 패널 저장'
    await group.getByRole('button', { name: '팀원' }).click()
    const saveResponse = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(`/${id}`))
    await drawer.getByRole('button', { name: '저장', exact: true }).click()
    assert.equal((await saveResponse).status(), 200, '캘린더 패널에서 공개 범위 저장')
    scope = 'team'
    await drawer.waitFor({ state: 'hidden' })

    step = '전체 상세 저장'
    await page.goto(`${base}/#work/${id}`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: '수정', exact: true }).click()
    const detail = page.getByRole('group', { name: '공개 범위', exact: true })
    const titleInput = page.getByRole('textbox', { name: '업무 제목' })
    await titleInput.fill('저장되지 않은 초안')
    // 2026-12-17부터 팀 업무는 담당자만 바꿀 수 있어, 충돌은 담당자가 다른 창(API)에서 상태를 바꾼 경우로 만든다.
    step = '다른 창에서 상태 변경한 뒤 충돌 확인'
    assert.equal((await request(`work/${id}/status`, 'PUT', teammate, { status: 'DONE' })).status, 403, '동료는 상태 변경 불가')
    const updated = await request(`work/${id}/status`, 'PUT', owner, { status: 'DONE' })
    assert.equal(updated.status, 200, '다른 창의 칸반 상태 변경')
    const conflict = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(`/${id}`))
    await page.getByRole('button', { name: '저장', exact: true }).click()
    assert.equal((await conflict).status(), 409, '오래된 편집 화면 저장 차단')
    const reload = page.getByRole('button', { name: '최신 내용 불러오기' })
    await reload.waitFor()
    assert.equal(await titleInput.inputValue(), '저장되지 않은 초안', '충돌 뒤 입력 유지')
    page.once('dialog', dialog => dialog.dismiss())
    await reload.click()
    assert.equal(await titleInput.inputValue(), '저장되지 않은 초안', '불러오기 취소 뒤 입력 유지')
    page.once('dialog', dialog => dialog.accept())
    await reload.click()
    await reload.waitFor({ state: 'hidden' })
    assert.equal(await titleInput.inputValue(), title, '서버 최신 제목 불러오기(수정 화면 유지)')
    assert.equal(await page.locator('input[name="status"]:checked').inputValue(), '완료', '다른 창에서 바꾼 상태 유지')
    await titleInput.fill(`${title} 수정`)
    step = '최신 버전에서 재저장'
    await detail.getByRole('button', { name: '전체' }).click()
    const moved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(`/${id}`))
    await page.getByRole('button', { name: '저장', exact: true }).click()
    assert.equal((await moved).status(), 200, '전체 상세에서 공개 범위 저장')
    scope = 'company'
    step = '변경된 상세 주소'
    await page.waitForURL(`**/#company-work/${id}`)
    step = '변경된 상세의 공개 범위(저장 뒤 읽기 화면)'
    await page.locator('.sw-read-facts .sw-detail-fact', { hasText: '공개 범위' }).filter({ hasText: '전체' }).waitFor()
    step = '변경 이력 열기'
    await page.getByText('변경 이력', { exact: true }).click()
    step = '공개 범위 변경 이력 표시'
    await page.getByText('공개 범위 팀원 → 전체', { exact: true }).first().waitFor()
    console.log('Edge 캘린더 패널 저장, 전체 상세 충돌·입력 유지·불러오기·재저장, 공개 범위 변경 이력 확인')
  } catch (error) {
    console.error('브라우저 검증 실패 단계', step)
    throw error
  } finally {
    await browser.close()
  }
}

async function request(path, method = 'GET', cookie, data) {
  return fetch(`${base}/api/team/${path}`, {
    method,
    headers: { origin: base, ...(cookie && { cookie }), 'content-type': 'application/json' },
    body: data && JSON.stringify(data),
  })
}

async function login(team, member = 1) {
  const response = await request('auth/login', 'POST', undefined, {
    email: `team${team}.member${member}@example.test`, password: process.env.STRESS_PASSWORD,
  })
  assert.equal(response.status, 200, '데모 로그인')
  return response.headers.getSetCookie()[0].split(';')[0]
}

let id, owner
let scope = 'personal'
try {
  assert.ok(process.env.STRESS_PASSWORD, '데모 인증값 필요')
  const [publisher, teammate, outsider] = await Promise.all([login(1), login(1, 2), login(3)])
  owner = publisher
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const fields = { title: `공개 범위 검증 ${randomUUID()}`, category: 'MEETING', status: 'WAITING', startDate: today, dueDate: today }
  const created = await request(paths.personal, 'POST', owner, fields)
  assert.equal(created.status, 201, '개인 업무 등록')
  const initial = await created.json()
  id = initial.id
  let version = initial.version
  const pathOf = target => `${paths[target]}/${id}`
  const attachment = await fetch(`${base}/api/team/${pathOf(scope)}/attachments?name=verification.pdf`, {
    method: 'POST', headers: { origin: base, cookie: owner, 'content-type': 'application/pdf' }, body: '%PDF-1.4\n',
  })
  assert.equal(attachment.status, 201, '검증 첨부 등록')
  const fileId = (await attachment.json()).id
  for (const [target, teamStatus, otherStatus] of [
    ['team', 200, 404], ['company', 200, 200], ['personal', 404, 404],
    ['company', 200, 200], ['team', 200, 404], ['personal', 404, 404],
  ]) {
    const previous = scope
    const changed = await request(pathOf(previous), 'PUT', owner, { ...fields, visibility: target, baseVersion: version })
    assert.equal(changed.status, 200, `${previous} → ${target} 저장`)
    scope = target
    const saved = await changed.json()
    assert.equal(saved.id, id, '업무 ID 유지')
    assert.notEqual(saved.version, version, '공개 범위 변경 후 새 버전 발급')
    version = saved.version
    assert.equal((await request(pathOf(previous), 'GET', owner)).status, 404, '이전 범위에서 조회 차단')
    assert.equal((await request(pathOf(target), 'GET', owner)).status, 200, '변경 후 담당자 조회')
    assert.equal((await request(pathOf(target), 'GET', teammate)).status, teamStatus, '변경 후 팀원 조회')
    const outsiderPath = target === 'team' ? pathOf('company') : pathOf(target)
    assert.equal((await request(outsiderPath, 'GET', outsider)).status, otherStatus, '변경 후 타 팀원 조회')
    assert.equal((await request(`${pathOf(target)}/attachments/${fileId}`, 'GET', owner)).status, 200, '기존 첨부 유지')
    assert.equal((await request(`${outsiderPath}/attachments/${fileId}`, 'GET', outsider)).status, otherStatus, '첨부에도 변경된 조회 권한 적용')
    const history = await request(`${pathOf(target)}/history`, 'GET', owner)
    assert.equal(history.status, 200, '변경 이력 조회')
    assert.deepEqual((await history.json())[0].changes.visibility, { before: previous, after: target }, '공개 범위 변경 이력 기록')
    assert.ok([403, 404].includes((await request(pathOf(target), 'PUT', teammate, { ...fields, visibility: previous, baseVersion: version })).status), '다른 직원의 범위 변경 차단')
  }
  console.log('공개 범위 6방향 변경, 업무 ID·첨부 유지, 변경 이력·계정별 접근 권한 확인')
  if (process.argv.includes('--browser')) await verifyBrowser(fields.title, teammate)
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : error.name)
  process.exitCode = 1
} finally {
  if (id) {
    const deleted = await request(`${paths[scope]}/${id}`, 'DELETE', owner)
    if (deleted.status !== 204) {
      console.error('검증 업무 정리 실패', deleted.status)
      process.exitCode = 1
    }
  }
}
