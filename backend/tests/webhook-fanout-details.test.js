// The fan-out and the claim below the relay loop, as behaviour: which events a pass takes and marks, what an insert error
// does, that one duplicate delivery does not stop the others, paging past 200 deliveries with one time, and the one-pass
// search for the head of a record (lease, due time, endpoint, record). Written for the survivors of the weekly runs
// 52091818158 and 52096555979 in webhookRelayService.js and webhookClaimService.js.
import mongoose from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import OutboxEvent from '../src/models/OutboxEvent.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { claimNext, fanOut, reapExpired } from '../src/services/webhookRelayService.js'
import { seedOrg } from './helpers.js'

const id = () => new mongoose.Types.ObjectId()
const at = (ms) => new Date(Date.UTC(2026, 0, 1) + ms)
const NOW = at(10_000_000)
const clock = () => NOW

beforeEach(() =>
  Promise.all([OutboxEvent.deleteMany({}), WebhookDelivery.deleteMany({}), WebhookEndpoint.deleteMany({})]),
)
afterEach(() => vi.restoreAllMocks())

const endpointFor = (org, over = {}) =>
  WebhookEndpoint.create({ orgId: org._id, url: 'https://93.184.216.34/h', events: ['*'], secrets: [], ...over })
let seq = 0
const eventFor = (org, over = {}) =>
  OutboxEvent.create({
    orgId: org._id,
    type: 'lead.created',
    aggregateType: 'lead',
    aggregateId: id(),
    version: 1,
    payload: { n: ++seq },
    createdAt: at(1000 * seq),
    ...over,
  })

describe('fanOut', () => {
  it('takes the oldest events up to the limit, marks only those relayed, and gives them an expiry', async () => {
    const { org } = await seedOrg('Fan batch')
    await endpointFor(org)
    const events = []
    for (let i = 0; i < 5; i++) events.push(await eventFor(org))
    expect(await fanOut({ limit: 3, clock })).toBe(3)
    const after = await OutboxEvent.find({}).sort({ createdAt: 1 }).lean()
    expect(after.map((e) => e.relayed)).toEqual([true, true, true, false, false])
    expect(after.slice(0, 3).every((e) => e.expireAt.getTime() === NOW.getTime() + 30 * 86_400_000)).toBe(true)
    expect(after.slice(3).every((e) => e.expireAt === undefined)).toBe(true)
    expect(await WebhookDelivery.countDocuments({})).toBe(3)
    expect(await fanOut({ limit: 3, clock })).toBe(2)
    expect(await fanOut({ limit: 3, clock })).toBe(0)
  })

  it('skips events already relayed, and makes deliveries only for active, subscribed endpoints of the same organisation', async () => {
    const mine = (await seedOrg('Fan scope')).org
    const other = (await seedOrg('Fan scope other')).org
    const subscribed = await endpointFor(mine, { events: ['lead.created'] })
    await endpointFor(mine, { events: ['deal.created'] })
    await endpointFor(mine, { events: ['*'], active: false })
    await endpointFor(other, { events: ['*'] })
    await eventFor(mine, { relayed: true })
    const event = await eventFor(mine, { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' })
    expect(await fanOut({ clock })).toBe(1)
    const rows = await WebhookDelivery.find({}).lean()
    expect(rows).toHaveLength(1)
    expect(String(rows[0].endpointId)).toBe(String(subscribed._id))
    expect(String(rows[0].eventId)).toBe(String(event._id))
    expect(rows[0].traceparent).toBe('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01')
    expect(JSON.parse(rows[0].body)).toMatchObject({
      id: String(event._id),
      type: 'lead.created',
      orgId: String(mine._id),
      version: 1,
    })
  })

  it('an insert error that is not a duplicate is thrown, and the events stay unrelayed', async () => {
    const { org } = await seedOrg('Fan error')
    await endpointFor(org)
    await eventFor(org)
    for (const failure of [
      Object.assign(new Error('disk full'), { code: 14 }),
      Object.assign(new Error('mixed'), { writeErrors: [{ code: 11000 }, { code: 121 }] }),
    ]) {
      vi.spyOn(WebhookDelivery, 'insertMany').mockRejectedValueOnce(failure)
      await expect(fanOut({ clock })).rejects.toThrow(failure.message)
      expect(await OutboxEvent.countDocuments({ relayed: true })).toBe(0)
    }
  })

  it('a duplicate delivery is the same delivery: the others in the batch are still made, and every event is relayed', async () => {
    const { org } = await seedOrg('Fan duplicate')
    const endpoint = await endpointFor(org)
    const first = await eventFor(org)
    const second = await eventFor(org)
    await WebhookDelivery.create({
      orgId: org._id,
      endpointId: endpoint._id,
      eventId: first._id,
      eventType: 'lead.created',
      aggregateId: first.aggregateId,
      version: 1,
      body: '{"kept":true}',
    })
    expect(await fanOut({ clock })).toBe(2)
    const rows = await WebhookDelivery.find({}).sort({ createdAt: 1 }).lean()
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => String(r.eventId) === String(first._id)).body).toBe('{"kept":true}')
    expect(rows.find((r) => String(r.eventId) === String(second._id))).toBeTruthy()
    expect(await OutboxEvent.countDocuments({ relayed: true })).toBe(2)
  })

  it('makes no insert for events nobody subscribed to, and still marks them relayed', async () => {
    const { org } = await seedOrg('Fan none')
    await eventFor(org)
    const insert = vi.spyOn(WebhookDelivery, 'insertMany')
    expect(await fanOut({ clock })).toBe(1)
    expect(insert).not.toHaveBeenCalled()
    expect(await OutboxEvent.countDocuments({ relayed: true })).toBe(1)
  })
})

