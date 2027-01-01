// @ts-check
// The relay: outbox events -> one delivery per subscribed endpoint -> a signed POST, with the AI job queue's habits
// (atomic claim, a lease a heartbeat renews, a reaper for dead workers). The order rule: for one endpoint, a later
// version of an aggregate is never sent while an earlier one is queued or running; a dead one stops blocking.
import { hostname } from 'node:os'

import { env } from '../config/index.js'
import { webhookLimits } from '../config/limits.js'
import OutboxEvent, { OUTBOX_TTL_DAYS } from '../models/OutboxEvent.js'
import WebhookDelivery from '../models/WebhookDelivery.js'
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { outboxRelayed } from '../telemetry/metrics.js'
import { contextFromTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import { claimNext } from './webhookClaimService.js'
import { DAY_MS, deliver, RELEASED } from './webhookDeliverService.js'

/** @typedef {import('../models/WebhookDelivery.js').WebhookDeliveryRecord} WebhookDeliveryRecord */
/** @typedef {import('mongoose').HydratedDocument<WebhookDeliveryRecord>} DeliveryDoc */
/** @typedef {{ error: (o: object, m: string) => void, warn: (o: object, m: string) => void }} Log */
/**
 * @typedef {object} RelayOptions
 * @property {number} [maxAttempts]
 * @property {number} [disableAfter]
 * @property {number} [backoffBaseMs]
 * @property {number} [timeoutMs]
 * @property {number} [leaseMs]
 * @property {boolean} [allowPrivate] Skip the SSRF guard (development and tests only).
 * @property {import('../utils/ssrf.js').Resolver} [resolve] Injected in tests.
 * @property {() => number} [random]
 * @property {() => Date} [clock]
 */

/** @returns {string} */
export const newRelayId = () => `${hostname()}:${process.pid}:relay`

/**
 * Turns unrelayed outbox events into deliveries, oldest first. Safe to run in several workers at once and to run twice
 * over one event: a delivery is unique on (event, endpoint), so the second insert is the same delivery.
 * @param {{ limit?: number, clock?: () => Date }} [options]
 * @returns {Promise<number>} Events relayed.
 */
export async function fanOut({ limit = 100, clock = () => new Date() } = {}) {
  const events = await OutboxEvent.find({ relayed: false }).sort({ createdAt: 1 }).limit(limit).lean()
  /** @type {Map<string, import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>[]>} */
  const byOrg = new Map()
  /** @type {Record<string, unknown>[]} */
  const deliveries = []
  for (const event of events) {
    await withSpan(
      'outbox.relay',
      { 'nimbus.org': orgLabel(event.orgId), 'nimbus.event_type': event.type },
      async () => {
        const key = String(event.orgId)
        if (!byOrg.has(key)) byOrg.set(key, await WebhookEndpoint.find({ orgId: event.orgId, active: true }))
        const targets = (byOrg.get(key) ?? []).filter((e) => e.events.includes('*') || e.events.includes(event.type))
        const body = JSON.stringify({
          id: String(event._id),
          type: event.type,
          createdAt: event.createdAt,
          orgId: String(event.orgId),
          aggregate: { type: event.aggregateType, id: String(event.aggregateId) },
          version: event.version,
          data: event.payload,
        })
        for (const t of targets) {
          deliveries.push({
            orgId: event.orgId,
            endpointId: t._id,
            eventId: event._id,
            eventType: event.type,
            aggregateId: event.aggregateId,
            version: event.version,
            body,
            traceparent: event.traceparent ?? undefined,
          })
        }
      },
      contextFromTraceparent(event.traceparent),
    )
  }
  // One insert and one update for the whole batch, not two journalled writes (about 4 ms each) per event. Nothing is
  // marked relayed until its deliveries exist, so a crash in between only repeats the (idempotent) insert.
  if (deliveries.length) {
    try {
      await WebhookDelivery.insertMany(deliveries, { ordered: false })
    } catch (err) {
      // A duplicate is a delivery that already exists: the idempotent consumer. Anything else is real.
      const errors = /** @type {{ writeErrors?: { code?: number }[], code?: number }} */ (err)
      const dupOnly = errors.writeErrors ? errors.writeErrors.every((w) => w.code === 11000) : errors.code === 11000
      if (!dupOnly) throw err
    }
  }
  if (events.length) {
    await OutboxEvent.updateMany(
      { _id: { $in: events.map((e) => e._id) }, relayed: false },
      { $set: { relayed: true, expireAt: new Date(clock().getTime() + OUTBOX_TTL_DAYS * DAY_MS) } },
    )
    outboxRelayed.inc(events.length)
  }
  return events.length
}

/**
 * A worker that died mid-delivery and was claimed `maxAttempts` times already: the delivery is dead, not retried forever.
 * @param {{ maxAttempts?: number, clock?: () => Date }} [options]
 * @returns {Promise<number>}
 */
export async function reapExpired({ maxAttempts = env.webhookMaxAttempts, clock = () => new Date() } = {}) {
  const now = clock()
  const { modifiedCount } = await WebhookDelivery.updateMany(
    { state: 'running', lockedUntil: { $lt: now }, attempts: { $gte: maxAttempts } },
    { $set: { state: 'dead', finishedAt: now, lastError: 'the worker stopped before it finished', ...RELEASED } },
  )
  return modifiedCount
}

/**
 * One pass for tests and the bench: fan out, then claim and deliver until nothing is due.
 * @param {{ workerId?: string, log?: Log } & RelayOptions} [options]
 * @returns {Promise<number>} Deliveries attempted.
 */
export async function drain({ workerId = newRelayId(), ...options } = {}) {
  let attempted = 0
  await reapExpired(options)
  await fanOut(options)
  for (;;) {
    const delivery = await claimNext(workerId, options)
    if (!delivery) return attempted
    await deliver(delivery, { workerId, ...options })
    attempted += 1
  }
}

/**
 * The deliveries a relay is sending now. Several at once, so one slow receiver does not stop the queue, and only a few for
 * one organisation, so a slow organisation cannot take every place (NX-08). The order rule is the claim's: a delivery in
 * flight is unfinished, so no later version of its record can be taken.
 * @param {{ concurrency: number, perOrg: number, onFree: () => void }} limits
 * @returns What is in flight: whether there is room, for whom there is none, and adding and waiting for deliveries.
 */
function inFlightSet({ concurrency, perOrg, onFree }) {
  /** @type {Map<Promise<void>, import('mongoose').Types.ObjectId>} */
  const sending = new Map()
  return {
    hasRoom: () => sending.size < concurrency,
    /** @returns {import('mongoose').Types.ObjectId[]} Organisations that may not be sent another one yet. */
    fullOrgs() {
      /** @type {Map<string, number>} */
      const counts = new Map()
      return [...sending.values()].filter((orgId) => {
        const n = (counts.get(String(orgId)) ?? 0) + 1
        counts.set(String(orgId), n)
        return n === perOrg
      })
    },
    /**
     * @param {import('mongoose').Types.ObjectId} orgId
     * @param {Promise<unknown>} delivery Its failure must already be handled.
     */
    add(orgId, delivery) {
      const tracked = delivery.then(() => {
        sending.delete(tracked)
        onFree()
      })
      sending.set(tracked, orgId)
    },
    drained: () => Promise.all(sending.keys()),
  }
}

/**
 * The relay loop of a worker process: reap, fan out, start deliveries while there is room; sleep `pollMs` when idle, or
 * until a delivery ends. stop() claims no more and resolves once every delivery in flight has finished.
 * @param {{ workerId?: string, pollMs?: number, log: Log, onBeat?: () => void, concurrency?: number, perOrg?: number }
 *   & RelayOptions} options
 * @returns {{ workerId: string, stop: () => Promise<void> }}
 */
export function startRelay({
  workerId = newRelayId(),
  pollMs = env.aiWorkerPollMs,
  log,
  onBeat,
  concurrency = webhookLimits.concurrency,
  perOrg = webhookLimits.perOrg,
  ...options
}) {
  let stopping = false
  let freed = false
  /** @type {(() => void) | undefined} */
  let wake
  const inFlight = inFlightSet({
    concurrency,
    perOrg,
    onFree: () => {
      freed = true
      wake?.()
    },
  })
  const fill = async () => {
    while (!stopping && inFlight.hasRoom()) {
      const delivery = await claimNext(workerId, { ...options, skipOrgs: inFlight.fullOrgs() })
      if (!delivery) return
      const sent = deliver(delivery, { workerId, log, ...options }).catch((err) =>
        log.error({ err, workerId }, 'webhook relay: delivery failed'),
      )
      inFlight.add(delivery.orgId, sent)
    }
  }
  const loop = (async () => {
    while (!stopping) {
      onBeat?.()
      freed = false
      try {
        await reapExpired(options)
        const relayed = await fanOut(options)
        await fill()
        if (relayed && inFlight.hasRoom()) continue
      } catch (err) {
        log.error({ err, workerId }, 'webhook relay: tick failed')
      }
      if (stopping) break
      if (freed) continue
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer
      await new Promise((resolveWait) => {
        wake = () => resolveWait(undefined)
        timer = setTimeout(wake, pollMs)
      })
      clearTimeout(timer)
    }
    await inFlight.drained()
  })()
  return {
    workerId,
    stop: async () => {
      stopping = true
      wake?.()
      await loop
    },
  }
}

export { claimNext } from './webhookClaimService.js'
export { backoffMs, deliver } from './webhookDeliverService.js'
