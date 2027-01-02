// @ts-check
// What was written while AI was off: noted in the write's transaction, queued for indexing once AI is on.
import RagDeferred from '../models/RagDeferred.js'
import RagIndexJob from '../models/RagIndexJob.js'

/** @typedef {import('../models/RagIndexJob.js').RagType} RagType */
/** @typedef {string | import('mongoose').Types.ObjectId} Id */

/** Rows written per bulk write, and promoted per transaction. */
export const INDEX_BATCH = 500

/**
 * Notes that these records changed and are not in the search index, in the caller's transaction.
 * @param {Id} orgId
 * @param {RagType} recordType
 * @param {Id[]} ids
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function deferIndex(orgId, recordType, ids, { session } = {}) {
  for (let at = 0; at < ids.length; at += INDEX_BATCH) {
    await RagDeferred.bulkWrite(
      ids.slice(at, at + INDEX_BATCH).map((recordId) => ({
        updateOne: {
          filter: { orgId, recordType, recordId },
          update: { $set: { changedAt: new Date() } },
          upsert: true,
        },
      })),
      { session, ordered: false },
    )
  }
}

/**
 * Turns up to one batch of noted records into index jobs, atomically: a row goes only when its job is queued.
 * @returns {Promise<number>} How many were promoted.
 */
export async function promoteDeferred() {
  if (!(await RagDeferred.exists({}))) return 0
  return RagDeferred.db.transaction(async (session) => {
    const rows = await RagDeferred.find().limit(INDEX_BATCH).session(session).lean()
    if (!rows.length) return 0
    await RagIndexJob.bulkWrite(
      rows.map(({ orgId, recordType, recordId }) => ({
        updateOne: {
          filter: { orgId, recordType, recordId, state: 'queued' },
          update: {
            $set: { kind: 'index' },
            $setOnInsert: { attempts: 0, runAfter: new Date(), createdAt: new Date() },
          },
          upsert: true,
        },
      })),
      { session, ordered: false },
    )
    await RagDeferred.deleteMany({ _id: { $in: rows.map((r) => r._id) } }, { session })
    return rows.length
  })
}
