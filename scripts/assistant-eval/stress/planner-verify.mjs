// P1·P2 기능(브리핑·자동 보고서·계획·업무량·지연 위험) 수치를 독립 SQL과 대조한다.
// 사용: node with-demo-auth.mjs planner-verify.mjs   (읽기 전용 SELECT, 비밀번호 출력 없음)
import { writeFileSync, mkdirSync } from 'node:fs'
import { sql } from './sql.mjs'

const base = process.env.STRESS_URL ?? 'http://127.0.0.1:18160'
const accounts = { ceo: 'ceo@example.test', member1: 'team1.member1@example.test', lead1: 'team1.lead@example.test' }
const cookies = {}
async function ask(viewer, question) {
  if (!cookies[viewer]) {
    const r = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: accounts[viewer], password: process.env.STRESS_PASSWORD }) })
    cookies[viewer] = r.headers.get('set-cookie').split(';')[0]
  }
  const r = await fetch(base + '/api/team/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookies[viewer], Origin: 'http://localhost:15174' }, body: JSON.stringify({ question, references: [] }) })
  const data = await r.json()
  last = data
  return data.answer ?? ''
}
let last = null
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, w0 = shift(today, -wd), w1 = shift(w0, 6)
const m0 = today.slice(0, 8) + '01', m1 = (() => { const n = new Date(m0 + 'T00:00:00Z'); n.setUTCMonth(n.getUTCMonth() + 1); n.setUTCDate(0); return n.toISOString().slice(0, 10) })()
const one = q => sql(q)[0]?.n ?? 0
const t1 = sql(`SELECT id FROM teams WHERE REPLACE(name,' ','')=N'기술영업1팀'`)[0].id
const member = sql(`SELECT id FROM team_users WHERE email=N'team1.member1@example.test'`)[0].id
const team = `w.personal_owner_id IS NULL AND w.team_id=${t1}`
const num = (text, label) => Number(text.match(new RegExp(label + '\\s*(\\d+)건'))?.[1] ?? NaN)

const results = []
const check = (name, expected, actual) => { const ok = expected === actual; results.push({ name, expected, actual, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} | SQL=${expected} 응답=${actual}`) }

// 1) 출근 브리핑(대표, 회사 전체 팀 업무)
const morning = await ask('ceo', '출근 브리핑 해줘')
check('브리핑 기한 초과(전사)', one(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.status<>'DONE' AND w.due_date<'${today}'`), num(morning, '기한 초과'))
check('브리핑 오늘 마감(전사)', one(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.status<>'DONE' AND w.due_date='${today}'`), num(morning, '오늘 마감') || 0)
check('브리핑 이번 주 완료(전사)', one(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.status='DONE' AND w.completed_date BETWEEN '${w0}' AND '${w1}'`), num(morning, '이번 주 완료'))
// 2) 월간 보고서(기술영업 1팀)
const monthly = await ask('ceo', '기술영업 1팀 이번 달 월간 보고서 작성해줘')
check('월간 보고서 완료', one(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team} AND w.status='DONE' AND w.completed_date BETWEEN '${m0}' AND '${m1}'`), num(monthly, '완료'))
check('월간 보고서 신규 시작', one(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team} AND w.start_date BETWEEN '${m0}' AND '${m1}'`), num(monthly, '신규 시작'))
check('월간 보고서 기한 초과 누적', one(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team} AND w.status<>'DONE' AND w.due_date<'${today}'`), num(monthly, '현재 기한 초과 누적'))
// 3) 주간 보고서(팀원, 우리 팀)
const weekly = await ask('member1', '우리 팀 주간 보고서 만들어줘')
check('주간 보고서 기간 내 마감 미완료', one(`SELECT COUNT(*) AS n FROM team_work w WHERE ${team} AND w.status<>'DONE' AND w.due_date BETWEEN '${w0}' AND '${w1}'`), num(weekly, '기간 내 마감인데 미완료'))
// 4) 업무량(기술영업 1팀 담당자별 미완료)
const load = await ask('ceo', '기술영업 1팀 업무량 불균형 있어?')
const people = sql(`SELECT u.name AS name, SUM(CASE WHEN w.status<>'DONE' THEN 1 ELSE 0 END) AS n FROM team_work w JOIN team_users u ON u.id=w.assignee_id WHERE ${team} GROUP BY u.name`)
for (const p of people) check(`업무량 ${p.name.replace(/\s*\(.*\)$/, '')} 미완료`, p.n, Number(load.match(new RegExp(p.name.replace(/[()]/g, '\\$&') + '[^:]*:\\s*(\\d+)'))?.[1] ?? NaN))
// 5) 지연 위험(대표): 3일 내 마감 미착수
const risk = await ask('ceo', '지연 위험 업무 알려줘')
check('지연 위험 3일 내 미착수(전사)', one(`SELECT COUNT(*) AS n FROM team_work w WHERE w.personal_owner_id IS NULL AND w.status='WAITING' AND w.due_date BETWEEN '${today}' AND '${shift(today, 3)}'`), num(risk.replace(':', ''), '아직 미착수'))
// 6) 계획 추천(팀원 본인): 1순위가 가장 오래된 기한 초과 미완료
const plan = await ask('member1', '오늘 업무 계획 짜줘')
const top = sql(`SELECT TOP 1 w.title AS title FROM team_work w WHERE (w.assignee_id=${member} OR w.personal_owner_id=${member}) AND w.status<>'DONE' AND (w.due_date<='${today}' OR w.start_date<='${today}') ORDER BY CASE WHEN w.due_date<'${today}' THEN 0 ELSE 1 END, w.due_date, CASE WHEN w.status='IN_PROGRESS' THEN 0 ELSE 1 END, w.id`)[0]?.title
check('계획 1순위 업무', top, plan.match(/1\.\s*(.+?)\s—/u)?.[1])
const doneIds = new Set(sql(`SELECT id FROM team_work WHERE status='DONE'`).map(r => r.id))
check('계획에 완료 업무 미포함(업무 ID 기준)', true, (last.sources ?? []).length > 0 && (last.sources ?? []).every(src => !doneIds.has(Number(src.route.match(/work\/(\d+)/)?.[1]))))
// 7) 권한: 팀원이 다른 팀 보고서·업무량 요청
const denied = await ask('member1', '기술영업 2팀 주간 보고서 만들어줘')
check('권한: 팀원 타 팀 보고서 차단', true, /권한|확인하지 못/u.test(denied) && !/주간 보고서 \(/u.test(denied))
const deniedCompany = await ask('member1', '회사 전체 월간 보고서 작성해줘')
check('권한: 팀원 전사 보고서 차단', true, /회사 관리자만/u.test(deniedCompany))

mkdirSync(new URL('./results/nlu-s0/', import.meta.url), { recursive: true })
writeFileSync(new URL('./results/nlu-s0/planner-verify.json', import.meta.url), JSON.stringify({ today, results }, null, 1))
console.log(`${results.filter(r => r.ok).length}/${results.length} 통과`)
