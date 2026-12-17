// 업무 메모 서식·자동 저장 검증(2026-12-10). 로컬 데모(localhost:15174, ttech_demo)에 검증용 개인 업무를 만들고 끝나면 지운다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node scripts/assistant-eval/stress/with-demo-auth.mjs scripts/verify-work-notes.mjs [--browser]
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const base = 'http://localhost:15174'
const markdown = '# 회의 메모\n- [x] 견적 확인\n- [ ] 납품 일정 **확정**\n참고: [사양서](https://example.com/spec)\n<script>alert(1)</script>'

async function request(path, method = 'GET', cookie, data) {
  return fetch(`${base}/api/team/${path}`, {
    method, headers: { origin: base, ...(cookie && { cookie }), 'content-type': 'application/json' }, body: data && JSON.stringify(data),
  })
}
async function login(team, member = 1) {
  const response = await request('auth/login', 'POST', undefined, { email: `team${team}.member${member}@example.test`, password: process.env.STRESS_PASSWORD })
  assert.equal(response.status, 200, '데모 로그인')
  return response.headers.getSetCookie()[0].split(';')[0]
}

async function verifyBrowser(id) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH ?? 'playwright')
  const browser = await chromium.launch({ channel: 'msedge' })
  let step = '로그인'
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
    await page.goto(`${base}/#personal-calendar`, { waitUntil: 'networkidle' })
    await page.getByLabel('이메일').fill('team1.member1@example.test')
    await page.getByLabel('비밀번호').fill(process.env.STRESS_PASSWORD)
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    await page.waitForLoadState('networkidle')

    step = '전체 상세의 메모 서식'
    await page.goto(`${base}/#personal-work/${id}`, { waitUntil: 'networkidle' })
    const memo = page.locator('.sw-memo-field')
    await memo.getByRole('heading', { name: '회의 메모' }).waitFor()
    assert.equal(await memo.getByRole('checkbox', { name: '완료', exact: true }).count(), 1, '완료 할 일 표시')
    assert.equal(await memo.getByRole('link', { name: '사양서' }).getAttribute('href'), 'https://example.com/spec', '링크 표시')
    assert.equal(await memo.locator('strong', { hasText: '확정' }).count(), 1, '굵게 표시')
    assert.ok((await memo.textContent()).includes('<script>alert(1)</script>'), '태그는 글자로 표시')
    assert.equal(await page.locator('.sw-memo script').count(), 0, '태그를 실행하지 않음')

    step = '읽기 화면(2026-12-17: 저장된 업무는 읽기로 열고 수정 버튼으로 입력)'
    assert.equal(await page.locator('.sw-memo-field textarea').count(), 0, '읽기 화면에는 입력란 없음')

    step = '메모 자동 저장'
    await page.getByRole('button', { name: '수정', exact: true }).click()
    const saved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(`/${id}/notes`))
    await memo.getByRole('textbox', { name: '업무 내용 / 비고' }).fill('## 자동 저장 확인\n- 첫 줄')
    assert.equal((await saved).status(), 200, '입력을 멈추면 메모 저장')
    await memo.getByText(/메모 자동 저장됨/u).waitFor()

    step = '새로고침 뒤 저장된 메모'
    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('.sw-memo-field').getByRole('heading', { name: '자동 저장 확인' }).waitFor()

    step = 'ERP 업체정보 없음'
    assert.equal(await page.getByRole('button', { name: 'ERP 업체정보' }).count(), 0, 'ERP 업체정보 버튼은 2026-12-17 제거')

    step = '인쇄(수정 화면에서도 메모 서식 적용본)'
    await page.getByRole('button', { name: '수정', exact: true }).click()
    await page.emulateMedia({ media: 'print' })
    for (const name of ['저장', '취소', '인쇄', '링크 복사', '테크 열기']) assert.equal(await page.getByRole('button', { name, exact: true }).isVisible(), false, `인쇄에서 '${name}' 숨김`)
    assert.equal(await page.locator('.sw-memo-field textarea').isVisible(), false, '인쇄에서 입력란 숨김')
    await page.locator('.sw-memo-field .sw-print-only').getByRole('heading', { name: '자동 저장 확인' }).waitFor()
    await page.emulateMedia({ media: 'screen' })

    step = '새 업무 메모 임시 보관'
    await page.goto(`${base}/#personal-calendar`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: '새 업무 등록' }).click()
    await page.getByRole('dialog').getByRole('textbox', { name: '업무 내용 / 비고' }).fill('임시 메모 검증')
    await page.getByRole('dialog').getByRole('button', { name: '업무 패널 닫기', exact: true }).click()
    await page.getByRole('button', { name: '새 업무 등록' }).click()
    assert.equal(await page.getByRole('dialog').getByRole('textbox', { name: '업무 내용 / 비고' }).inputValue(), '임시 메모 검증', '닫았다 열어도 메모 유지')
    await page.getByRole('dialog').getByText('작성 중이던 메모를 불러왔습니다.').waitFor()
    await page.getByRole('dialog').getByRole('textbox', { name: '업무 내용 / 비고' }).fill('')
    console.log('Edge: 메모 서식 표시(제목·할 일·굵게·링크, 태그는 글자), 자동 저장 후 새로고침 유지, ERP 버튼 없음, 인쇄 화면, 새 업무 메모 임시 보관 확인')
  } catch (error) {
    console.error('브라우저 검증 실패 단계', step)
    throw error
  } finally {
    await browser.close()
  }
}

let id, owner
try {
  assert.ok(process.env.STRESS_PASSWORD, '데모 인증값 필요')
  owner = await login(1)
  const teammate = await login(1, 2)
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const created = await request('personal/work', 'POST', owner,
    { title: `메모 검증 ${randomUUID()}`, company: '검증업체', category: 'MEETING', status: 'WAITING', startDate: today, dueDate: today })
  assert.equal(created.status, 201, '검증 업무 등록')
  const initial = await created.json()
  id = initial.id
  const put = await request(`personal/work/${id}/notes`, 'PUT', owner, { notes: markdown, baseVersion: initial.version })
  assert.equal(put.status, 200, '메모만 저장')
  const work = await (await request(`personal/work/${id}`, 'GET', owner)).json()
  assert.equal(work.notes, markdown, '저장한 메모 조회')
  assert.equal(work.status, 'WAITING', '다른 칸은 그대로')
  assert.equal((await request(`personal/work/${id}/notes`, 'PUT', owner, { notes: 'x', status: 'DONE' })).status, 400, '메모 외 칸 거부')
  assert.equal((await request(`personal/work/${id}/notes`, 'PUT', teammate, { notes: 'x' })).status, 404, '다른 사람의 개인 업무 메모 변경 차단')
  console.log('API: 메모만 저장, 다른 칸 유지, 다른 칸·다른 사람 차단 확인')
  if (process.argv.includes('--browser')) await verifyBrowser(id)
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : error.name)
  process.exitCode = 1
} finally {
  if (id) {
    const deleted = await request(`personal/work/${id}`, 'DELETE', owner)
    if (deleted.status !== 204) { console.error('검증 업무 정리 실패', deleted.status); process.exitCode = 1 }
  }
}
