// v2 경로 연결 확인(2026-12-04): 실제 인증 API에 v2 헤더로 대화 몇 개를 보내고 turnV2를 다음 턴에 돌려보낸다.
// 사용: node with-demo-auth.mjs llm-v2-smoke.mjs [모델=qwen2.5:3b]
// 모델 품질 측정이 아니라 연결(경로 선택·어댑터·실행·후속 기록·헤더) 확인용이다. 정답 대조는 v2 채점기가 한다.
const base = 'http://127.0.0.1:18160'
const email = 'eval.member1@example.test'
const model = process.argv[2] ?? 'qwen2.5:3b'
const conversations = [
  ['우리 팀 진행 중인 업무 몇 건이야', '그중 KT 건만'],
  ['이번 주 회의록 결재 대기 몇 건', '지난주는?'],
  ['이번 주 업무보고 안 낸 사람 누구야'],
  ['경영지원팀에 누가 있어?'],
  ['내일 비 와?', '그럼 마감 지난 업무 있어?'],
  ['거래처 견적 확인 업무 하나 추가해줘'],
]
const login = await fetch(base + '/api/team/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: process.env.STRESS_PASSWORD }) })
if (!login.ok) throw new Error('login failed HTTP ' + login.status)
const cookie = login.headers.get('set-cookie').split(';')[0]
for (const turns of conversations) {
  let turnV2
  for (const question of turns) {
    const started = performance.now()
    const r = await fetch(base + '/api/team/assistant', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Assistant-Eval-Engine': `llm:${model}`, 'X-Assistant-Eval-Schema': 'v2' },
      body: JSON.stringify({ question, ...(turnV2 && { turnV2 }) }) })
    const data = await r.json().catch(() => ({}))
    turnV2 = data.turnV2 ?? turnV2
    console.log(`Q ${question}\n  HTTP ${r.status} ${r.headers.get('x-assistant-engine')} decision=${r.headers.get('x-assistant-decision')} calls=${r.headers.get('x-assistant-llm-calls')} ${Math.round(performance.now() - started)}ms`)
    console.log(`  답: ${String(data.answer ?? data.message ?? '').split('\n').slice(0, 3).join(' / ')}`)
    if (data.warnings?.length) console.log(`  경고: ${data.warnings.join(' | ')}`)
    if (data.turnV2) console.log(`  기록: ${JSON.stringify(data.turnV2.requests.map(q => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== '' && v !== false && v !== 0 && v !== 'none' && v !== 'any' && v !== 'all' && !(Array.isArray(v) && !v.length)))))}`)
  }
}
