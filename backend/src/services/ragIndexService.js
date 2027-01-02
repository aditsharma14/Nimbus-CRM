// @ts-check
// Keeping the search index in step with the CRM: a write queues one small job per record (inside its transaction), a
// worker later loads the record as it is then and sends its text to the AI service, or deletes its vectors when it is
// gone. Jobs carry no text, so a job that runs late can only ever send the current version, and the version number
// (updatedAt) lets the AI service refuse anything older than what it holds.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Note from '../models/Note.js'
import RagIndexJob from '../models/RagIndexJob.js'
import { contextFromTraceparent, currentTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import * as aiProxy from './aiProxyService.js'
import { deferIndex, promoteDeferred } from './ragDeferredService.js'
import { claimNextIndex } from './ragIndexClaim.js'

/** @typedef {import('../models/RagIndexJob.js').RagType} RagType */
/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {import('../models/RagIndexJob.js').RagIndexJobRecord & { _id: mongoose.Types.ObjectId }} IndexJob */

/** A failed job waits this long, then twice as long after each further failure, never more than the cap. */
export const RETRY_BACKOFF_MS = 5000
export const RETRY_BACKOFF_CAP_MS = 300_000
const TEXT_CHARS = 12_000

/** Models by record type: the only place the index learns which collections exist. */
export const MODELS = /** @type {Record<RagType, import('mongoose').Model<any>>} */ ({
  lead: Lead,
  deal: Deal,
  contact: Contact,
  company: Company,
  note: Note,
})

/**
 * Queues an index update for a record, in the write's transaction. A job already waiting for this record is reused
 * (single-flight): it will read the record when it runs, so it covers this write too. A deletion is queued even while
 * AI is off, so the text cannot outlive the record; any other write is then noted for later (ragDeferredService).
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {RagType} recordType
 * @param {string | mongoose.Types.ObjectId} recordId
 * @param {'index' | 'delete'} kind
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function enqueueIndex(orgId, recordType, recordId, kind, { session } = {}) {
  if (!env.aiEnabled && kind === 'index') return deferIndex(orgId, recordType, [recordId], { session })
  const traceparent = currentTraceparent()
  const tp = traceparent ? { traceparent } : {}
  await RagIndexJob.updateOne(
    { orgId, recordType, recordId, state: 'queued' },
    { $set: { kind }, $setOnInsert: { attempts: 0, runAfter: new Date(), createdAt: new Date(), ...tp } },
    { upsert: true, session },
  )
}

/**
 * The worker's next index job. None while AI is off: the queue waits, untouched. Once on, what was written in between
 * is queued first.
 * @param {string} workerId
 * @param {{ leaseMs: number }} options
 * @returns {Promise<IndexJob | null>}
 */
export async function nextIndexWork(workerId, options) {
  if (!env.aiEnabled) return null
  await promoteDeferred()
  return /** @type {Promise<IndexJob | null>} */ (claimNextIndex(workerId, options))
}

/**
 * @param {unknown} value
 * @returns {string}
 */
const str = (value) => (typeof value === 'string' ? value.trim() : '')
/**
 * @param {(string | null | undefined | false | 0)[]} parts
 * @returns {string}
 */
const sentences = (parts) => parts.filter(Boolean).join('. ')

/**
 * The record as the index should see it, now: a title, minimal text (no emails, phones, owners or ids) and its
 * version. Null when the record no longer exists in the org.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {RagType} recordType
 * @param {string | mongoose.Types.ObjectId} recordId
 * @returns {Promise<{ title: string, text: string, version: number } | null>}
 */
export async function loadRecordDoc(orgId, recordType, recordId) {
  const doc = await MODELS[recordType].findOne({ _id: recordId, orgId }).lean()
  if (!doc) return null
  const companyName = async () => {
    if (!doc.companyId) return ''
    const company = await Company.findOne({ _id: doc.companyId, orgId }).select('name').lean()
    return str(company?.name)
  }
  const version = new Date(doc.updatedAt ?? doc.createdAt ?? 0).getTime()
  /** @type {string} */
  let title
  /** @type {string} */
  let text
  switch (recordType) {
    case 'lead': {
      title = `Lead ${str(doc.name)}`
      const company = await companyName()
      text = sentences([
        `Lead ${str(doc.name)}${company ? ` at ${company}` : ''}`,
        `Status ${doc.status}`,
        doc.source && `Source ${str(doc.source)}`,
        `Score ${doc.score ?? 0}`,
      ])
      break
    }
    case 'deal': {
      title = `Deal ${str(doc.title)}`
      const company = await companyName()
      text = sentences([
        `Deal ${str(doc.title)}${company ? ` with ${company}` : ''}`,
        `Value ${doc.value} ${doc.currency}`,
        `Stage ${doc.stageKey}`,
        `Status ${doc.status}`,
        doc.wonLostReason && `Reason ${str(doc.wonLostReason)}`,
      ])
      break
    }
    case 'contact': {
      title = `Contact ${str(doc.name)}`
      const company = await companyName()
      text = sentences([
        `Contact ${str(doc.name)}${doc.title ? `, ${str(doc.title)}` : ''}${company ? ` at ${company}` : ''}`,
        doc.tags?.length && `Tags ${doc.tags.join(', ')}`,
      ])
      break
    }
    case 'company': {
      title = `Company ${str(doc.name)}`
      text = sentences([
        `Company ${str(doc.name)}`,
        doc.domain && `Website ${str(doc.domain)}`,
        doc.industry && `Industry ${str(doc.industry)}`,
        doc.size && `Size ${doc.size} employees`,
      ])
      break
    }
    default: {
      // note
      const body = str(doc.body)
      title = `Note: ${body.length > 60 ? `${body.slice(0, 60)}…` : body}`
      text = body
    }
  }
  return { title: title.slice(0, 300), text: text.slice(0, TEXT_CHARS), version }
}

/**
 * Runs one claimed index job against the CURRENT record. Missing record: its vectors are deleted. A failure is retried
 * with a growing wait until it succeeds: a job that is given up on leaves deleted text searchable (NX-07).
 * @param {IndexJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'requeued' | 'lost'>}
 */
async function runIndexJobBody(job, { workerId, leaseMs = env.aiJobLeaseMs, log }) {
  const mine = { _id: job._id, lockedBy: workerId, state: /** @type {const} */ ('running') }
  const started = Date.now()
  try {
    const doc = await loadRecordDoc(job.orgId, job.recordType, job.recordId)
    const ref = { orgId: String(job.orgId), recordType: job.recordType, recordId: String(job.recordId) }
    // The call may not outlive the lease, or another worker could take the job while this one still talks.
    const signal = AbortSignal.timeout(Math.floor(leaseMs * 0.8))
    if (doc) await aiProxy.indexRecord({ ...ref, ...doc }, signal)
    else await aiProxy.deleteRecordVectors({ ...ref, version: Date.now() }, signal)
    const res = await RagIndexJob.updateOne(mine, {
      $set: { state: 'done', finishedAt: new Date(), lockedBy: null, lockedUntil: null },
    })
    log.info(
      {
        event: 'rag_index_job',
        jobId: String(job._id),
        recordType: job.recordType,
        deleted: !doc,
        ms: Date.now() - started,
      },
      'rag index job',
    )
    return res.matchedCount === 0 ? 'lost' : 'done'
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed'
    const wait = Math.min(RETRY_BACKOFF_MS * 2 ** Math.min(job.attempts - 1, 20), RETRY_BACKOFF_CAP_MS)
    const released = { lockedBy: null, lockedUntil: null, error: message }
    const res = await RagIndexJob.updateOne(mine, {
      $set: { state: 'queued', runAfter: new Date(Date.now() + wait), ...released },
    }).catch((conflict) => {
      // Anything else leaves the job running: its lease ends and it is claimed again.
      if (conflict?.code !== 11000) throw conflict
      // A new queued job for the same record exists (single-flight index): this retry is redundant, so end it.
      return RagIndexJob.updateOne(mine, { $set: { state: 'done', finishedAt: new Date(), ...released } })
    })
    log.warn(
      {
        event: 'rag_index_job',
        jobId: String(job._id),
        recordType: job.recordType,
        attempts: job.attempts,
        outcome: 'requeued',
      },
      'rag index job',
    )
    return res.matchedCount === 0 ? 'lost' : 'requeued'
  }
}

/**
 * runIndexJobBody inside a span that continues the trace of the write that queued the job.
 * @param {IndexJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'requeued' | 'lost'>}
 */
export function runIndexJob(job, options) {
  return withSpan(
    'ai.job.index',
    { 'nimbus.org': orgLabel(job.orgId), 'nimbus.record_type': job.recordType },
    async (span) => {
      const outcome = await runIndexJobBody(job, options)
      span.setAttribute('nimbus.outcome', outcome)
      return outcome
    },
    contextFromTraceparent(job.traceparent),
  )
}

/**
 * Runs index jobs until none is due (tests and the reindex script).
 * @param {{ workerId?: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<number>}
 */
export async function drainIndex({ workerId = 'drain', leaseMs = env.aiJobLeaseMs, log }) {
  let ran = 0
  for (;;) {
    const job = await claimNextIndex(workerId, { leaseMs })
    if (!job) return ran
    await runIndexJob(job, { workerId, leaseMs, log })
    ran += 1
  }
}

export { claimNextIndex, recoverIndexJobs } from './ragIndexClaim.js'
export { enqueueIndexMany, INDEX_BATCH, reindexAll, reindexCompanyDependents } from './ragReindexService.js'
