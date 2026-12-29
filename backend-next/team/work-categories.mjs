import { query, transaction } from '../db/db.mjs'
import { ApiError, body, text, validate } from '../lib/validation.mjs'
import { requireWorkManager } from './team-auth.mjs'

// 업무구분(2026-12-29): 목록·이름·색을 코드가 아니라 work_categories 표에서 관리한다.
// 프로그램이 뜻을 알고 쓰는 구분(견적→납품 잇기, 업체 미팅일, 회의 후속 업무)은 is_system=1이라 이름·색만 바꾸고 삭제는 못 한다.
const columns = `c.code,c.name,c.color,c.group_name AS groupName,c.sort_order AS sortOrder,c.default_kinds AS defaultKinds,c.is_system AS isSystem`
// team_work.categories(varchar(200))에 전부 골라도 들어가는 개수.
export const MAX_CATEGORIES = 30
const codePattern = /^[A-Z][A-Z0-9_]{0,11}$/

// 휴지통에 있는 업무도 복원할 수 있으므로 사용 중으로 센다.
const usage = `(SELECT COUNT(*) FROM team_work w WHERE CHARINDEX(','+c.code+',',','+COALESCE(w.categories,w.category)+',')>0)`

const toRow = ({ defaultKinds, ...row }) => ({ ...row, isSystem: !!row.isSystem, defaultKinds: defaultKinds ? defaultKinds.split(',') : [] })

async function list(db, withUsage = false) {
  const rows = await query(db, `SELECT ${columns}${withUsage ? `,${usage} AS usageCount` : ''} FROM work_categories c ORDER BY c.sort_order,c.code`)
  return rows.map(toRow)
}

// 업무 저장 때 고른 코드가 모두 있는지. 공유 잠금을 트랜잭션 끝까지 잡아, 저장하는 사이 그 구분이 삭제되지 않게 한다.
export async function assertCategories(tx, codes) {
  if (codes.some(code => typeof code !== 'string' || !codePattern.test(code))) return false
  const rows = await query(tx, `SELECT code FROM work_categories WITH (HOLDLOCK) WHERE code IN (SELECT value FROM OPENJSON(@categoryCodes) WITH (value varchar(12) '$'))`,
    { categoryCodes: JSON.stringify(codes) })
  return codes.every(code => rows.some(row => row.code === code))
}

function categoryInput(input) {
  const color = text(input.color, 'color', 7, true)
  if (!/^#[\da-f]{6}$/iu.test(color)) validate('color', '색을 확인해 주세요.')
  return { name: text(input.name, 'name', 20, true), groupName: text(input.groupName, 'groupName', 20, true), color: color.toLowerCase() }
}

async function assertNameFree(tx, name, code = '') {
  const [same] = await query(tx, 'SELECT code FROM work_categories WITH (UPDLOCK,HOLDLOCK) WHERE name=@name AND code<>@code', { name, code })
  if (same) validate('name', '같은 이름의 업무구분이 있습니다.')
}

const notFound = () => new ApiError(404, 'CATEGORY_NOT_FOUND', '업무구분을 찾을 수 없습니다.')

// 목록은 로그인한 모두가 읽고, 사용 건수·추가·수정·삭제는 업무구분 관리 권한이 있어야 한다.
export async function workCategories(db, request, path, user) {
  if (!path.length && request.method === 'GET') return Response.json(await list(db))
  requireWorkManager(user)
  if (path.length === 1 && path[0] === 'manage' && request.method === 'GET') return Response.json(await list(db, true))
  if (!path.length && request.method === 'POST') {
    const value = categoryInput(await body(request, ['name', 'groupName', 'color']))
    return transaction(db, async tx => {
      const [{ total, sortOrder }] = await query(tx, 'SELECT COUNT(*) AS total,COALESCE(MAX(sort_order),0)+10 AS sortOrder FROM work_categories WITH (UPDLOCK,HOLDLOCK)')
      if (total >= MAX_CATEGORIES) throw new ApiError(409, 'CATEGORY_LIMIT', `업무구분은 ${MAX_CATEGORIES}개까지 만들 수 있습니다.`)
      await assertNameFree(tx, value.name)
      // 코드는 사람이 정하지 않는다. 한 번 쓴 번호는 구분을 지워도 다시 쓰지 않는다(시퀀스).
      const [created] = await query(tx, `INSERT INTO work_categories(code,name,color,group_name,sort_order)
        OUTPUT inserted.code VALUES ('C'+CAST(NEXT VALUE FOR work_category_code AS varchar(10)),@name,@color,@groupName,@sortOrder)`, { ...value, sortOrder })
      return Response.json((await list(tx, true)).find(row => row.code === created.code), { status: 201 })
    })
  }
  if (path.length !== 1 || !['PUT', 'DELETE'].includes(request.method)) return
  const code = path[0]
  if (!codePattern.test(code)) throw notFound()
  if (request.method === 'PUT') {
    const value = categoryInput(await body(request, ['name', 'groupName', 'color']))
    return transaction(db, async tx => {
      await assertNameFree(tx, value.name, code)
      const [updated] = await query(tx, 'UPDATE work_categories SET name=@name,color=@color,group_name=@groupName OUTPUT inserted.code WHERE code=@code', { ...value, code })
      if (!updated) throw notFound()
      return Response.json((await list(tx, true)).find(row => row.code === code))
    })
  }
  return transaction(db, async tx => {
    // 이 구분으로 저장 중인 업무(assertCategories의 공유 잠금)가 끝날 때까지 기다린 뒤 사용 건수를 센다.
    const [current] = await query(tx, 'SELECT is_system AS isSystem FROM work_categories WITH (XLOCK,HOLDLOCK) WHERE code=@code', { code })
    if (!current) throw notFound()
    if (current.isSystem) throw new ApiError(409, 'CATEGORY_PROTECTED', '프로그램 기능에 쓰는 기본 구분이라 삭제할 수 없습니다. 이름과 색은 바꿀 수 있습니다.')
    const [{ count }] = await query(tx, `SELECT ${usage} AS count FROM work_categories c WHERE c.code=@code`, { code })
    if (count) throw new ApiError(409, 'CATEGORY_IN_USE', `업무 ${count}건(휴지통 포함)에서 쓰고 있어 삭제할 수 없습니다.`)
    await query(tx, 'DELETE FROM work_categories WHERE code=@code', { code })
    return new Response(null, { status: 204 })
  })
}
