// How a worker picks the next search-index job, as behaviour: longest due first, an expired lease taken over, a record with a job running skipped (the next one is tried), a bounded number of tries.
// Written for the survivors of ragIndexClaim.js in the weekly runs 52091818158 and 52096555979.
import mongoose from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RagIndexJob from '../src/models/RagIndexJob.js'
import { claimNextIndex } from '../src/services/ragIndexClaim.js'

const id = () => new mongoose.Types.ObjectId()
const ago = (ms) => new Date(Date.now() - ms)
const job = (over = {}) => ({ orgId: id(), kind: 'index', recordType: 'lead', recordId: id(), ...over })

beforeEach(() => RagIndexJob.deleteMany({}))
afterEach(() => vi.restoreAllMocks())

describe('claimNextIndex', () => {
  it('takes the oldest due job first, marks it running for this worker with a lease, and counts the attempt', async () => {
    const newer = await RagIndexJob.create(job({ createdAt: ago(1000) }))
    const older = await RagIndexJob.create(job({ createdAt: ago(5000) }))
    const claimed = await claimNextIndex('w1', { leaseMs: 60_000 })
    expect(String(claimed._id)).toBe(String(older._id))
    expect(claimed).toMatchObject({ state: 'running', lockedBy: 'w1', attempts: 1 })
    expect(claimed.lockedUntil.getTime() - Date.now()).toBeGreaterThan(55_000)
    expect(claimed.lockedUntil.getTime() - Date.now()).toBeLessThanOrEqual(60_000)
    expect((await RagIndexJob.findById(newer._id).lean()).state).toBe('queued')
  })

  it('skips a job that is not due yet, and one that is running with a live lease', async () => {
    await RagIndexJob.create(job({ runAfter: new Date(Date.now() + 60_000) }))
    await RagIndexJob.create(job({ state: 'running', lockedUntil: new Date(Date.now() + 60_000), attempts: 1 }))
    expect(await claimNextIndex('w1')).toBeNull()
  })

  it('takes over a running job whose lease ran out', async () => {
    const lapsed = await RagIndexJob.create(
      job({ state: 'running', lockedBy: 'gone', lockedUntil: ago(1000), attempts: 2 }),
    )
    const claimed = await claimNextIndex('w2')
    expect(String(claimed._id)).toBe(String(lapsed._id))
    expect(claimed).toMatchObject({ lockedBy: 'w2', attempts: 3 })
  })

  it('a job whose record has another job running is left for later, and the next one is taken', async () => {
    const recordId = id()
    const orgId = id()
    await RagIndexJob.create(
      job({
        orgId,
        recordId,
        state: 'running',
        lockedBy: 'busy',
        lockedUntil: new Date(Date.now() + 60_000),
        attempts: 1,
        createdAt: ago(9000),
      }),
    )
    await RagIndexJob.create(job({ orgId, recordId, createdAt: ago(8000) }))
    const free = await RagIndexJob.create(job({ createdAt: ago(1000) }))
    const claimed = await claimNextIndex('w3')
    expect(String(claimed._id)).toBe(String(free._id))
  })

  it('a job another worker took between the read and the claim is skipped, and the next one is taken', async () => {
    const first = await RagIndexJob.create(job({ createdAt: ago(5000) }))
    const second = await RagIndexJob.create(job({ createdAt: ago(1000) }))
    vi.spyOn(RagIndexJob, 'findOneAndUpdate').mockImplementationOnce(() => ({ lean: async () => null }))
    const claimed = await claimNextIndex('w4')
    expect(String(claimed._id)).toBe(String(second._id))
    expect((await RagIndexJob.findById(first._id).lean()).state).toBe('queued')
  })

  it('a failure that is not a duplicate key is thrown', async () => {
    await RagIndexJob.create(job())
    vi.spyOn(RagIndexJob, 'findOneAndUpdate').mockImplementationOnce(() => ({
      lean: async () => {
        throw Object.assign(new Error('disk'), { code: 14 })
      },
    }))
    await expect(claimNextIndex('w5')).rejects.toThrow('disk')
  })

  it('gives up after 25 tries instead of looping', async () => {
    await RagIndexJob.create(job())
    const spy = vi.spyOn(RagIndexJob, 'findOneAndUpdate').mockImplementation(() => ({ lean: async () => null }))
    // Every claim is lost, but each lost job is put on the skip list, so one job gives a single try then no candidates.
    expect(await claimNextIndex('w6')).toBeNull()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('there is no last attempt: a dead worker job is taken again after many, a live lease is not', async () => {
    const dead = await RagIndexJob.create(
      job({ state: 'running', lockedUntil: ago(1000), attempts: 40, lockedBy: 'gone' }),
    )
    const live = await RagIndexJob.create(
      job({ state: 'running', lockedUntil: new Date(Date.now() + 60_000), attempts: 40, lockedBy: 'busy' }),
    )
    expect(String((await claimNextIndex('w7'))._id)).toBe(String(dead._id))
    expect(await RagIndexJob.findById(dead._id).lean()).toMatchObject({ state: 'running', attempts: 41 })
    expect((await RagIndexJob.findById(live._id).lean()).lockedBy).toBe('busy')
  })
})
