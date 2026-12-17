import { query } from '../db/db.mjs'

const pools = new WeakMap()

// 진행 중인 조회만 공유한다. SQL과 모든 바인딩이 같은 경우에만 같은 결과를 받을 수 있다.
export async function queryWorkList(db, statement, bindings) {
  let inFlight = pools.get(db)
  if (!inFlight) {
    inFlight = new Map()
    pools.set(db, inFlight)
  }
  const key = JSON.stringify([statement, bindings])
  const current = inFlight.get(key)
  if (current) return current

  const result = query(db, statement, bindings)
  inFlight.set(key, result)
  try {
    return await result
  } finally {
    inFlight.delete(key)
  }
}

// 저장 전에 시작한 요청이 끝나더라도 저장 이후 요청에 재사용되지 않게 한다.
export function invalidateWorkLists(db) {
  pools.delete(db)
}