describe('reapExpired', () => {
  it('ends a delivery whose last attempt lost its worker as dead, with the reason, and leaves a live lease and one with attempts left', async () => {
    const base = {
      orgId: id(),
      endpointId: id(),
      eventType: 'lead.created',
      version: 1,
      body: '{}',
      state: 'running',
      lockedBy: 'gone',
    }
    const [dead, live, retry] = await WebhookDelivery.insertMany([
      { ...base, eventId: id(), aggregateId: id(), attempts: 6, lockedUntil: at(1) },
      { ...base, eventId: id(), aggregateId: id(), attempts: 6, lockedUntil: at(99_000_000) },
      { ...base, eventId: id(), aggregateId: id(), attempts: 2, lockedUntil: at(1) },
    ])
    expect(await reapExpired({ maxAttempts: 6, clock })).toBe(1)
    expect(await WebhookDelivery.findById(dead._id).lean()).toMatchObject({
      state: 'dead',
      lastError: 'the worker stopped before it finished',
      lockedBy: null,
    })
    expect((await WebhookDelivery.findById(live._id).lean()).state).toBe('running')
    expect((await WebhookDelivery.findById(retry._id).lean()).state).toBe('running')
  })
})

const row = (over) => ({
  orgId: id(),
  endpointId: id(),
  eventId: id(),
  eventType: 'lead.updated',
  aggregateId: id(),
  version: 1,
  body: '{}',
  ...over,
})

