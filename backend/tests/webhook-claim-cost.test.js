// What one claim costs when many due deliveries are held back by an earlier version of their record: a bounded number of
// database round trips (a count, not a time, so it cannot flake), and the time written to MEASURE_FILE for the record.
import { appendFileSync } from 'node:fs'

import mongoose from 'mongoose'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import WebhookDelivery from '../src/models/WebhookDelivery.js'
import { claimNext } from '../src/services/webhookRelayService.js'

const id = () => new mongoose.Types.ObjectId()
const at = (ms) => new Date(Date.UTC(2026, 0, 1) + ms)
const NOW = at(10_000_000)
const clock = () => NOW
const base = (over) => ({
  orgId: id(),
  endpointId: id(),
  eventId: id(),
  eventType: 'lead.updated',
  aggregateId: id(),
  version: 1,
  body: '{}',
  ...over,
})

/** `held` records whose version 1 is running (live lease) and whose due version 2 is older than the one ready delivery. */
async function seed(held) {
  const docs = []
  for (let i = 0; i < held; i++) {
    const shared = { orgId: id(), endpointId: id(), aggregateId: id() }
    docs.push(base({ ...shared, state: 'running', lockedUntil: at(20_000_000), nextAttemptAt: at(20_000_000) }))
    docs.push(base({ ...shared, version: 2, nextAttemptAt: at(1000 + i) }))
  }
  const ready = base({ nextAttemptAt: at(9_000_000) })
  docs.push(ready)
  await WebhookDelivery.insertMany(docs)
  return ready.eventId
}

// The ordering and claim indexes are what production has; a collection scan would measure the test database, not the claim.
beforeAll(() => WebhookDelivery.syncIndexes())

let ops = []
beforeEach(async () => {
  await WebhookDelivery.deleteMany({})
  ops = []
  mongoose.set('debug', (collection, method) => {
    if (method !== 'createIndex') ops.push(`${collection}.${method}`)
  })
})
afterEach(() => mongoose.set('debug', false))

describe('claimNext with held deliveries ahead of a ready one', () => {
  it.each([25, 500, 2000])(
    '%i held: finds the ready one in a bounded number of queries',
    async (held) => {
      const readyEvent = await seed(held)
      ops = []
      const t = performance.now()
      const claimed = await claimNext('w1', { clock })
      const ms = performance.now() - t
      expect(String(claimed?.eventId)).toBe(String(readyEvent))
      const queries = ops.length
      if (process.env.MEASURE_FILE)
        appendFileSync(process.env.MEASURE_FILE, `held=${held} queries=${queries} ms=${ms.toFixed(0)}\n`)
      // The expired leases, three pages of two queries (the page and its held check), the one pass for the head of a record, and
      // the claim: at most 12 however many are held (before: one query per due delivery).
      expect(queries).toBeLessThanOrEqual(12)
    },
    60_000,
  )
})
