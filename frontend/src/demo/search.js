// The demo's search, as the real API's (backend/src/utils/searchTerms.js): every typed word starts a word of the name (a
// deal's title) or email, and up to five exact names come first when the caller chose no sort.
const MAX_PINNED = 5

const fold = (text) =>
  String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()

const words = (text) => fold(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

export function matching(rows, q) {
  const typed = q.split(/\s+/).flatMap((token) => (token.includes('@') ? [fold(token)] : words(token)))
  if (!typed.length) return []
  return rows.filter((record) => {
    const have = [...words(record.name ?? record.title), ...words(record.email), fold(record.email)]
    return typed.every((word) => have.some((term) => term.startsWith(word)))
  })
}

/** Splits sorted `rows` into the exact-name matches that lead the first page (newest first) and the others. */
export function pinExact(rows, q, limit) {
  const name = words(q).join(' ')
  const pinned = rows
    .filter((r) => words(r.name ?? r.title).join(' ') === name)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, Math.max(0, Math.min(MAX_PINNED, limit - 1)))
  const taken = new Set(pinned)
  return { pinned, rest: rows.filter((r) => !taken.has(r)) }
}
