// @ts-check
// How a worker takes the next search-index job: longest due first, one running job per record, a lease that a dead
// worker loses, and the recovery of jobs an older version gave up on (split from ragIndexService for size).
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import RagIndexJob from '../models/RagIndexJob.js'

/** @typedef {import('../models/RagIndexJob.js').RagIndexJobRecord & { _id: mongoose.Types.ObjectId }} IndexJob */

/**
 * What an older version left behind, run once when a worker starts (NX-07). Jobs it gave up on (`failed`) are queued
 * again: a delete among them means deleted text is still in the index. The old expiry by age is dropped, since it
 * removed unfinished jobs too.
 * @returns {Promise<void>}
 */
export async function recoverIndexJobs() {
  await RagIndexJob.collection.dropIndex('createdAt_1').catch((err) => {
    const { codeName } = /** @type {{ codeName?: string }} */ (err)
    if (codeName !== 'IndexNotFound' && codeName !== 'NamespaceNotFound') throw err
  })
  for await (const { _id } of RagIndexJob.find({ state: 'failed' }).select('_id').lean().cursor()) {
    const failed = { _id, state: /** @type {const} */ ('failed') }
    try {
      await RagIndexJob.updateOne(failed, {
        $set: { state: 'queued', attempts: 0, runAfter: new Date(), finishedAt: null },
      })
    } catch (err) {
      if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
      // A job for this record is already waiting, and it does this one's work.
      await RagIndexJob.updateOne(failed, { $set: { state: 'done' } })
    }
  }
}

/**
 * Takes the job that has been due longest and whose record has no other job running, or a running one whose lease ran
 * out (its worker died). There is no last attempt: each failure only moves a job's due time further off. The unique
 * index on running jobs per record is what makes this safe with several workers: a claim that would start a second
 * running job for one record fails with a duplicate key, and the next candidate is tried.
 * @param {string} workerId
 * @param {{ leaseMs?: number }} [options]
 * @returns {Promise<IndexJob | null>}
 */
export async function claimNextIndex(workerId, { leaseMs = env.aiJobLeaseMs } = {}) {
  /** @type {mongoose.Types.ObjectId[]} */
  const skipped = []
  for (let tries = 0; tries < 25; tries++) {
    const now = new Date()
    /** @type {import('mongoose').QueryFilter<any>} */
    const due = {
      _id: { $nin: skipped },
      $or: [
        { state: 'queued', runAfter: { $lte: now } },
        { state: 'running', lockedUntil: { $lt: now } },
      ],
    }
    const next = await RagIndexJob.findOne(due).sort({ runAfter: 1, createdAt: 1 }).select('_id').lean()
    if (!next) return null
    try {
      const job = await RagIndexJob.findOneAndUpdate(
        { ...due, _id: next._id },
        {
          $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      ).lean()
      if (job) return /** @type {IndexJob} */ (job)
    } catch (err) {
      if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
      skipped.push(next._id) // its record has a job running: leave it for later
      continue
    }
    skipped.push(next._id) // taken by another worker between the read and the claim
  }
  return null
}
