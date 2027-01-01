// @ts-check
// The words a record is found by (NX-04): every typed word must start one of them. Stored on the record, derived from its
// name (a deal's title) and email, so a search is an anchored prefix scan of the { orgId, searchTerms } index.

// Bounds, the same on both sides, so a huge name or query costs no more than these.
const MAX_WORDS = 50
const MAX_QUERY_WORDS = 10
const MAX_WORD = 64
const MAX_EMAIL = 254

/**
 * Lower case, without Latin accents ("Jose" finds "José"). Other scripts' vowel marks are part of the word.
 * @param {string} text
 * @returns {string}
 */
const fold = (text) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()

/**
 * @param {unknown} text
 * @returns {string[]} The folded words: runs of letters, marks and digits.
 */
export function words(text) {
  if (typeof text !== 'string') return []
  return (
    fold(text)
      .match(/[\p{L}\p{M}\p{N}]+/gu)
      ?.slice(0, MAX_WORDS)
      .map((word) => word.slice(0, MAX_WORD)) ?? []
  )
}

/**
 * The derived fields of a record.
 * @param {{ name?: unknown, title?: unknown, email?: unknown }} record `title` is used when there is no `name`: a deal's.
 * @returns {{ searchName: string, searchTerms: string[] }} `searchName` is the whole name, for "exact names first".
 */
export function searchFields({ name, title, email }) {
  const nameWords = words(name ?? title)
  const address = typeof email === 'string' && email ? [fold(email).slice(0, MAX_EMAIL)] : []
  return {
    searchName: nameWords.join(' '),
    searchTerms: [...new Set([...nameWords, ...words(email), ...address])],
  }
}

const escapeRegex = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The filter a typed query means: every word starts one of the record's words. A token with an "@" is the start of an
 * address and is matched whole. The longest word comes first: it narrows the index scan the most.
 * @param {string} q
 * @returns {{ name: string, filter: Record<string, unknown> } | null} null when nothing searchable was typed.
 */
export function searchQuery(q) {
  const typed = q
    .split(/\s+/)
    .flatMap((token) => (token.includes('@') ? [fold(token).slice(0, MAX_EMAIL)] : words(token)))
  const unique = [...new Set(typed)].slice(0, MAX_QUERY_WORDS).sort((a, b) => b.length - a.length)
  if (!unique.length) return null
  // $regex strings, not RegExp objects: a RegExp's source writes U+2028/2029 in a form MongoDB's PCRE refuses.
  const clauses = unique.map((word) => ({ searchTerms: { $regex: `^${escapeRegex(word)}` } }))
  return { name: words(q).join(' '), filter: { $and: clauses } }
}
