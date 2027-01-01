// A worker told to stop (a deploy) in the middle of an import lets the batch in hand commit and takes no more; the next
// worker goes on from there, neither repeating nor skipping a row (NX-24c).
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { Lead } from '../src/models/CRM.js'
import ImportJob from '../src/models/ImportJob.js'
import { drain, limits, startImportWorker } from '../src/services/importService.js'
import { bearer, seedOrg } from './helpers.js'

const quiet = { error: () => {} }
const ROWS = 30
const realBatch = limits.batchSize
let ctx

beforeEach(async () => {
  ctx = await seedOrg('Stop')
  await ImportJob.deleteMany({})
  limits.batchSize = 3 // ten batches
})
afterEach(() => {
  limits.batchSize = realBatch
  vi.restoreAllMocks()
})

async function queueImport() {
  const rows = Array.from({ length: ROWS }, (_, i) => `Row ${i},row${i}@stop.test`)
  const up = await request(app)
    .post('/api/v1/imports?resource=lead')
    .set(bearer(ctx.tokens.owner))
    .set('Content-Type', 'text/csv')
    .send(['Name,Email', ...rows].join('\n'))
  const res = await request(app)
    .post(`/api/v1/imports/${up.body.data._id}/apply`)
    .set(bearer(ctx.tokens.owner))
    .send({ mapping: { name: 'Name', email: 'Email' } })
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
  return up.body.data._id
}

/** Runs the worker and tells it to stop while its first batch is being written. */
async function stopDuringFirstBatch() {
  const run = ImportJob.db.transaction.bind(ImportJob.db)
  let stopped
  let worker
  vi.spyOn(ImportJob.db, 'transaction').mockImplementation((work) => {
    stopped ??= new Promise((resolve) => setImmediate(() => resolve(worker.stop())))
    return run(work)
  })
  worker = startImportWorker({ pollMs: 20, log: quiet })
  for (let i = 0; !stopped && i < 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  await stopped
  vi.restoreAllMocks()
}

describe('stopping the import worker', () => {
  it('ends after the batch in hand and hands the rest to the next worker', async () => {
    const id = await queueImport()
    await stopDuringFirstBatch()
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(3)
    expect(await ImportJob.findById(id).lean()).toMatchObject({
      state: 'queued',
      attempts: 0, // a stop is not a failed try: three deploys during one import must not fail it
      lockedBy: null,
      progress: { cursor: 3, processed: 3, created: 3 },
    })

    expect(await drain({ log: quiet })).toBe(1)
    expect(await ImportJob.findById(id).lean()).toMatchObject({
      state: 'done',
      progress: { cursor: ROWS, processed: ROWS, created: ROWS, skippedDuplicates: 0 },
    })
    const names = (await Lead.find({ orgId: ctx.org._id }).lean()).map((lead) => lead.name)
    expect(names.sort()).toEqual(Array.from({ length: ROWS }, (_, i) => `Row ${i}`).sort())
  }, 60_000)

  it('can be stopped more than three times during one import', async () => {
    const id = await queueImport()
    for (let i = 0; i < 4; i += 1) await stopDuringFirstBatch()
    expect((await ImportJob.findById(id).lean()).state).toBe('queued')
    await drain({ log: quiet })
    expect((await ImportJob.findById(id).lean()).state).toBe('done')
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(ROWS)
  }, 60_000)
})
