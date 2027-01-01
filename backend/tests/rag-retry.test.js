// Deleted or changed text must reach the search index however long the AI service is away (NX-07).
import mongoose from 'mongoose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/index.js'
import { Lead } from '../src/models/CRM.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { startWorker } from '../src/services/aiJobService.js'
import { claimNextIndex, drainIndex, enqueueIndex, runIndexJob } from '../src/services/ragIndexService.js'
import { startAiStub } from './aiStub.js'
import { seedOrg } from './helpers.js'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** More tries than the old limit of four, and enough for the backoff to reach its cap. */
const LONG_OUTAGE = 12
let ctx
let stub
let saved

beforeAll(async () => {
  ctx = await seedOrg('Retry')
  stub = await startAiStub()
  saved = { ...env }
  await RagIndexJob.syncIndexes()
})
beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
  Object.assign(stub.state, {
    index: new Map(),
    tombstones: new Map(),
    indexCalls: [],
    onIndex: null,
    indexStatus: 200,
  })
  await RagIndexJob.deleteMany({})
})
afterEach(() => Object.assign(env, saved))
afterAll(() => new Promise((resolve) => stub.server.close(resolve)))

const lead = (name) => Lead.create({ orgId: ctx.org._id, name, ownerId: ctx.users.owner._id })
const key = (record) => `${ctx.org._id}/lead/${record._id}`

/** Indexes a lead while the service is up, so there is something to remove or update. */
async function indexed(name) {
  const record = await lead(name)
  await enqueueIndex(ctx.org._id, 'lead', record._id, 'index')
  await drainIndex({ log: quiet })
  expect(stub.state.index.get(key(record)).text).toContain(name)
  return record
}

/** The service is down for `tries` attempts; each retry's wait is skipped. Returns the waits that were asked for. */
async function outage(tries) {
  stub.state.indexStatus = 503
  const waits = []
  for (let i = 0; i < tries; i += 1) {
    await RagIndexJob.updateMany({ state: 'queued' }, { runAfter: new Date(0) })
    const job = await claimNextIndex('w')
    expect(job, `attempt ${i + 1} is made`).not.toBeNull()
    const before = Date.now()
    await runIndexJob(job, { workerId: 'w', log: quiet })
    waits.push((await RagIndexJob.findById(job._id).lean()).runAfter.getTime() - before)
  }
  stub.state.indexStatus = 200
  await RagIndexJob.updateMany({ state: 'queued' }, { runAfter: new Date(0) })
  return waits
}

describe('a long outage of the AI service', () => {
  it('a delete still arrives once the service is back', async () => {
    const record = await indexed('Deleted during outage')
    await Lead.deleteOne({ _id: record._id })
    await enqueueIndex(ctx.org._id, 'lead', record._id, 'delete')
    await outage(LONG_OUTAGE)
    await drainIndex({ log: quiet })
    expect(stub.state.index.has(key(record))).toBe(false)
  })

  it('an update still arrives once the service is back', async () => {
    const record = await indexed('Old words')
    await Lead.updateOne({ _id: record._id }, { name: 'New words' })
    await enqueueIndex(ctx.org._id, 'lead', record._id, 'index')
    await outage(LONG_OUTAGE)
    await drainIndex({ log: quiet })
    expect(stub.state.index.get(key(record)).text).toContain('New words')
  })

  it('waits longer after each failure, up to five minutes', async () => {
    const record = await lead('Backing off')
    await enqueueIndex(ctx.org._id, 'lead', record._id, 'index')
    const waits = await outage(LONG_OUTAGE)
    expect(waits[1]).toBeGreaterThan(waits[0])
    expect(waits[2]).toBeGreaterThan(waits[1])
    expect(Math.max(...waits)).toBeLessThanOrEqual(5 * 60_000 + 1000)
    expect(waits.at(-1)).toBeGreaterThanOrEqual(5 * 60_000 - 1000)
  })

  it('a job that has just become due waits behind one that has been due longer, however old the record', async () => {
    const [old, fresh] = await Promise.all([lead('Old and failing'), lead('Fresh write')])
    await enqueueIndex(ctx.org._id, 'lead', old._id, 'index')
    await enqueueIndex(ctx.org._id, 'lead', fresh._id, 'index')
    await RagIndexJob.updateOne({ recordId: old._id }, { createdAt: new Date(Date.now() - 3_600_000), attempts: 9 })
    await RagIndexJob.updateOne({ recordId: old._id }, { runAfter: new Date() })
    await RagIndexJob.updateOne({ recordId: fresh._id }, { runAfter: new Date(Date.now() - 1000) })
    await wait(5)
    expect(String((await claimNextIndex('w')).recordId)).toBe(String(fresh._id))
  })
})

describe('jobs are not thrown away', () => {
  it('only finished jobs expire', () => {
    const ttl = RagIndexJob.schema.indexes().filter(([, options]) => options.expireAfterSeconds !== undefined)
    expect(ttl.map(([fields]) => fields)).toEqual([{ finishedAt: 1 }])
  })

  it('a worker that starts picks up what was left as failed, and removes the old expiry by age', async () => {
    const record = await indexed('Failed before the change')
    await Lead.deleteOne({ _id: record._id })
    await RagIndexJob.collection.createIndex({ createdAt: 1 }, { expireAfterSeconds: 259_200 })
    await RagIndexJob.create({
      orgId: ctx.org._id,
      recordType: 'lead',
      recordId: record._id,
      kind: 'delete',
      state: 'failed',
      attempts: 4,
      finishedAt: new Date(),
    })
    const worker = startWorker({ workerId: 'restarted', pollMs: 20, log: quiet })
    try {
      for (let i = 0; i < 200 && stub.state.index.has(key(record)); i += 1) await wait(25)
      expect(stub.state.index.has(key(record))).toBe(false)
    } finally {
      await worker.stop()
    }
    const names = (await RagIndexJob.collection.indexes()).map((index) => index.name)
    expect(names).not.toContain('createdAt_1')
  })

  it('a failed job whose record already has a waiting job ends, and the waiting one does the work', async () => {
    const orgId = ctx.org._id
    const recordId = new mongoose.Types.ObjectId()
    const failed = await RagIndexJob.create({ orgId, recordType: 'lead', recordId, kind: 'delete', state: 'failed' })
    await enqueueIndex(orgId, 'lead', recordId, 'delete')
    const worker = startWorker({ workerId: 'restarted', pollMs: 20, log: quiet })
    try {
      for (let i = 0; i < 200 && (await RagIndexJob.countDocuments({ state: { $ne: 'done' } })); i += 1) await wait(25)
    } finally {
      await worker.stop()
    }
    expect((await RagIndexJob.findById(failed._id).lean()).state).toBe('done')
  })
})
