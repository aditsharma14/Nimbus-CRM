// A worker on a brand-new database: the claim names an index, so the worker must have it built before it claims.
import mongoose from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import AiJob from '../src/models/AiJob.js'
import { drain, startWorker } from '../src/services/aiJobService.js'

const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
const claimIndex = async () =>
  (await AiJob.collection.indexes()).some((i) => i.name === 'state_1_createdAt_1_lockedUntil_1')

describe('an empty database', () => {
  it('a starting worker builds its claim index before it claims, and no tick fails', async () => {
    await AiJob.init()
    await mongoose.connection.dropDatabase()
    const log = quiet()
    const onBeat = vi.fn()
    const worker = startWorker({ log, onBeat, pollMs: 20 })
    await vi.waitFor(() => expect(onBeat.mock.calls.length).toBeGreaterThan(3), { timeout: 10_000 })
    await worker.stop()
    expect(log.error).not.toHaveBeenCalled()
    expect(await claimIndex()).toBe(true)
  })

  it('so does drain, which the tests and the queue bench use', async () => {
    await mongoose.connection.dropDatabase()
    await expect(drain({ log: quiet() })).resolves.toBe(0)
    expect(await claimIndex()).toBe(true)
  })
})