describe('claimNext', () => {
  it('moves on to the next candidate when the first is taken by someone else in between', async () => {
    const a = await WebhookDelivery.create(row({ nextAttemptAt: at(1000) }))
    const b = await WebhookDelivery.create(row({ nextAttemptAt: at(2000) }))
    const real = WebhookDelivery.findOneAndUpdate.bind(WebhookDelivery)
    vi.spyOn(WebhookDelivery, 'findOneAndUpdate').mockImplementationOnce(() => Promise.resolve(null))
    const claimed = await claimNext('w1', { clock })
    expect(String(claimed._id)).toBe(String(b._id))
    expect((await WebhookDelivery.findById(a._id)).state).toBe('queued')
    expect(real).toBeTypeOf('function')
  })

  it('past 200 deliveries with the same time, every one is looked at once: none repeated, none skipped', async () => {
    const same = at(5000)
    const docs = Array.from({ length: 450 }, () => row({ nextAttemptAt: same }))
    // Each of them is held by a running delivery of an earlier version, except the last one, so the walk must see them all.
    const holds = docs.slice(0, 449).map((d) => ({
      ...d,
      _id: id(),
      eventId: id(),
      version: 0,
      state: 'running',
      lockedUntil: at(99_000_000),
      nextAttemptAt: at(99_000_000),
    }))
    const free = docs[449]
    await WebhookDelivery.insertMany([...holds, ...docs])
    const seen = []
    const real = WebhookDelivery.find.bind(WebhookDelivery)
    vi.spyOn(WebhookDelivery, 'find').mockImplementation((...args) => {
      const query = real(...args)
      const exec = query.exec.bind(query)
      query.exec = async () => {
        const rows = await exec()
        if (args[0]?.state === 'queued') seen.push(...rows.map((r) => String(r._id)))
        return rows
      }
      return query
    })
    const claimed = await claimNext('w1', { clock })
    expect(String(claimed.eventId)).toBe(String(free.eventId))
    expect(new Set(seen).size, 'no repeats').toBe(seen.length)
  })

  describe('the one-pass search for the head of a record (after three pages with nothing free)', () => {
    const heldPages = async (n) => {
      const docs = []
      for (let i = 0; i < n; i++) {
        const shared = { orgId: id(), endpointId: id(), aggregateId: id() }
        docs.push(row({ ...shared, state: 'running', lockedUntil: at(99_000_000), nextAttemptAt: at(99_000_000) }))
        docs.push(row({ ...shared, version: 2, nextAttemptAt: at(1000 + i) }))
      }
      await WebhookDelivery.insertMany(docs)
    }

    it('does not take a delivery that is not due, one whose record has an earlier version running, or one of a record on another endpoint', async () => {
      await heldPages(700)
      const aggregateId = id()
      const endpointA = id()
      await WebhookDelivery.create(
        row({ endpointId: endpointA, aggregateId, version: 1, nextAttemptAt: at(99_000_000) }),
      ) // not due
      await WebhookDelivery.create(row({ endpointId: endpointA, aggregateId, version: 2, nextAttemptAt: at(2000) })) // held by version 1
      const sameRecordOtherEndpoint = await WebhookDelivery.create(
        row({ endpointId: id(), aggregateId, version: 2, nextAttemptAt: at(3000) }),
      )
      const claimed = await claimNext('w1', { clock })
      expect(String(claimed._id), 'the same record on another endpoint is its own record').toBe(
        String(sameRecordOtherEndpoint._id),
      )
      expect(await claimNext('w2', { clock })).toBeNull()
    })

    it('takes over a delivery whose lease ran out and leaves one whose lease is live', async () => {
      await heldPages(700)
      const lapsed = await WebhookDelivery.create(
        row({ state: 'running', lockedBy: 'gone', lockedUntil: at(5000), attempts: 1, nextAttemptAt: at(1) }),
      )
      await WebhookDelivery.create(
        row({ state: 'running', lockedBy: 'busy', lockedUntil: at(99_000_000), attempts: 1, nextAttemptAt: at(1) }),
      )
      const claimed = await claimNext('w1', { clock })
      expect(String(claimed._id)).toBe(String(lapsed._id))
      expect(claimed).toMatchObject({ state: 'running', lockedBy: 'w1', attempts: 2 })
      expect(await claimNext('w2', { clock })).toBeNull()
    })

    it('takes the oldest due head first', async () => {
      await heldPages(700)
      const young = await WebhookDelivery.create(row({ nextAttemptAt: at(9_000_000) }))
      const old = await WebhookDelivery.create(row({ nextAttemptAt: at(8_000_000) }))
      expect(String((await claimNext('w1', { clock }))._id)).toBe(String(old._id))
      expect(String((await claimNext('w2', { clock }))._id)).toBe(String(young._id))
    })

    it('after a lost race on the first head it takes the next one', async () => {
      await heldPages(700)
      await WebhookDelivery.create(row({ nextAttemptAt: at(8_000_000) }))
      const second = await WebhookDelivery.create(row({ nextAttemptAt: at(9_000_000) }))
      vi.spyOn(WebhookDelivery, 'findOneAndUpdate').mockImplementationOnce(() => Promise.resolve(null))
      // The first three pages hold no free delivery; each page's claim attempts go through findOneAndUpdate only for free ones.
      const claimed = await claimNext('w1', { clock })
      expect(claimed).not.toBeNull()
      expect([String(second._id)]).toContain(String(claimed._id))
    })
  })
})
