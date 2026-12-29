import { query, transaction } from '../db/db.mjs'
import { ApiError, body, invalid, text, validate } from '../lib/validation.mjs'
import { requireAdmin } from './team-auth.mjs'

// 업체(2026-12-29 사용자 결정): 회사 전체가 함께 쓰는 한 목록. 등록·수정은 모든 직원, 삭제는 관리자만.
// team_work.company에는 지금처럼 이름을 저장한다(AI 비서·검색·집계가 이름으로 읽음). 그래서 이름을 바꾸면 그 업체의 업무 이름도 함께 바꾼다.
// 개인 업무에 적은 업체 이름은 본인만 보므로 이 목록에 자동으로 올리지 않는다.
const fields = ['name', 'phone', 'address', 'notes', 'contacts']
const contactFields = ['name', 'role', 'phone', 'email']
export const MAX_CONTACTS = 20

const compact = value => value.replace(/\s+/gu, '')
const sameName = `REPLACE(name,N' ',N'')=@compact`
const notFound = () => new ApiError(404, 'COMPANY_NOT_FOUND', '업체를 찾을 수 없습니다.')

async function list(db, id) {
  const where = id ? ' WHERE c.id=@id' : ''
  const params = id ? { id } : {}
  const rows = await query(db, `SELECT c.id,c.name,c.phone,c.address,c.notes,c.version,c.updated_at AS updatedAt,u.name AS updatedByName,c.created_at AS createdAt,a.name AS createdByName
    FROM companies c LEFT JOIN team_users u ON u.id=c.updated_by LEFT JOIN team_users a ON a.id=c.created_by${where} ORDER BY c.name`, params)
  const contacts = await query(db, `SELECT c.company_id AS companyId,c.name,c.role,c.phone,c.email
    FROM company_contacts c${id ? ' WHERE c.company_id=@id' : ''} ORDER BY c.company_id,c.sort_order`, params)
  const byCompany = Map.groupBy(contacts, row => row.companyId)
  return rows.map(row => ({ ...row, contacts: (byCompany.get(row.id) ?? []).map(({ name, role, phone, email }) => ({ name, role, phone, email })) }))
}

function valuesOf(input) {
  const contacts = input.contacts ?? []
  if (!Array.isArray(contacts) || contacts.length > MAX_CONTACTS) validate('contacts', `담당자는 ${MAX_CONTACTS}명까지 넣을 수 있습니다.`)
  return {
    company: {
      name: text(input.name, 'name', 160, true),
      phone: text(input.phone, 'phone', 40),
      address: text(input.address, 'address', 300),
      notes: text(input.notes, 'notes', 1000),
    },
    contacts: contacts.map(contact => {
      if (!contact || typeof contact !== 'object' || Object.keys(contact).some(key => !contactFields.includes(key))) invalid()
      const email = text(contact.email, 'email', 254)
      if (email && !/^[^\s@]+@[^\s@]+$/u.test(email)) validate('email', '담당자 이메일을 확인해 주세요.')
      return { name: text(contact.name, 'contactName', 50, true), role: text(contact.role, 'role', 50), phone: text(contact.phone, 'phone', 40), email }
    }),
  }
}

async function assertNameFree(tx, name, id = 0) {
  const [same] = await query(tx, `SELECT TOP 1 name FROM companies WITH (UPDLOCK,HOLDLOCK) WHERE ${sameName} AND id<>@id`, { compact: compact(name), id })
  if (same) throw new ApiError(409, 'COMPANY_EXISTS', `이미 등록된 업체입니다: ${same.name}`)
}

async function saveContacts(tx, id, contacts) {
  await query(tx, 'DELETE FROM company_contacts WHERE company_id=@id', { id })
  if (contacts.length) {
    await query(tx, `INSERT INTO company_contacts(company_id,sort_order,name,role,phone,email)
      SELECT @id,CAST(j.[key] AS int),v.name,v.role,v.phone,v.email FROM OPENJSON(@contacts) j
      CROSS APPLY OPENJSON(j.value) WITH (name nvarchar(50),role nvarchar(50),phone nvarchar(40),email nvarchar(254)) v`, { id, contacts: JSON.stringify(contacts) })
  }
}

