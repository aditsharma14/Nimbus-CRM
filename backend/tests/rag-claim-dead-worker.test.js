// A search-index job whose worker died is taken again, however often it was tried, so it never holds its record's one
// running slot for ever nor gets dropped; a job whose lease is still live is never touched (CRM-2, NX-07).
import mongoose from 'mongoose'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import RagIndexJob from '../src/models/RagIndexJob.js'
import { claimNextIndex } from '../src/services/ragIndexService.js'

/** More tries than the four after which such a job used to be given up. */
const MANY = 40
const id = () => new mongoose.Types.ObjectId()
const ago = (ms) => new Date(Date.now() - ms)
const ahead = (ms) => new Date(Date.now() + ms)

const job = (over) => RagIndexJob.create({ orgId: id(), kind: 'index', recordType: 'lead', recordId: id(), ...over })

beforeAll(() => RagIndexJob.syncIndexes())
beforeEach(() => RagIndexJob.deleteMany({}))

describe('a worker that dies holding a job (CRM-2)', () => {
  it('its job is taken again, and the later job for the same record runs after it', async () => {
    const orgId = id()
    const recordId = id()
    const dead = await job({
      orgId,
      recordId,
      state: 'running',
      attempts: MANY,
      lockedBy: 'gone',
      lockedUntil: ago(1000),
      createdAt: ago(5000),
    })
    const later = await job({ orgId, recordId, kind: 'delete', state: 'queued', createdAt: ago(1000) })
    const claimed = await claimNextIndex('w1', { leaseMs: 30_000 })
    expect(String(claimed?._id), 'the dead job is taken over').toBe(String(dead._id))
    expect(claimed).toMatchObject({ lockedBy: 'w1', attempts: MANY + 1 })
    expect(await claimNextIndex('w2'), 'one running job per record').toBeNull()
    await RagIndexJob.updateOne({ _id: dead._id }, { state: 'done' })
    expect(String((await claimNextIndex('w2'))?._id)).toBe(String(later._id))
  })

  it('a job whose lease is still live is not touched, and blocks the later one as before', async () => {
    const orgId = id()
    const recordId = id()
    const live = await job({
      orgId,
      recordId,
      state: 'running',
      attempts: MANY,
      lockedBy: 'busy',
      lockedUntil: ahead(60_000),
    })
    await job({ orgId, recordId, kind: 'delete', state: 'queued' })
    expect(await claimNextIndex('w1')).toBeNull()
    const after = await RagIndexJob.findById(live._id).lean()
    expect(after.state).toBe('running')
    expect(after.lockedBy).toBe('busy')
  })

  it('a waiting job that has failed many times is still claimed', async () => {
    const queued = await job({ state: 'queued', attempts: MANY })
    expect(String((await claimNextIndex('w3'))?._id)).toBe(String(queued._id))
  })
})
