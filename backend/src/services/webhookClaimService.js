// @ts-check
// How the relay takes the next delivery: atomically, oldest first, never a later version of a record while an earlier one is
// unfinished for the same endpoint, and without a pile of held deliveries ahead of a ready one hiding it (split from the relay for size).
import { env } from '../config/index.js'
import WebhookDelivery from '../models/WebhookDelivery.js'

/** @typedef {import('../models/WebhookDelivery.js').WebhookDeliveryRecord} WebhookDeliveryRecord */
/** @typedef {import('mongoose').HydratedDocument<WebhookDeliveryRecord>} DeliveryDoc */
/** @typedef {{ _id: import('mongoose').Types.ObjectId, endpointId: import('mongoose').Types.ObjectId, aggregateId: import('mongoose').Types.ObjectId, version: number }} Due */

/** How many due deliveries one page of the claim's walk looks at. */
const CLAIM_PAGE = 200
/** Pages looked at before the one-pass search for the oldest claimable record takes over. */
const SCAN_PAGES = 3
/** What the claim needs of a due delivery. */
const DUE_FIELDS = 'endpointId aggregateId version nextAttemptAt'

/**
 * @param {{ endpointId: unknown, aggregateId: unknown }} d
 * @returns {string}
 */
const recordKey = (d) => `${d.endpointId}/${d.aggregateId}`

/**
 * The lowest version still queued or running, for each (endpoint, record) of these deliveries, in one query. The match is
 * on the two sets of ids (a covered scan of the ordering index); a row of another pair in the cross product is ignored.
 * @param {Due[]} deliveries
 * @returns {Promise<Map<string, number>>}
 */
async function lowestUnfinished(deliveries) {
  if (!deliveries.length) return new Map()
  const rows = await WebhookDelivery.find(
    {
      endpointId: { $in: deliveries.map((d) => d.endpointId) },
      aggregateId: { $in: deliveries.map((d) => d.aggregateId) },
      state: { $in: ['queued', 'running'] },
    },
    { _id: 0, endpointId: 1, aggregateId: 1, version: 1 },
  ).lean()
  /** @type {Map<string, number>} */
  const lowest = new Map()
  for (const r of rows) {
    const key = recordKey(r)
    lowest.set(key, Math.min(lowest.get(key) ?? Infinity, r.version))
  }
  return lowest
}

/**
 * The due deliveries a page at a time: first the ones whose worker's lease ran out, then the queued ones oldest first by
 * walking the (state, nextAttemptAt) index, so a page costs a page and not a sort of everything due.
 * @param {Date} now
 * @param {object} skip A filter that leaves out the organisations with no room.
 * @returns {AsyncGenerator<Due[]>}
 */
async function* duePages(now, skip) {
  const expired = await WebhookDelivery.find({ state: 'running', lockedUntil: { $lt: now }, ...skip })
    .sort({ lockedUntil: 1 })
    .select(DUE_FIELDS)
    .limit(CLAIM_PAGE)
    .lean()
  if (expired.length) yield expired
  /** @type {Date | null} */
  let from = null
  /** @type {import('mongoose').Types.ObjectId[]} */
  let seenAtFrom = []
  for (;;) {
    const page = await WebhookDelivery.find({
      ...skip,
      state: 'queued',
      nextAttemptAt: from ? { $gte: from, $lte: now } : { $lte: now },
      ...(seenAtFrom.length ? { _id: { $nin: seenAtFrom } } : {}),
    })
      .sort({ nextAttemptAt: 1 })
      .select(DUE_FIELDS)
      .limit(CLAIM_PAGE)
      .lean()
    if (!page.length) return
    yield page
    if (page.length < CLAIM_PAGE) return
    const last = /** @type {Date} */ (page[page.length - 1]?.nextAttemptAt)
    // Deliveries with the last time were maybe cut off by the page: the next page starts at that time and skips the ones seen.
    seenAtFrom = [
      ...(from && last.getTime() === from.getTime() ? seenAtFrom : []),
      ...page.filter((d) => d.nextAttemptAt.getTime() === last.getTime()).map((d) => d._id),
    ]
    from = last
  }
}

/**
 * The oldest due delivery of every (endpoint, record) that is the lowest unfinished version of its record, in one pass over
 * the unfinished deliveries in index order: what a page-by-page walk would find after looking at every held one.
 * @param {Date} now
 * @param {object} skip
 * @returns {Promise<import('mongoose').Types.ObjectId[]>}
 */
async function claimableHeads(now, skip) {
  const rows = await WebhookDelivery.aggregate([
    { $match: { state: { $in: ['queued', 'running'] } } },
    { $sort: { endpointId: 1, aggregateId: 1, version: 1 } },
    {
      $group: {
        _id: { e: '$endpointId', a: '$aggregateId' },
        id: { $first: '$_id' },
        orgId: { $first: '$orgId' },
        state: { $first: '$state' },
        at: { $first: '$nextAttemptAt' },
        until: { $first: '$lockedUntil' },
      },
    },
    {
      $match: {
        ...skip,
        $or: [
          { state: 'queued', at: { $lte: now } },
          { state: 'running', until: { $lt: now } },
        ],
      },
    },
    { $sort: { at: 1 } },
    { $limit: 50 },
  ])
  return rows.map((r) => r.id)
}

/**
 * Atomically takes the oldest due delivery that nothing earlier is holding up, passing over the organisations in
 * `skipOrgs` (those already being sent as many as one may).
 * @param {string} workerId
 * @param {{ leaseMs?: number, clock?: () => Date, skipOrgs?: import('mongoose').Types.ObjectId[] }} [options]
 * @returns {Promise<DeliveryDoc | null>}
 */
export async function claimNext(
  workerId,
  { leaseMs = env.aiJobLeaseMs, clock = () => new Date(), skipOrgs = [] } = {},
) {
  const now = clock()
  const skip = skipOrgs.length ? { orgId: { $nin: skipOrgs } } : {}
  const due = /** @type {import('mongoose').QueryFilter<WebhookDeliveryRecord>} */ ({
    $or: [
      { state: 'queued', nextAttemptAt: { $lte: now } },
      { state: 'running', lockedUntil: { $lt: now } },
    ],
  })
  /**
   * @param {import('mongoose').Types.ObjectId} _id
   * @returns {Promise<DeliveryDoc | null>}
   */
  const take = async (_id) => {
    const claimed = await WebhookDelivery.findOneAndUpdate(
      { _id, ...due },
      {
        $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' },
    )
    // Boundary cast: Mongoose's hydrated type from findOneAndUpdate and the model's differ only in a generic tsc cannot unify.
    return /** @type {DeliveryDoc | null} */ (/** @type {unknown} */ (claimed))
  }
  // Look at the oldest due deliveries a page at a time. A fixed window would be filled by held ones (an earlier version of the
  // same record unfinished) and starve every organisation behind them; so after a few pages with nothing free, one pass finds
  // the oldest delivery that is the head of its record, whatever is ahead of it.
  let pages = 0
  for await (const candidates of duePages(now, skip)) {
    const lowest = await lowestUnfinished(candidates)
    for (const c of candidates) {
      if ((lowest.get(recordKey(c)) ?? Infinity) < c.version) continue
      const claimed = await take(c._id)
      if (claimed) return claimed
    }
    if (++pages >= SCAN_PAGES) break
  }
  if (pages < SCAN_PAGES) return null
  for (const id of await claimableHeads(now, skip)) {
    const claimed = await take(id)
    if (claimed) return claimed
  }
  return null
}
