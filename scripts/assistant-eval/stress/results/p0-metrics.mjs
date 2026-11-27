import { readFileSync, writeFileSync } from 'node:fs'
const root = new URL('./p0-comparison/', import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'))
const isEntity = item => item.tags.some(tag => /약칭|오타|띄어쓰기|동명이인|존재하지않음/u.test(tag))
const failed = (item, dimension) => item.checks.some(check => check.dimension === dimension && !check.ok)
const summary = {}
for (const stage of ['before', 'after']) {
  const regression = read(stage + '-38.json')
  const { results, summary: run } = read(stage + '-110.json')
  const analyzed = read(stage + '-failures.json')
  const kinds = analyzed.severities
  const entities = results.filter(isEntity)
  const durations = results.map(item => item.response.ms).sort((a,b) => a-b)
  const quantile = (list, q) => list[Math.ceil(list.length * q) - 1]
  const kindsCount = pattern => kinds.filter(item => pattern.test(item.name)).reduce((n, item) => n + item.count, 0)
  summary[stage] = {
    regression: regression.summary,
    regressionP95: quantile(regression.results.map(item => item.ms).sort((a,b) => a-b), 0.95),
    run, p95: quantile(durations, 0.95),
    facts: kindsCount(/^사실/u), wrongZero: kindsCount(/실제 있는 데이터를/u),
    hallucinations: results.filter(item => failed(item, 'hallucination')).length,
    permissions: results.filter(item => failed(item, 'permission')).length,
    unnecessaryClarifications: results.filter(item => item.checks.some(check => !check.ok &&
      check.dimension === 'clarify' && check.detail.startsWith('unnecessary'))).length,
    entityTaggedCount: entities.length, entityTaggedFailures: entities.filter(item => !item.pass).length,
    entityTaggedFailureIds: entities.filter(item => !item.pass).map(item => item.id),
    layers: analyzed.layers.map(({name,count}) => ({name,count})),
    severity: kinds.map(({name,count}) => ({name,count})),
  }
}
const before = read('before-110.json').results
const after = read('after-110.json').results
const reps = list => list.slice(0, 4).map(item => {
  const old = before.find(row => row.id === item.id)
  return { id: item.id, question: item.question, before: old.response.answer?.slice(0,180),
    after: item.response.answer?.slice(0,180),
    failed: item.checks.filter(check => !check.ok).map(check => check.dimension) }
})
summary.improved = reps(after.filter(item => item.pass && !before.find(row => row.id === item.id).pass))
summary.regressed = reps(after.filter(item => !item.pass && before.find(row => row.id === item.id).pass))
writeFileSync(new URL('metrics.json', root), JSON.stringify(summary,null,2))
console.log(JSON.stringify(summary))