// 팀·전체 공개 업무를 저장할 때 부른다. 처음 쓰는 업체면 등록하고, 띄어쓰기만 다르면 등록된 이름을 돌려준다.
export async function registerCompany(tx, name, userId) {
  if (!name) return name
  const params = { name, compact: compact(name) }
  const find = async lock => (await query(tx, `SELECT TOP 1 name FROM companies${lock} WHERE ${sameName} ORDER BY CASE WHEN name=@name THEN 0 ELSE 1 END,id`, params))[0]
  const known = await find('') ?? await find(' WITH (UPDLOCK,HOLDLOCK)')
  if (known) return known.name
  await query(tx, 'INSERT INTO companies(name,created_by,updated_by) VALUES (@name,@userId,@userId)', { name, userId })
  return name
}

export async function companies(db, request, path, user) {
  if (!path.length && request.method === 'GET') return Response.json(await list(db))
  if (!path.length && request.method === 'POST') {
    const { company, contacts } = valuesOf(await body(request, fields))
    return transaction(db, async tx => {
      await assertNameFree(tx, company.name)
      const [{ id }] = await query(tx, `INSERT INTO companies(name,phone,address,notes,created_by,updated_by)
        OUTPUT inserted.id VALUES (@name,@phone,@address,@notes,@userId,@userId)`, { ...company, userId: user.id })
      await saveContacts(tx, id, contacts)
      return Response.json((await list(tx, id))[0], { status: 201 })
    })
  }
  if (path.length !== 1 || !/^[1-9]\d{0,8}$/u.test(path[0]) || !['PUT', 'DELETE'].includes(request.method)) return
  const id = Number(path[0])
  if (request.method === 'DELETE') {
    requireAdmin(user)
    return transaction(db, async tx => {
      const [current] = await query(tx, 'SELECT name FROM companies WITH (XLOCK,HOLDLOCK) WHERE id=@id', { id })
      if (!current) throw notFound()
      const [{ count }] = await query(tx, 'SELECT COUNT(*) AS count FROM team_work WHERE company=@name AND personal_owner_id IS NULL AND deleted_at IS NULL', current)
      if (count) throw new ApiError(409, 'COMPANY_IN_USE', `업무 ${count}건이 있는 업체라 삭제할 수 없습니다.`)
      await query(tx, 'DELETE FROM companies WHERE id=@id', { id })
      return new Response(null, { status: 204 })
    })
  }
  const input = await body(request, [...fields, 'version'])
  const { company, contacts } = valuesOf(input)
  if (!Number.isInteger(input.version)) invalid()
  return transaction(db, async tx => {
    const [current] = await query(tx, 'SELECT name,version FROM companies WITH (UPDLOCK,HOLDLOCK) WHERE id=@id', { id })
    if (!current) throw notFound()
    if (current.version !== input.version) throw new ApiError(409, 'EDIT_CONFLICT', '다른 사람이 먼저 고쳤습니다. 창을 닫고 최신 내용을 확인해 주세요.')
    if (current.name !== company.name) await assertNameFree(tx, company.name, id)
    await query(tx, `UPDATE companies SET name=@name,phone=@phone,address=@address,notes=@notes,updated_by=@userId,updated_at=SYSUTCDATETIME(),version=version+1 WHERE id=@id`,
      { ...company, id, userId: user.id })
    // 열어 둔 업무 창이 옛 이름으로 저장하지 않게 업무 버전도 바꾼다.
    if (current.name !== company.name) await query(tx, 'UPDATE team_work SET company=@name,edit_version=NEWID() WHERE company=@before', { name: company.name, before: current.name })
    await saveContacts(tx, id, contacts)
    return Response.json((await list(tx, id))[0])
  })
}
