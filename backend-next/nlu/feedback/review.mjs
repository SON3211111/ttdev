// 피드백 검수 → 승인 데이터 → 재학습. 검수되지 않은 질문은 학습·검증 저장소에 들어가지 않는다.
// 사용(backend-next에서):
//   node nlu/feedback/review.mjs list                       대기 중인 피드백(마스킹된 질문·해석) 목록
//   node nlu/feedback/review.mjs approve <traceId> key=value ... [--verified]
//        라벨을 고쳐 승인(예: status=open intent=count). --verified면 검증된 질문 저장소에도 추가
//   node nlu/feedback/review.mjs reject <traceId>
//   node nlu/feedback/review.mjs retrain                    승인 데이터로 재학습 명령 출력(모델 교체는 평가 후 수동)
//   node nlu/feedback/review.mjs candidates                 사용자 행동으로 확정된 후보(처음 질문 → 최종 Plan, 사용자 확정/시스템 추론 조건 구분)
//   node nlu/feedback/review.mjs approve-candidate <id>     검수 승인한 후보를 검증된 질문 저장소에 추가(의미 필드만, 개체·날짜 제외)
//   node nlu/feedback/review.mjs reject-candidate <id>
// 최종 사용자 독립 평가 질문은 승인하지 말 것(평가 오염).
import { readFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { nluPath } from '../runtime/paths.mjs'
import { statusKeyOf } from '../../team/assistant-frame.mjs'

const dir = nluPath('feedback')
const approvedFile = nluPath('data', 'approved.jsonl')
const decisionsFile = join(dir, 'decisions.jsonl')
const verifiedFile = nluPath('registry', 'verified.jsonl')
const labels = JSON.parse(readFileSync(nluPath('labels.json'), 'utf8')).heads
const read = f => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const feedback = readdirSync(dir).filter(f => /^feedback-.*\.jsonl$/u.test(f)).flatMap(f => read(join(dir, f)))
const decided = new Map(read(decisionsFile).map(d => [d.traceId, d.decision]))
// 확정 후보: 같은 처음 질문(root)에서 마지막으로 확정된 Plan만 검수한다.
const candidates = [...new Map(readdirSync(dir).filter(f => /^confirmed-.*\.jsonl$/u.test(f)).sort().flatMap(f => read(join(dir, f))).map(c => [c.root, c])).values()]
// Plan → 검증 저장소의 의미 필드(업체·팀·사람·날짜 값은 저장하지 않는다)
function planFrame(plan) {
  const f = plan.filters
  const status = typeof f.status === 'object' && f.status ? statusKeyOf(f.status.include) ?? 'none' : f.status === 'overdue' ? 'open' : f.status ?? 'none'
  return { domain: plan.domain, intent: plan.intent, status, overdue: f.overdue || f.status === 'overdue' ? 1 : 0,
    scope: plan.scope === 'company' ? 'company' : plan.scope === 'team' && f.team === '우리팀' ? 'my_team' : 'none',
    date_field: ['due', 'start'].includes(f.period?.field) ? f.period.field : 'none', group_by: 'none', has_target: f.keyword || f.companies?.length ? 1 : 0, personal: f.personal === 'only' ? 1 : 0 }
}
const [cmd, traceId, ...rest] = process.argv.slice(2)

if (cmd === 'list' || !cmd) {
  const pending = feedback.filter(f => !decided.has(f.traceId))
  for (const f of pending) console.log(`${f.traceId} | ${f.rating}${f.field ? '/' + f.field : ''} | ${f.question} | ${JSON.stringify(f.frame)}${f.comment ? ' | ' + f.comment : ''}`)
  console.log(`대기 ${pending.length}건, 승인 ${[...decided.values()].filter(v => v === 'approved').length}건`)
} else if (cmd === 'approve' || cmd === 'reject') {
  const f = feedback.find(x => x.traceId === traceId)
  if (!f) throw new Error('trace not found')
  if (decided.has(traceId)) throw new Error('already decided')
  if (cmd === 'approve') {
    const fix = Object.fromEntries(rest.filter(a => a.includes('=')).map(a => a.split('=')).map(([k, v]) => [k, /^\d$/u.test(v) ? Number(v) : v]))
    const frame = { status: 'none', overdue: 0, scope: 'none', date_field: 'none', group_by: 'none', dialogue: 'new', has_target: 0, personal: 0, ...f.frame, ...fix }
    for (const [head, def] of Object.entries(labels)) {
      const v = frame[head]
      if (v == null && !(frame.dialogue !== 'new' && ['domain', 'intent'].includes(head))) throw new Error(`missing ${head}`)
      if (v != null && (def.type === 'binary' ? ![0, 1].includes(v) : !def.values.includes(v))) throw new Error(`invalid ${head}=${v}`)
    }
    if (/<person>|<email>|<phone>/u.test(f.question) && frame.has_target) console.warn('마스킹된 질문입니다. span 없이 저장합니다.')
    const row = { id: `fb-${traceId.slice(0, 8)}`, group_id: `fb-${traceId}`, text: f.question, ...Object.fromEntries(Object.keys(labels).map(h => [h, frame[h] ?? null])),
      spans: [], tags: ['feedback'], label_source: 'feedback-approved', split: 'train' }
    // has_target=1인데 span이 없으면 CRF 학습에서 대상이 없는 문장으로 잘못 배울 수 있어 has_target 라벨만 학습한다는 표시를 남긴다.
    if (frame.has_target) row.tags.push('no-span')
    appendFileSync(approvedFile, JSON.stringify(row) + '\n')
    if (rest.includes('--verified')) appendFileSync(verifiedFile, JSON.stringify({ id: `v-fb-${traceId.slice(0, 8)}`, question: f.question, frame, source: 'feedback-approved', approvedBy: 'reviewer', approvedAt: new Date().toISOString().slice(0, 10) }) + '\n')
  }
  appendFileSync(decisionsFile, JSON.stringify({ traceId, decision: cmd === 'approve' ? 'approved' : 'rejected', at: new Date().toISOString() }) + '\n')
  console.log(cmd, traceId)
} else if (cmd === 'candidates') {
  const pending = candidates.filter(c => !decided.has(c.id))
  for (const c of pending) console.log(`${c.id} | ${c.signal} | ${c.question} | 확정: ${c.confirmed.join(',') || '-'} | 추론: ${c.inferred.join(',') || '-'} | ${JSON.stringify(planFrame(c.plan))}`)
  console.log(`확정 후보 대기 ${pending.length}건`)
} else if (cmd === 'approve-candidate' || cmd === 'reject-candidate') {
  const c = candidates.find(x => x.id === traceId)
  if (!c) throw new Error('candidate not found')
  if (decided.has(c.id)) throw new Error('already decided')
  if (cmd === 'approve-candidate') appendFileSync(verifiedFile, JSON.stringify({ id: `v-c-${c.id.slice(0, 8)}`, question: c.question, frame: planFrame(c.plan), confirmed: c.confirmed,
    source: 'user-confirmed', approvedBy: 'reviewer', approvedAt: new Date().toISOString().slice(0, 10) }) + '\n')
  appendFileSync(decisionsFile, JSON.stringify({ traceId: c.id, decision: cmd === 'approve-candidate' ? 'approved' : 'rejected', kind: 'candidate', at: new Date().toISOString() }) + '\n')
  console.log(cmd, c.id, '(검증 저장소는 backend 재시작 후 반영)')
} else if (cmd === 'retrain') {
  console.log(`승인 학습 데이터: ${read(approvedFile).length}건 (${approvedFile})
1) 재학습(일회용 컨테이너, 모델은 nlu/models/next/에 생성):
   docker run --rm --network dev_default -m 2g --cpus 4 -v "D:/dev/backend-next/nlu:/nlu" ttech-nlu-train:1 \\
     python train.py --data /nlu/data --out /nlu/models/next --bge --extra-train /nlu/data/approved.jsonl
2) 평가: NLU_MODEL_DIR=D:/dev/backend-next/nlu/models/next/ node nlu/eval/offline.mjs val  (현재 모델과 비교)
3) 회귀: scripts/assistant-eval/stress 의 run.mjs(110문항)·nlu-verify.mjs 를 교체 전후로 실행
4) 악화가 없을 때만 nlu/models/next/*.json 을 nlu/models/ 로 복사하고 backend를 재시작(이전 파일은 버전 폴더로 보관)`)
} else throw new Error('unknown command')
