import assert from 'node:assert/strict'
import test from 'node:test'
import { teamWork } from './team-work.mjs'

test('shared department calendars query only public work from the requested department', async () => {
  const bindings = {}
  let statement
  const db = { request: () => ({
    input: (name, _type, value) => { bindings[name] = value },
    query: async sql => { statement = sql; return { recordset: [] } },
  }) }
  const response = await teamWork(db, new Request('http://localhost/work'), [],
    new URLSearchParams('scope=summary'), { id: 1 }, { company: true, companyTeam: 7 })
  assert.equal(response.status, 200)
  assert.match(statement, /w\.company_visible=1 AND w\.company_team_id=@companyTeam/)
  assert.equal(bindings.companyTeam, 7)
})
