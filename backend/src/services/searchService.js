// @ts-check
// Search by word beginnings with exact names first (NX-04), for the lists' `?q=` and the palette. An organisation whose
// records are not all searchable yet (scripts/backfill-search-terms.js) keeps the old whole-word match until they are.
import Organization from '../models/Organization.js'
import { cursorPaginate, paginate, totalOrder } from '../utils/queryBuilder.js'
import { searchQuery } from '../utils/searchTerms.js'

/** @typedef {import('../utils/queryBuilder.js').ListPlan} ListPlan */
/** @typedef {import('../types/index.js').PageMeta} PageMeta */
/** @typedef {import('../types/index.js').CursorMeta} CursorMeta */

/** Exact names shown ahead of everything else; one less than a small page, so a page always moves on. */
const MAX_PINNED = 5

/**
 * @param {unknown} orgId
 * @returns {Promise<boolean>}
 */
export async function isSearchReady(orgId) {
  const org = await Organization.findById(String(orgId)).select('+searchReady').lean()
  return Boolean(org?.searchReady)
}

/**
 * One page of a searched list. The plan's `$text` is replaced by the prefix match; with `ranked` the exact names lead
 * the first page and are left out of the order that follows, so no record appears twice or not at all.
 * @template T
 * @param {import('mongoose').Model<T>} model
 * @param {ListPlan} plan
 * @param {{ q: string, ranked: boolean, cursor?: { resource: string, query: Record<string, unknown> & { cursor?: string } },
 *   populate?: import('mongoose').PopulateOptions | import('mongoose').PopulateOptions[] }} options `cursor` for cursor
 *   lists, omitted for page-numbered ones.
 * @returns {Promise<{ items: import('../utils/queryBuilder.js').LeanRows<T>, meta: PageMeta | CursorMeta }>}
 */
async function searchPage(model, plan, { q, ranked, cursor, populate }) {
  const search = searchQuery(q)
  const { $text, ...rest } = plan.filter
  void $text
  const base = { ...rest, ...(search?.filter ?? { _id: { $in: [] } }) }
  /**
   * @param {import('mongoose').Query<unknown, unknown>} query
   * @returns {Promise<import('../utils/queryBuilder.js').LeanRows<T>>}
   */
  const read = async (query) =>
    /** @type {import('../utils/queryBuilder.js').LeanRows<T>} */ (await (populate ? query.populate(populate) : query))
  const room = Math.min(MAX_PINNED, plan.limit - 1)
  const pinned =
    search && ranked && room > 0
      ? await read(
          model
            .find({ ...base, searchName: search.name })
            .sort({ createdAt: -1, _id: -1 })
            .limit(room)
            .lean(),
        )
      : []
  const others = pinned.length ? { ...base, _id: { $nin: pinned.map((row) => row._id) } } : base

  if (cursor) {
    const lead = cursor.query.cursor ? [] : pinned
    const page = await cursorPaginate(
      model,
      { ...plan, filter: others, limit: plan.limit - lead.length },
      cursor,
      populate,
    )
    return { items: [...lead, ...page.items], meta: { ...page.meta, limit: plan.limit } }
  }

  const head = pinned.slice(plan.skip, plan.skip + plan.limit)
  const wanted = plan.limit - head.length // never passed as 0: MongoDB reads a limit of 0 as no limit
  const [tail, total] = await Promise.all([
    wanted
      ? read(
          model
            .find(others)
            .sort(totalOrder(plan.sortSpec))
            .skip(Math.max(0, plan.skip - pinned.length))
            .limit(wanted)
            .lean(),
        )
      : [],
    model.countDocuments(base),
  ])
  const items = [...head, ...tail]
  return { items, meta: { page: plan.page, limit: plan.limit, total, hasMore: plan.skip + items.length < total } }
}

/**
 * The palette's matches of one type: exact names first, then any record every typed word starts a word of.
 * @template T
 * @param {import('mongoose').Model<T>} model
 * @param {string} orgId
 * @param {string} q
 * @param {{ select: string, limit: number }} options
 * @returns {Promise<{ _id: unknown }[]>}
 */
export async function findByWords(model, orgId, q, { select, limit }) {
  const search = searchQuery(q)
  if (!search) return []
  const base = { orgId, ...search.filter }
  const exact = /** @type {{ _id: unknown }[]} */ (
    await model
      .find({ ...base, searchName: search.name })
      .select(select)
      .limit(limit)
      .lean()
  )
  if (exact.length >= limit) return exact
  const others = /** @type {{ _id: unknown }[]} */ (
    await model
      .find({ ...base, _id: { $nin: exact.map((row) => row._id) } })
      .select(select)
      .limit(limit - exact.length)
      .lean()
  )
  return [...exact, ...others]
}

/**
 * One page of a resource's list: searched by word beginnings when it has a `?q=` and the organisation is ready, else by
 * cursor or page number as the resource's spec says.
 * @template T
 * @param {import('mongoose').Model<T>} model
 * @param {ListPlan} plan
 * @param {{ orgId: string | import('mongoose').Types.ObjectId, resource: string,
 *   query: Record<string, unknown> & { q?: string, sort?: string, cursor?: string }, cursor?: boolean,
 *   populate?: import('mongoose').PopulateOptions | import('mongoose').PopulateOptions[] }} options
 * @returns {Promise<{ items: import('../utils/queryBuilder.js').LeanRows<T>, meta: PageMeta | CursorMeta }>}
 */
export async function listPage(model, plan, { orgId, resource, query, cursor, populate }) {
  const context = cursor ? { resource, query } : undefined
  // Exact names lead only an order the caller did not choose.
  if (plan.filter.$text && (await isSearchReady(orgId)))
    return searchPage(model, plan, { q: String(query.q), ranked: !query.sort, cursor: context, populate })
  return context ? cursorPaginate(model, plan, context, populate) : paginate(model, plan, populate)
}
