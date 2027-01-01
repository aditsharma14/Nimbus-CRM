// The relay's claim does not stop at the first 25 due deliveries: any number held back by an earlier version of the same
// record must not keep another organisation's ready delivery waiting (CRM-1). The order rule and the single claim stay.
import mongoose from 'mongoose'
import { beforeEach, describe, expect, it } from 'vitest'

import WebhookDelivery from '../src/models/WebhookDelivery.js'
import { claimNext } from '../src/services/webhookRelayService.js'

const id = () => new mongoose.Types.ObjectId()
const at = (ms) => new Date(Date.UTC(2026, 0, 1) + ms)
const NOW = at(10_000_000)
const clock = () => NOW

/** A delivery with every required field; `at` is when it is due. */
const make = (over) =>
  WebhookDelivery.create({
    orgId: id(),
    endpointId: id(),
    eventId: id(),
    eventType: 'lead.updated',
    aggregateId: id(),
    version: 1,
    body: '{}',
    ...over,
  })

/** Version 1 is running with a live lease, version 2 is due: so version 2 is held, and it is the older one in the queue. */
async function heldPair(dueAt) {
  const endpointId = id()
  const aggregateId = id()
  const orgId = id()
  await make({
    orgId,
    endpointId,
    aggregateId,
    version: 1,
    state: 'running',
    lockedUntil: at(20_000_000),
    nextAttemptAt: at(20_000_000),
  })
  return make({ orgId, endpointId, aggregateId, version: 2, nextAttemptAt: dueAt })
}

beforeEach(() => WebhookDelivery.deleteMany({}))

describe('claimNext with many held deliveries (CRM-1)', () => {
  it('finds a ready delivery of another organisation behind more than 25 held ones', async () => {
    for (let i = 0; i < 40; i++) await heldPair(at(1000 + i))
    const ready = await make({ nextAttemptAt: at(5000) })
    const claimed = await claimNext('w1', { clock })
    expect(String(claimed?._id)).toBe(String(ready._id))
    expect(claimed.state).toBe('running')
    expect(claimed.attempts).toBe(1)
  })

  it('never hands one delivery to two workers, and returns nothing when everything due is held', async () => {
    for (let i = 0; i < 30; i++) await heldPair(at(1000 + i))
    const a = await make({ nextAttemptAt: at(5000) })
    const b = await make({ nextAttemptAt: at(5001) })
    const claims = await Promise.all([
      claimNext('w1', { clock }),
      claimNext('w2', { clock }),
      claimNext('w3', { clock }),
    ])
    const got = claims.filter(Boolean).map((c) => String(c._id))
    expect(got.sort()).toEqual([String(a._id), String(b._id)].sort())
    expect(await claimNext('w4', { clock })).toBeNull()
  })

  it('keeps the order of one record: a later version waits for the earlier one even when the earlier is claimed after a long scan', async () => {
    for (let i = 0; i < 30; i++) await heldPair(at(1000 + i))
    const endpointId = id()
    const aggregateId = id()
    const v1 = await make({ endpointId, aggregateId, version: 1, nextAttemptAt: at(6000) })
    await make({ endpointId, aggregateId, version: 2, nextAttemptAt: at(5000) })
    const first = await claimNext('w1', { clock })
    expect(String(first._id)).toBe(String(v1._id))
    expect(await claimNext('w2', { clock }), 'version 2 waits while version 1 runs').toBeNull()
  })
})

describe('claimNext past the first pages (more than 600 held ahead)', () => {
  async function manyHeld(n) {
    const docs = []
    for (let i = 0; i < n; i++) {
      const shared = { orgId: id(), endpointId: id(), aggregateId: id() }
      const base = { eventType: 'lead.updated', body: '{}', ...shared }
      docs.push({
        ...base,
        eventId: id(),
        version: 1,
        state: 'running',
        lockedUntil: at(20_000_000),
        nextAttemptAt: at(20_000_000),
      })
      docs.push({ ...base, eventId: id(), version: 2, nextAttemptAt: at(1000 + i) })
    }
    await WebhookDelivery.insertMany(docs)
  }

  it('two workers at once get two different ready deliveries, a third gets nothing, and none is a held one', async () => {
    await manyHeld(700)
    const a = await make({ nextAttemptAt: at(9_000_000) })
    const b = await make({ nextAttemptAt: at(9_000_001) })
    const claims = await Promise.all([
      claimNext('w1', { clock }),
      claimNext('w2', { clock }),
      claimNext('w3', { clock }),
    ])
    expect(
      claims
        .filter(Boolean)
        .map((c) => String(c._id))
        .sort(),
    ).toEqual([String(a._id), String(b._id)].sort())
    expect(await claimNext('w4', { clock })).toBeNull()
    expect(await WebhookDelivery.countDocuments({ version: 2, state: 'running' })).toBe(0)
  })

  it('keeps the order of a record: its version 1 first although version 2 is older, then version 2 only after version 1 is done', async () => {
    await manyHeld(700)
    const endpointId = id()
    const aggregateId = id()
    const v1 = await make({ endpointId, aggregateId, version: 1, nextAttemptAt: at(9_000_100) })
    const v2 = await make({ endpointId, aggregateId, version: 2, nextAttemptAt: at(2_000_000) })
    const first = await claimNext('w1', { clock })
    expect(String(first._id)).toBe(String(v1._id))
    expect(await claimNext('w2', { clock })).toBeNull()
    await WebhookDelivery.updateOne({ _id: v1._id }, { state: 'done' })
    expect(String((await claimNext('w2', { clock }))._id)).toBe(String(v2._id))
  })
})
