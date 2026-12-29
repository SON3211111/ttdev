import assert from 'node:assert/strict'
import test from 'node:test'
import { companies, registerCompany } from './companies.mjs'

const call = (method, value) => new Request('http://localhost/api/team/companies', { method, body: value && JSON.stringify(value) })
const staff = { id: 3 }, admin = { id: 1, isAdmin: true }

function fake(answer) {
  const statements = []
  const request = () => {
    const bindings = {}
    return { input(name, ...rest) { bindings[name] = rest.at(-1) }, query: async sql => { statements.push({ sql, bindings }); return { recordset: answer(sql) ?? [] } } }
  }
  const tx = { request, begin: async () => {}, commit: async () => {}, rollback: async () => {} }
  return { db: { request, transaction: () => tx }, statements }
}
const saved = sql => sql.startsWith('SELECT c.id') ? [{ id: 7, name: '한빛', version: 1 }] : sql.startsWith('SELECT c.company_id') ? [{ companyId: 7, name: '김', role: null, phone: '010', email: null }] : undefined

test('any employee registers a company with several contacts', async () => {
  const { db, statements } = fake(sql => saved(sql) ?? (sql.startsWith('INSERT INTO companies') ? [{ id: 7 }] : []))
  const result = await companies(db, call('POST', { name: ' 한빛 ', contacts: [{ name: '김', phone: '010' }, { name: '이' }] }), [], staff)
  assert.equal(result.status, 201)
  assert.deepEqual((await result.json()).contacts, [{ name: '김', role: null, phone: '010', email: null }])
  assert.equal(statements.find(({ sql }) => sql.startsWith('INSERT INTO companies')).bindings.name, '한빛')
  assert.equal(JSON.parse(statements.find(({ sql }) => sql.startsWith('INSERT INTO company_contacts')).bindings.contacts).length, 2)
})

test('names that differ only in spacing are the same company; bad input is refused', async () => {
  const { db } = fake(sql => sql.startsWith('SELECT TOP 1 name') ? [{ name: '삼성전자' }] : [])
  await assert.rejects(companies(db, call('POST', { name: '삼성 전자' }), [], staff), { status: 409, code: 'COMPANY_EXISTS' })
  for (const bad of [{}, { name: 'A', contacts: [{ phone: '1' }] }, { name: 'A', contacts: [{ name: '김', email: 'x' }] }, { name: 'A', extra: 1 }]) await assert.rejects(companies(db, call('POST', bad), [], staff), { status: 400 })
})

test('renaming moves the work along and a stale edit is refused', async () => {
  const run = async (name, version) => {
    const { db, statements } = fake(sql => saved(sql) ?? (sql.startsWith('SELECT name,version') ? [{ name: '한빛', version: 2 }] : []))
    const result = await companies(db, call('PUT', { name, version, contacts: [] }), ['7'], staff).catch(error => error)
    return [result.code ?? result.status, statements.some(({ sql }) => sql.startsWith('UPDATE team_work'))]
  }
  assert.deepEqual(await run('한빛상사', 2), [200, true])
  assert.deepEqual(await run('한빛', 2), [200, false])
  assert.deepEqual(await run('한빛상사', 1), ['EDIT_CONFLICT', false])
})

test('only the administrator deletes, and only a company without work', async () => {
  await assert.rejects(companies({}, call('DELETE'), ['7'], staff), { status: 403 })
  const run = async count => {
    const { db } = fake(sql => sql.includes('XLOCK') ? [{ name: '한빛' }] : sql.includes('COUNT(*)') ? [{ count }] : [])
    const result = await companies(db, call('DELETE'), ['7'], admin).catch(error => error)
    return result.code ?? result.status
  }
  assert.equal(await run(2), 'COMPANY_IN_USE')
  assert.equal(await run(0), 204)
})

test('saving work registers a new company and reuses the registered spelling', async () => {
  const known = fake(sql => sql.startsWith('SELECT TOP 1') ? [{ name: '삼성전자' }] : [])
  assert.equal(await registerCompany(known.db, '삼성 전자', 3), '삼성전자')
  assert.ok(!known.statements.some(({ sql }) => sql.startsWith('INSERT')))
  const fresh = fake(() => [])
  assert.equal(await registerCompany(fresh.db, '새업체', 3), '새업체')
  assert.ok(fresh.statements.some(({ sql }) => sql.startsWith('INSERT INTO companies')))
  assert.equal(await registerCompany(null, null, 3), null)
})
