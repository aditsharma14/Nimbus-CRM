// @ts-check
// Open deals where nothing has happened for a while. Read-time, in three queries whatever the number of deals: the
// candidates, then the latest note and the latest completed activity of all of them at once (ADR 0048).
import mongoose from 'mongoose'

import Activity from '../models/Activity.js'
import Deal from '../models/Deal.js'
import Note from '../models/Note.js'
import { scopeFor } from '../policies/ownership.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ _id: mongoose.Types.ObjectId, at: Date | null }} Latest */

export const QUIET_DAYS = 14
/** Rows returned; `total` says how many there are. */
export const QUIET_LIMIT = 20
/** The longest-unedited open deals looked at. Beyond it the answer says `truncated`. */
export const QUIET_CANDIDATES = 500
const DAY_MS = 86_400_000

/**
 * When a completed activity happened: a call, meeting or event at its start, if it has one; a task (and one with no
 * start) when it was marked done. Never its last save: editing an old task is not activity. One saved before
 * `completedAt` existed counts from when it was made (scripts/backfill-activity-completed-at.js). One dated ahead has
 * not happened.
 * @param {Date} now
 * @returns the aggregation expression for that time, null when it is ahead
 */
function happenedAt(now) {
  const dated = { $and: [{ $ne: ['$type', 'task'] }, { $ne: [{ $ifNull: ['$startAt', null] }, null] }] }
  return {
    $cond: [
      dated,
      { $cond: [{ $lte: ['$startAt', now] }, '$startAt', null] },
      { $ifNull: ['$completedAt', '$createdAt'] },
    ],
  }
}

/**
 * Open deals (the whole org's, or one owner's) with no note, completed activity or edit in the last 14 days, longest
 * quiet first. Scoped by the caller's org and the deals read policy, as the deals list is.
 * @param {AuthUser} actor
 * @param {import('../schemas/deals.js').DealQuietQuery} query
 * @returns the quiet deals and how many there are
 */
export async function quietDeals(actor, { ownerId }) {
  const now = new Date()
  const cutoff = new Date(now.getTime() - QUIET_DAYS * DAY_MS)
  const orgId = new mongoose.Types.ObjectId(String(actor.orgId))
  // A deal edited since the cutoff cannot be quiet, so it is never a candidate.
  const candidates = await Deal.find({
    orgId,
    ...scopeFor(actor, 'deal', 'read'),
    ...(ownerId ? { ownerId } : {}),
    status: 'open',
    updatedAt: { $lt: cutoff },
  })
    .sort({ updatedAt: 1 })
    .limit(QUIET_CANDIDATES)
    .select('title value currency stageKey ownerId updatedAt')
    .lean()
  const ids = candidates.map((d) => d._id)
  const [notes, activities] = ids.length
    ? await Promise.all([
        /** @type {Promise<Latest[]>} */ (
          Note.aggregate([
            { $match: { orgId, entityType: 'deal', entityId: { $in: ids }, createdAt: { $lte: now } } },
            { $group: { _id: '$entityId', at: { $max: '$createdAt' } } },
          ])
        ),
        /** @type {Promise<Latest[]>} */ (
          Activity.aggregate([
            {
              $match: { orgId, 'linkedTo.entityType': 'deal', 'linkedTo.entityId': { $in: ids }, status: 'done' },
            },
            { $group: { _id: '$linkedTo.entityId', at: { $max: happenedAt(now) } } },
          ])
        ),
      ])
    : [[], []]

  const latest = new Map()
  for (const { _id, at } of [...notes, ...activities]) {
    const key = String(_id)
    if (at && at.getTime() > (latest.get(key)?.getTime() ?? 0)) latest.set(key, at)
  }
  const quiet = candidates
    .map(({ updatedAt, ...deal }) => {
      const other = latest.get(String(deal._id))
      return { ...deal, lastActivityAt: other && other > updatedAt ? other : updatedAt }
    })
    .filter((d) => d.lastActivityAt < cutoff)
    .sort((a, b) => a.lastActivityAt.getTime() - b.lastActivityAt.getTime())

  return {
    quietDays: QUIET_DAYS,
    total: quiet.length,
    truncated: candidates.length === QUIET_CANDIDATES,
    deals: quiet.slice(0, QUIET_LIMIT),
  }
}
