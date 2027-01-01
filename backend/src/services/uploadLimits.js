// @ts-check
// How many uploaded, not yet applied CSV files are kept (NX-16, ADR 0047): a few for each user and each organisation, the
// newest replacing the oldest, each for an hour. So waiting uploads of one organisation have a fixed upper bound in bytes.
import { uploadLimits } from '../config/limits.js'
import ImportJob from '../models/ImportJob.js'
import Organization from '../models/Organization.js'

/** @returns {Date} When an upload made now stops waiting. */
export const uploadExpiry = () => new Date(Date.now() + uploadLimits.waitingMinutes * 60 * 1000)

/**
 * Deletes what is over the limits once one more upload of this user arrives. Its first write is to the organisation, so
 * two uploads at once conflict and the second counts the first.
 * @param {{ orgId: string, id: string }} actor
 * @param {import('mongoose').ClientSession} session The transaction that also stores the new upload.
 * @returns {Promise<void>}
 */
export async function makeRoom({ orgId, id }, session) {
  await Organization.updateOne({ _id: orgId }, { $inc: { uploadSeq: 1 } }, { session, timestamps: false })
  /**
   * @param {Record<string, unknown>} whose
   * @param {number} keep
   * @returns {Promise<void>}
   */
  const trim = async (whose, keep) => {
    const over = await ImportJob.find({ orgId, state: 'uploaded', ...whose })
      .sort({ createdAt: -1, _id: -1 })
      .skip(keep)
      .select('_id')
      .session(session)
      .lean()
    if (over.length) await ImportJob.deleteMany({ _id: { $in: over.map((job) => job._id) } }, { session })
  }
  await trim({ userId: id }, uploadLimits.waitingPerUser - 1)
  await trim({}, uploadLimits.waitingPerOrg - 1)
}
