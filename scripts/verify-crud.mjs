// 전체 CRUD·권한 점검(2026-12-22). 빈 DB의 격리 백엔드에서만 돈다(운영·데모 DB 금지).
// 사용: TEAM_VERIFY_URL=http://127.0.0.1:18170 node scripts/verify-crud.mjs
// 관리자 계정 생성 → 직원 계정 → 팀·개인·전체 업무 → 메모·상태·협업자·첨부·납품 → 회의·후속 업무 → 주간 보고
// → 대시보드·알림·업체 → 조직 관리(직급·삭제) → 비밀번호·로그아웃. 실패해도 끝까지 돌고 요약을 낸다.
const base = process.env.TEAM_VERIFY_URL
if (!base || !/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base)) throw new Error('Use an isolated local team test server.')

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' — ' + detail : ''}`) }

async function call(cookie, method, path, value, raw) {
  const headers = { ...(cookie && { Cookie: cookie }) }
  let bodyValue
  if (raw) { bodyValue = raw.body; headers['Content-Type'] = raw.type }
  else if (value !== undefined) { bodyValue = JSON.stringify(value); headers['Content-Type'] = 'application/json' }
  const response = await fetch(base + '/api/team/' + path, { method, headers, body: bodyValue })
  const type = response.headers.get('content-type') ?? ''
  const data = response.status === 204 ? null : type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer())
  return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}
const expect = async (name, expected, cookie, method, path, value, raw) => {
  const result = await call(cookie, method, path, value, raw)
  check(name, result.status === expected, `${method} ${path} → ${result.status}${result.data?.code ? ' ' + result.data.code : ''} (기대 ${expected})`)
  return result
}

const today = '2026-12-22', monday = '2026-12-21', password = 'verify-pass-1'
const work = (extra = {}) => ({ title: '점검 업무', company: '점검상사', category: 'QUOTE', startDate: today, dueDate: '2026-12-24', status: 'WAITING', ...extra })

// 1. 처음 설정과 계정
const first = await call(null, 'GET', 'auth/session')
check('빈 DB는 처음 설정 필요', first.data?.setupRequired === true)
const team1 = first.data.teams.find(team => team.name === '기술영업 1팀').id
const team2 = first.data.teams.find(team => team.name === '기술영업 2팀').id
const admin = (await expect('관리자 처음 설정', 200, null, 'POST', 'auth/setup', { email: 'admin@verify.test', name: '관리자', password })).cookie
await expect('처음 설정은 한 번만', 409, null, 'POST', 'auth/setup', { email: 'x@verify.test', name: 'x', password }).catch(() => {})

const people = {}
for (const [key, name, title, team] of [['lead1', '팀장일', '팀장', team1], ['m1', '팀원일', '프로', team1], ['m2', '팀원이', '프로', team1], ['lead2', '팀장이', '팀장', team2], ['m3', '팀원삼', '프로', team2]]) {
  const created = await expect(`계정 생성 ${name}`, 201, admin, 'POST', 'users', { name, email: `${key}@verify.test`, password, title, teamId: team })
  people[key] = { id: created.data?.id ?? created.data?.user?.id }
}
await expect('같은 이메일 계정 생성 거절', 409, admin, 'POST', 'users', { name: '중복', email: 'm1@verify.test', password, title: '프로', teamId: team1 })
await expect('팀장 중복 거절', 409, admin, 'POST', 'users', { name: '둘째팀장', email: 'lead1b@verify.test', password, title: '팀장', teamId: team1 })
for (const key of Object.keys(people)) {
  const login = await expect(`로그인 ${key}`, 200, null, 'POST', 'auth/login', { email: `${key}@verify.test`, password })
  people[key].cookie = login.cookie
  people[key].id ??= login.data?.user?.id
}
await expect('틀린 비밀번호 로그인 거절', 401, null, 'POST', 'auth/login', { email: 'm1@verify.test', password: 'wrong-pass' })
await expect('직원은 계정 생성 불가', 403, people.lead1.cookie, 'POST', 'users', { name: 'x', email: 'x2@verify.test', password, title: '프로', teamId: team1 })
await expect('로그인 없이 업무 조회 거절', 401, null, 'GET', 'work')
const { lead1, m1, m2, lead2, m3 } = people

// 2. 팀 업무 CRUD
await expect('제목 없는 업무 거절', 400, m1.cookie, 'POST', 'work', work({ title: '' }))
await expect('마감이 시작보다 빠르면 거절', 400, m1.cookie, 'POST', 'work', work({ dueDate: '2026-12-01' }))
const created = await expect('팀 업무 등록', 201, m1.cookie, 'POST', 'work', work({ time: '10:00', endTime: '11:00', alerts: ['당일'] }))
const id = created.data?.id
check('등록 값 그대로 저장', created.data?.title === '점검 업무' && created.data?.company === '점검상사' && created.data?.assigneeId === m1.id && created.data?.time === '10:00')
const listed = await expect('팀 업무 목록 조회', 200, m2.cookie, 'GET', `work?from=2026-12-01&to=2026-12-31`)
check('목록에 새 업무 포함(같은 팀 동료)', Array.isArray(listed.data) && listed.data.some(item => item.id === id))
const one = await expect('업무 상세 조회', 200, m1.cookie, 'GET', `work/${id}`)
const edited = await expect('업무 수정', 200, m1.cookie, 'PUT', `work/${id}`, { ...work({ title: '점검 업무 수정' }), baseVersion: one.data?.version })
check('수정 값 반영·버전 바뀜', edited.data?.title === '점검 업무 수정' && edited.data?.version !== one.data?.version)
await expect('옛 버전으로 수정하면 충돌', 409, m1.cookie, 'PUT', `work/${id}`, { ...work({ title: '덮어쓰기' }), baseVersion: one.data?.version })
const noted = await expect('메모 자동 저장', 200, m1.cookie, 'PUT', `work/${id}/notes`, { notes: '메모 내용', baseVersion: edited.data?.version })
check('메모 저장 확인', (await call(m1.cookie, 'GET', `work/${id}`)).data?.notes === '메모 내용')
const progressed = await expect('상태 변경(진행 중)', 200, m1.cookie, 'PUT', `work/${id}/status`, { status: 'IN_PROGRESS' })
check('상태 반영', progressed.data?.status === 'IN_PROGRESS')
await expect('같은 팀 동료는 수정 불가', 403, m2.cookie, 'PUT', `work/${id}/status`, { status: 'DONE' })
await expect('같은 팀 동료는 삭제 불가', 403, m2.cookie, 'DELETE', `work/${id}`)
await expect('다른 팀 프로는 조회 불가', 403, m3.cookie, 'GET', `work?team=${team1}&from=2026-12-01&to=2026-12-31`)
await expect('다른 팀 팀장도 조회 불가(관리자만)', 403, lead2.cookie, 'GET', `work?team=${team1}&from=2026-12-01&to=2026-12-31`)
await expect('관리자는 다른 팀 업무 조회 가능', 200, admin, 'GET', `work?team=${team1}&from=2026-12-01&to=2026-12-31`)
await expect('다른 팀 팀장은 등록 불가', 403, lead2.cookie, 'POST', `work?team=${team1}`, work())
const history = await expect('변경 이력 조회', 200, m1.cookie, 'GET', `work/${id}/history`)
check('이력에 상태 변경 기록', Array.isArray(history.data) && history.data.some(item => item.changes?.status))

// 3. 협업자(멤버)
const current = (await call(m1.cookie, 'GET', `work/${id}`)).data
await expect('멤버 추가', 200, m1.cookie, 'PUT', `work/${id}`, { ...work({ title: current.title, status: current.status }), collaboratorIds: [m2.id], baseVersion: current.version })
await expect('멤버는 상태 변경 가능', 200, m2.cookie, 'PUT', `work/${id}/status`, { status: 'DONE' })
check('완료일 기록', (await call(m1.cookie, 'GET', `work/${id}`)).data?.completedDate === today)
await expect('멤버는 삭제 불가', 403, m2.cookie, 'DELETE', `work/${id}`)

// 4. 첨부 파일
const pdf = Buffer.from('%PDF-1.7\n점검\n%%EOF\n')
const file = await expect('PDF 첨부', 201, m1.cookie, 'POST', `work/${id}/attachments?name=${encodeURIComponent('점검.pdf')}`, undefined, { body: pdf, type: 'application/pdf' })
const fileId = file.data?.id
await expect('실행 파일 첨부 거절', 400, m1.cookie, 'POST', `work/${id}/attachments?name=x.exe`, undefined, { body: Buffer.from('MZ....'), type: 'application/octet-stream' })
const files = await expect('첨부 목록', 200, m2.cookie, 'GET', `work/${id}/attachments`)
check('첨부 목록에 파일', Array.isArray(files.data) && files.data.some(item => item.id === fileId))
const download = await expect('첨부 내려받기', 200, m2.cookie, 'GET', `work/${id}/attachments/${fileId}`)
check('내려받은 내용 같음', Buffer.isBuffer(download.data) && download.data.equals(pdf))
await expect('첨부 삭제', 204, m1.cookie, 'DELETE', `work/${id}/attachments/${fileId}`)

// 5. 견적 → 납품 연결
const delivery = await expect('완료 견적에서 납품 등록', 201, m1.cookie, 'POST', `work/${id}/delivery`, { title: '점검 납품', startDate: '2026-12-28', dueDate: '2026-12-30' })
check('납품이 견적을 가리킴', delivery.data?.sourceQuoteId === id && delivery.data?.company === '점검상사')

// 6. 개인·전체 공개 업무
const personal = await expect('개인 업무 등록', 201, m1.cookie, 'POST', 'personal/work', work({ title: '개인 메모 업무' }))
await expect('다른 사람은 개인 업무 못 봄', 404, m2.cookie, 'GET', `personal/work/${personal.data?.id}`)
check('팀 목록에 개인 업무 없음', !(await call(m2.cookie, 'GET', 'work?from=2026-12-01&to=2026-12-31')).data?.some(item => item.id === personal.data?.id))
await expect('개인 업무 삭제', 204, m1.cookie, 'DELETE', `personal/work/${personal.data?.id}`)
const company = await expect('전체 공개 업무 등록', 201, m1.cookie, 'POST', 'company/work', work({ title: '전사 공개 업무' }))
const seen = await expect('다른 팀이 전사 공개 업무 조회', 200, m3.cookie, 'GET', `company/work?team=${team1}&from=2026-12-01&to=2026-12-31`)
check('다른 팀 목록에 공개 업무 포함', Array.isArray(seen.data) && seen.data.some(item => item.id === company.data?.id))
await expect('다른 팀은 공개 업무 수정 불가', 403, m3.cookie, 'PUT', `company/work/${company.data?.id}/status`, { status: 'DONE' })

// 7. 회의
await expect('월요일 아닌 주간회의 거절', 400, m1.cookie, 'PUT', `meetings/weekly/${today}`, { agenda: 'x' })
await expect('빈 회의록 거절', 400, m1.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '', decisions: '', followups: '', baseVersion: null })
const meeting = await expect('일일회의 저장', 200, m1.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '안건', decisions: '결정', followups: '', workIds: [id], time: '09:00', place: '회의실', attendeeIds: [m1.id, m2.id], baseVersion: null })
check('회의 내용·연결 업무 저장', meeting.data?.agenda === '안건' && meeting.data?.workIds?.includes(id))
await expect('작성자 아닌 사람은 회의록 수정 불가', 403, m2.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '덮어쓰기', baseVersion: meeting.data?.version })
const updatedMeeting = await expect('작성자가 회의록 수정', 200, m1.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '안건 수정', decisions: '결정', followups: '', baseVersion: meeting.data?.version })
check('회의 수정 반영', updatedMeeting.data?.agenda === '안건 수정')
await expect('다른 팀 업무는 회의에 연결 불가', 400, lead2.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '2팀 안건', workIds: [id], baseVersion: null })
const followup = await expect('회의 후속 업무 등록', 201, m1.cookie, 'POST', `meetings/daily/${today}/followups`, { title: '후속 업무', assigneeId: m2.id, dueDate: '2026-12-26' })
check('후속 업무 연결', followup.data?.followupIds?.length === 1)
const linked = await expect('업무의 연계 회의 조회', 200, m1.cookie, 'GET', `work/${id}/meetings`)
check('연계 회의에 오늘 일일회의', Array.isArray(linked.data) && linked.data.some(item => item.kind === 'daily' && item.day === today))
await expect('회의 목록 조회', 200, m2.cookie, 'GET', 'meetings/daily?month=2026-12')

// 8. 주간 보고
await expect('월요일 아닌 주 거절', 400, m1.cookie, 'PUT', `reports/${today}/personal`, { submit: false })
await expect('개인 보고 임시 저장', 200, m1.cookie, 'PUT', `reports/${monday}/personal`, { accomplishments: '한 일', issues: '', nextPlan: '할 일', submit: false })
const report = await call(m1.cookie, 'GET', `reports/${monday}`)
const draftVersion = report.data?.personal?.version ?? report.data?.mine?.version
await expect('개인 보고 제출', 200, m1.cookie, 'PUT', `reports/${monday}/personal`, { accomplishments: '한 일', issues: '', nextPlan: '할 일', submit: true, baseVersion: draftVersion })
await expect('제출한 보고는 수정 불가', 409, m1.cookie, 'PUT', `reports/${monday}/personal`, { accomplishments: '고침', submit: false })
await expect('다른 팀 팀장은 팀 보고 작성 불가', 403, lead2.cookie, 'PUT', `reports/${monday}/team?team=${team1}`, { accomplishments: 'x', submit: false })
await expect('팀장이 팀 보고 저장', 200, lead1.cookie, 'PUT', `reports/${monday}/team`, { accomplishments: '팀 성과', issues: '', nextPlan: '', submit: false, baseVersion: null })
await expect('보고서 조회', 200, lead1.cookie, 'GET', `reports/${monday}`)

// 9. 대시보드·알림·업체·사람
for (const [name, path, cookie] of [['팀 대시보드', 'dashboard', m1.cookie], ['대시보드 개요', 'dashboard/overview', lead1.cookie], ['개인 대시보드', 'personal/dashboard', m1.cookie],
  ['업체 목록', 'work/companies', m1.cookie], ['팀원 목록', 'members', m1.cookie], ['알림', 'notifications', m2.cookie]]) await expect(name + ' 조회', 200, cookie, 'GET', path)
const companies = (await call(m1.cookie, 'GET', 'work/companies')).data
check('업체 목록에 점검상사', JSON.stringify(companies ?? '').includes('점검상사'))
const notices = (await call(m2.cookie, 'GET', 'notifications')).data
check('멤버·후속 담당자에게 알림 생김', JSON.stringify(notices ?? '').length > 2 && (Array.isArray(notices) ? notices.length : (notices?.items?.length ?? 0)) > 0)
await expect('알림 모두 읽음', 204, m2.cookie, 'POST', 'notifications/read', {}).catch(() => {})

// 10. 관리자: 읽기 전용, 조직 관리
await expect('관리자는 팀 업무 등록 불가', 403, admin, 'POST', `work?team=${team1}`, work())
await expect('관리자 사용자 목록', 200, admin, 'GET', 'users')
await expect('관리자 팀 추가', 201, admin, 'POST', 'teams', { name: '점검팀', kind: 'SALES', location: '본사' }).catch(() => {})
await expect('관리자 직급 변경', 200, admin, 'PUT', `users/${m2.id}`, { teamId: team1, title: '프로', managedTeamId: null })
await expect('직원은 직급 변경 불가', 403, lead1.cookie, 'PUT', `users/${m2.id}`, { teamId: team1, title: '팀장' })
await expect('관리자 변경 이력', 200, admin, 'GET', 'users/history')

// 11. 업무 휴지통(2026-12-22): 지우면 휴지통으로, 주담당자만 보고 되살리기·영구 삭제. 휴지통 업무는 어느 목록·집계에도 안 나온다.
const totals = async () => JSON.stringify((await call(lead1.cookie, 'GET', 'dashboard/overview')).data?.totals)
const inList = async (cookie, path) => ((await call(cookie, 'GET', path)).data ?? []).some(item => item.id === id)
const beforeTotals = await totals()
const beforeHistory = (await call(m1.cookie, 'GET', `work/${id}/history`)).data?.length ?? 0
await expect('담당자가 업무 삭제(휴지통으로)', 204, m1.cookie, 'DELETE', `work/${id}`)
await expect('휴지통 업무 조회 404', 404, m1.cookie, 'GET', `work/${id}`)
await expect('휴지통 업무 수정 404', 404, m2.cookie, 'PUT', `work/${id}/status`, { status: 'DONE' })
check('휴지통 업무는 담당자 목록에 없음', !(await inList(m1.cookie, 'work?from=2026-12-01&to=2026-12-31')))
check('휴지통 업무는 멤버 목록에 없음', !(await inList(m2.cookie, 'work?from=2026-12-01&to=2026-12-31')))
check('휴지통 업무는 대시보드 집계에서 빠짐', (await totals()) !== beforeTotals)
check('휴지통 견적의 납품은 원본 견적 연결이 안 보임', (await call(m1.cookie, 'GET', `work/${delivery.data?.id}`)).data?.sourceQuoteId == null)
const m2Notices = (await call(m2.cookie, 'GET', 'notifications')).data?.items ?? []
check('휴지통 업무 알림은 열 수 없음 표시', m2Notices.filter(item => item.title.includes('멤버')).every(item => item.gone && !item.link))
const trash = await expect('담당자 휴지통 조회', 200, m1.cookie, 'GET', 'trash')
const trashed = trash.data?.find?.(item => item.id === id)
check('휴지통에 지운 업무와 삭제자·자동 삭제일', trashed?.space === 'team' && trashed?.deletedByName === '팀원일' && Date.parse(trashed?.purgeAt) - Date.parse(trashed?.deletedAt) === 30 * 86_400_000)
check('멤버의 휴지통에는 안 보임', !((await call(m2.cookie, 'GET', 'trash')).data ?? []).some(item => item.id === id))
await expect('멤버는 되살리기 불가', 404, m2.cookie, 'POST', `trash/${id}/restore`)
await expect('팀장도 되살리기 불가', 404, lead1.cookie, 'POST', `trash/${id}/restore`)
await expect('멤버는 영구 삭제 불가', 404, m2.cookie, 'DELETE', `trash/${id}`)
await expect('휴지통에 팀 질의 거절', 400, m1.cookie, 'GET', `trash?team=${team1}`)
const kept = await expect('회의록을 다시 저장해도', 200, m1.cookie, 'PUT', `meetings/daily/${today}`, { agenda: '안건 수정', decisions: '결정', followups: '', workIds: [], baseVersion: (await call(m1.cookie, 'GET', `meetings/daily/${today}`)).data?.version })
check('휴지통 업무의 회의록 연결은 남음', kept.data?.workIds?.includes(id))
const restored = await expect('담당자가 되살리기', 200, m1.cookie, 'POST', `trash/${id}/restore`)
check('되살린 업무의 멤버 유지', restored.data?.collaborators?.some(person => person.id === m2.id))
await expect('되살린 업무 조회', 200, m2.cookie, 'GET', `work/${id}`)
check('되살린 업무는 목록에 다시 나옴', await inList(m1.cookie, 'work?from=2026-12-01&to=2026-12-31'))
check('대시보드 집계가 원래대로', (await totals()) === beforeTotals)
check('납품의 원본 견적 연결 복원', (await call(m1.cookie, 'GET', `work/${delivery.data?.id}`)).data?.sourceQuoteId === id)
check('회의록 연결 복원', ((await call(m1.cookie, 'GET', `work/${id}/meetings`)).data ?? []).some(item => item.day === today))
check('변경 이력에 삭제·되살리기 2건 추가', ((await call(m1.cookie, 'GET', `work/${id}/history`)).data?.length ?? 0) === beforeHistory + 2)
check('되살린 뒤 휴지통에서 빠짐', !((await call(m1.cookie, 'GET', 'trash')).data ?? []).some(item => item.id === id))
await expect('다시 휴지통으로', 204, m1.cookie, 'DELETE', `work/${id}`)
await expect('휴지통에서 영구 삭제', 204, m1.cookie, 'DELETE', `trash/${id}`)
await expect('영구 삭제한 업무는 되살리기 불가', 404, m1.cookie, 'POST', `trash/${id}/restore`)
check('영구 삭제한 견적의 납품은 남고 연결만 끊김', (await call(m1.cookie, 'GET', `work/${delivery.data?.id}`)).data?.sourceQuoteId == null)
await expect('휴지통에 없는 업무 영구 삭제 404', 404, m1.cookie, 'DELETE', `trash/${delivery.data?.id}`)

// 12. 계정 삭제·비밀번호·로그아웃
await expect('계정 삭제', 204, admin, 'DELETE', `users/${m3.id}`).catch(() => {})
await expect('삭제한 계정 로그인 거절', 401, null, 'POST', 'auth/login', { email: 'm3@verify.test', password })
await expect('삭제한 계정 세션 무효', 401, m3.cookie, 'GET', 'work')
await expect('비밀번호 변경', 204, m1.cookie, 'POST', 'auth/password', { currentPassword: password, newPassword: 'verify-pass-2' })
await expect('새 비밀번호로 로그인', 200, null, 'POST', 'auth/login', { email: 'm1@verify.test', password: 'verify-pass-2' })
const out = await call(lead1.cookie, 'POST', 'auth/logout')
check('로그아웃', [200, 204].includes(out.status))
await expect('로그아웃 뒤 세션 무효', 401, lead1.cookie, 'GET', 'work')

const failed = results.filter(item => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} 통과`)
if (failed.length) { console.log('실패:'); for (const item of failed) console.log(' - ' + item.name + ' — ' + item.detail); process.exitCode = 1 }
