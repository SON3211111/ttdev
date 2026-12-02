// 직전 결과 없는 부분집합 후속(2026-12-02) 브라우저 확인(localhost:15174, Edge, 평가검증팀 실제 로그인).
// 평가 스크립트가 따라 하는 화면 규칙(lastResult: 조회 결과면 갱신, 원문 있는 파생 답이면 유지, 안내·확인 질문이면 비움)을 실제 화면에서 확인한다.
// 사용: PLAYWRIGHT_MODULE_PATH=<playwright> node with-demo-auth.mjs followup-browser.mjs [결과 폴더]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sql } from './sql.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH)
const out = process.argv[2] ?? 'results/evalteam-20261202/browser'
mkdirSync(out, { recursive: true })
const base = 'http://localhost:15174'
const email = 'eval.member1@example.test'
const T = sql(`SELECT team_id AS team FROM team_users WHERE email=N'${email}'`)[0].team
const ids = cond => sql(`SELECT w.id FROM team_work w WHERE w.personal_owner_id IS NULL AND w.team_id=${T} AND ${cond}`).map(r => r.id).sort((a, b) => a - b)
const company = name => `REPLACE(ISNULL(w.company,N''),N' ',N'')=N'${name}'`
const sessions = [
  { id: 'S1', title: '안내 답 뒤의 그중', turns: [
    { q: '우리 팀 KT 미완료 업무 알려줘', want: ids(`w.status<>'DONE' AND ${company('KT')}`) },
    { q: '네이버는?', record: true },
    { q: '그중 대기는?', clarify: /직전 답에는 이어서 좁힐 업무 조회 결과가 없어요/u }] },
  { id: 'S2', title: '조회 결과 뒤의 그중(대조군)', turns: [
    { q: '우리 팀 KT 미완료 업무 알려줘', want: ids(`w.status<>'DONE' AND ${company('KT')}`) },
    { q: '그중 대기는?', want: ids(`w.status='WAITING' AND ${company('KT')}`) }] },
]
const browser = await chromium.launch({ channel: 'msedge' })
const results = []
for (const s of sessions) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15000)
  const login = await page.request.post(base + '/api/team/auth/login', { headers: { origin: base }, data: { email, password: process.env.STRESS_PASSWORD } })
  assert.equal(login.status(), 200)
  await page.goto(base + '/#assistant')
  for (const [i, t] of s.turns.entries()) {
    try {
      const sent = page.waitForRequest(r => r.url().endsWith('/api/team/assistant') && r.method() === 'POST', { timeout: 45000 })
      const response = page.waitForResponse(r => r.url().endsWith('/api/team/assistant') && r.request().method() === 'POST', { timeout: 45000 })
      await page.locator('#assistant-question').fill(t.q)
      await page.getByRole('button', { name: '질문하기', exact: true }).click()
      const request = JSON.parse((await sent).postData() ?? '{}')
      const res = await response
      assert.equal(res.status(), 200)
      const data = await res.json()
      await page.locator('.sw-assistant-pending').waitFor({ state: 'detached' }).catch(() => {})
      const shownText = await page.locator('.sw-assistant-answer').last().innerText()
      // 화면은 대화마다 같은 대화 ID를 보낸다(직전 결과는 서버가 보관한 턴 기록으로 판단, lastResult는 보내지 않음).
      assert.match(String(request.conversation ?? ''), /^[0-9a-f-]{36}$/u, '대화 ID 없음')
      if (i > 0) assert.equal(request.conversation, s.conversation, '대화 ID가 바뀜')
      s.conversation = request.conversation
      assert.equal(request.lastResult, undefined, 'lastResult를 아직 보냄')
      if (t.want) {
        // 건수형 답은 원문 목록 없이 참조 링크(referenceRoutes)만 준다. 그때는 링크 ID가 기대 집합 안에 있는지 본다.
        const routes = (data.sources ?? []).length ? data.sources.map(x => x.route) : data.workSummary?.referenceRoutes ?? []
        const got = routes.map(route => Number(String(route).match(/work\/(\d+)/u)?.[1])).filter(Number.isFinite).sort((a, b) => a - b)
        assert.equal(data.workSummary?.total, t.want.length, `total ${data.workSummary?.total} ≠ SQL ${t.want.length}`)
        if ((data.sources ?? []).length) assert.deepEqual(got, t.want.slice(0, 10), 'ID 집합 불일치')
        else assert.ok(got.every(id => t.want.includes(id)), 'ID 집합 밖 링크')
      }
      if (t.clarify) {
        assert.equal(data.workSummary, undefined, `확인 대신 ${data.workSummary?.total}건 조회`)
        assert.match(shownText, t.clarify)
      }
      results.push({ session: s.id, turn: i + 1, q: t.q, passed: true, conversation: request.conversation, kind: data.kind ?? null,
        verification: data.verification?.status ?? null, total: data.workSummary?.total ?? null, shown: shownText.split('\n')[0].slice(0, 100) })
    } catch (error) {
      results.push({ session: s.id, turn: i + 1, q: t.q, passed: false, error: String(error.message).slice(0, 300) })
    }
    await page.screenshot({ path: `${out}/${s.id}-${i + 1}.png`, fullPage: true })
  }
  await page.close()
}
await browser.close()
const summary = { base, browser: 'msedge', account: 'eval.member1(평가검증팀)', passed: `${results.filter(r => r.passed).length}/${results.length}` }
writeFileSync(`${out}/followup-browser.json`, JSON.stringify({ summary, results }, null, 1))
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.session}-${r.turn} ${r.q} ${r.passed ? `conversation=${String(r.conversation).slice(0, 8)} kind=${r.kind} total=${r.total} | ${r.shown}` : r.error}`)
console.log(JSON.stringify(summary))
