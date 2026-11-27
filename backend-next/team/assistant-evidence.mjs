const evidenceLines = excerpt => excerpt.split('\n').map(line => line.trim()).filter(Boolean)

export function verifiedCitations(output, supplied, current = supplied) {
  if (typeof output !== 'string' || output.length > 8000) return null
  let parsed
  try { parsed = JSON.parse(output) } catch { return null }
  const citations = parsed?.citations
  if (!Array.isArray(citations) || !citations.length || citations.length > 3 || Object.keys(parsed).length !== 1) return null
  const contains = (list, route, quote) => list.some(source => source.route === route && evidenceLines(source.excerpt).includes(quote))
  const routes = new Set()
  for (const item of citations) {
    if (!item || Object.keys(item).length !== 2 || typeof item.route !== 'string'
      || typeof item.quote !== 'string' || item.quote.length > 600 || routes.has(item.route)
      || !contains(supplied, item.route, item.quote) || !contains(current, item.route, item.quote)) return null
    routes.add(item.route)
  }
  return citations
}

export function conflictingDecisions(sources) {
  const decisions = sources.map(source => evidenceLines(source.excerpt ?? '')
    .filter(line => line.startsWith('결정:')).join('\n')).filter(Boolean)
  return new Set(decisions).size > 1
}

export const validCount = value => Number.isSafeInteger(value) && value >= 0

export function validEvidenceRow(row) {
  return typeof row?.route === 'string' && typeof row.title === 'string' && typeof row.context === 'string'
    && typeof row.excerpt === 'string' && typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(row.date)
    && Number.isFinite(Date.parse(row.date)) && new Date(row.date).toISOString().slice(0, 10) === row.date
}
