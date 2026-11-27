// NLU 파일 경로. webpack(next dev)이 new URL(..., import.meta.url)을 모듈로 해석하지 않도록 실행 디렉터리 기준으로 찾는다.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
export const nluRoot = () => process.env.NLU_ROOT
  ?? [resolve(process.cwd(), 'nlu'), resolve(process.cwd(), 'backend-next', 'nlu')].find(dir => existsSync(join(dir, 'labels.json')))
  ?? resolve(process.cwd(), 'nlu')
export const nluPath = (...parts) => join(nluRoot(), ...parts)
