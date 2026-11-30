// node --test 사전 로드. 실행 모드를 명시하고 진단 로그를 시험 폴더로 격리한다.
// NLU_TEST_EMBED=fixture: 기록해 둔 실제 BGE-M3 벡터로 학습 모델 D 경로를 결정적으로 실행한다.
// NLU_TEST_EMBED=off: 임베딩을 받을 수 없는 상태(텍스트 대체 모델 C 경로).
// NLU_TEST_EMBED=record: 고정 벡터가 없는 질문 문장을 NLU_TEST_EMBED_RECORD 파일에 모은다.
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pinEmbeddings } from '../nlu/runtime/embed.mjs'

process.env.NLU_ENGINE ??= 'legacy'
process.env.NLU_LOG_DIR = mkdtempSync(join(tmpdir(), 'ttech-nlu-test-')) + '/'
const mode = process.env.NLU_TEST_EMBED ?? 'off'
if (mode === 'off') process.env.OLLAMA_URL = 'http://127.0.0.1:9'
if (mode === 'fixture' || mode === 'record') {
  const file = new URL('./fixtures/nlu-embeddings.json', import.meta.url)
  const stored = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const decode = b64 => { const buf = Buffer.from(b64, 'base64'); return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4) }
  const record = process.env.NLU_TEST_EMBED_RECORD
  pinEmbeddings(Object.entries(stored.vectors ?? {}).map(([text, b64]) => [text, decode(b64)]), {
    miss: mode === 'record' && record ? text => appendFileSync(record, JSON.stringify(text) + '\n') : null,
  })
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'
}
