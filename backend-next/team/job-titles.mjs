import { query, transaction } from '../db/db.mjs'
import { ApiError, body, text, validate } from '../lib/validation.mjs'
import { requireOrgManager } from './team-auth.mjs'

// 직급(2026-12-29): 목록·이름을 코드가 아니라 job_titles 표에서 관리한다. team_users.title에는 바뀌지 않는 code를 저장한다.
// 대표·본부장(회사에 1명), 팀장(팀에 1명·팀을 맡음), 프로(기본 직급)는 규칙에 쓰여 is_system=1이고 이름만 바꾼다. code는 처음 이름 그대로다.
export const MAX_TITLES = 30
const NAME_MAX = 10

// u가 team_users일 때 화면에 보일 직급 이름.
export const titleNameSql = `COALESCE((SELECT j.name FROM job_titles j WHERE j.code=u.title),u.title)`

const list = async db => (await query(db, `SELECT j.code,j.name,j.is_system AS isSystem,
  (SELECT COUNT(*) FROM team_users u WHERE u.title=j.code AND u.is_active=1) AS usageCount FROM job_titles j ORDER BY j.sort_order,j.code`))
  .map(row => ({ ...row, isSystem: !!row.isSystem }))

// 계정을 저장하는 동안 그 직급이 삭제되지 않게 공유 잠금을 트랜잭션 끝까지 잡는다.
export async function assertTitleExists(tx, code) {
  const [row] = await query(tx, 'SELECT code FROM job_titles WITH (HOLDLOCK) WHERE code=@titleCode', { titleCode: code })
  if (!row) validate('title', '직급을 선택해 주세요.')
}

async function assertNameFree(tx, name, code = '') {
  const [same] = await query(tx, 'SELECT code FROM job_titles WITH (UPDLOCK,HOLDLOCK) WHERE name=@name AND code<>@code', { name, code })
  if (same) validate('name', '같은 이름의 직급이 있습니다.')
}

const notFound = () => new ApiError(404, 'TITLE_NOT_FOUND', '직급을 찾을 수 없습니다.')
const nameOf = async request => text((await body(request, ['name'])).name, 'name', NAME_MAX, true)

export async function jobTitles(db, request, path, user) {
  requireOrgManager(user)
  if (!path.length && request.method === 'GET') return Response.json(await list(db))
  if (!path.length && request.method === 'POST') {
    const name = await nameOf(request)
    return transaction(db, async tx => {
      const [{ total, sortOrder }] = await query(tx, 'SELECT COUNT(*) AS total,COALESCE(MAX(sort_order),0)+10 AS sortOrder FROM job_titles WITH (UPDLOCK,HOLDLOCK)')
      if (total >= MAX_TITLES) throw new ApiError(409, 'TITLE_LIMIT', `직급은 ${MAX_TITLES}개까지 만들 수 있습니다.`)
      await assertNameFree(tx, name)
      const [created] = await query(tx, `INSERT INTO job_titles(code,name,sort_order)
        OUTPUT inserted.code VALUES (N'T'+CAST(NEXT VALUE FOR job_title_code AS nvarchar(9)),@name,@sortOrder)`, { name, sortOrder })
      return Response.json((await list(tx)).find(row => row.code === created.code), { status: 201 })
    })
  }
  if (path.length !== 1 || !['PUT', 'DELETE'].includes(request.method)) return
  let code
  try {
    code = decodeURIComponent(path[0])
  } catch {
    throw notFound()
  }
  if (request.method === 'PUT') {
    const name = await nameOf(request)
    return transaction(db, async tx => {
      await assertNameFree(tx, name, code)
      const [updated] = await query(tx, 'UPDATE job_titles SET name=@name OUTPUT inserted.code WHERE code=@code', { name, code })
      if (!updated) throw notFound()
      return Response.json((await list(tx)).find(row => row.code === code))
    })
  }
  return transaction(db, async tx => {
    const [current] = await query(tx, 'SELECT is_system AS isSystem FROM job_titles WITH (XLOCK,HOLDLOCK) WHERE code=@code', { code })
    if (!current) throw notFound()
    if (current.isSystem) throw new ApiError(409, 'TITLE_PROTECTED', '프로그램 규칙에 쓰는 기본 직급이라 삭제할 수 없습니다. 이름은 바꿀 수 있습니다.')
    const [{ count }] = await query(tx, 'SELECT COUNT(*) AS count FROM team_users WHERE title=@code', { code })
    if (count) throw new ApiError(409, 'TITLE_IN_USE', `직원 ${count}명이 쓰고 있어 삭제할 수 없습니다. 먼저 다른 직급으로 바꿔 주세요.`)
    await query(tx, 'DELETE FROM job_titles WHERE code=@code', { code })
    return new Response(null, { status: 204 })
  })
}
