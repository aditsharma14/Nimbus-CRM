// One organisation whose receiver is slow must not delay the others (NX-08): a relay sends several deliveries at once,
// only a couple of them for one organisation, and still in order for each record.
import http from 'node:http'

import mongoose from 'mongoose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { startRelay } from '../src/services/webhookRelayService.js'
import { newSecret, seal } from '../src/utils/webhookCrypto.js'

const id = () => new mongoose.Types.ObjectId()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, ms = 10_000) => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await wait(20)
  }
}

/** How long each path takes to answer, and what was seen. */
let delays
let seen
let open
let peak
let server
let url
let relay

/** The wait before this request is answered: the path's own, or none. */
function delayFor(path, body) {
  const delay = delays.get(path)
  return typeof delay === 'function' ? delay(body) : 0
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const path = req.url
      seen.push({ path, at: Date.now(), body })
      open[path] = (open[path] ?? 0) + 1
      peak[path] = Math.max(peak[path] ?? 0, open[path])
      setTimeout(
        () => {
          open[path] -= 1
          res.writeHead(200).end('ok')
        },
        delayFor(path, body),
      )
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${server.address().port}`
  await WebhookDelivery.syncIndexes()
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(async () => {
  await Promise.all([WebhookDelivery.deleteMany({}), WebhookEndpoint.deleteMany({})])
  delays = new Map()
  seen = []
  open = {}
  peak = {}
})
afterEach(async () => {
  await relay?.stop()
  relay = undefined
})

async function tenant(path) {
  const orgId = id()
  const endpoint = await WebhookEndpoint.create({
    orgId,
    url: `${url}${path}`,
    events: ['*'],
    secrets: [seal(newSecret(), env.webhookKey)],
    secretHint: 'abcd',
  })
  return { orgId, endpointId: endpoint._id }
}
const queue = ({ orgId, endpointId }, over = {}) =>
  WebhookDelivery.create({
    orgId,
    endpointId,
    eventId: id(),
    eventType: 'lead.updated',
    aggregateId: id(),
    version: 1,
    body: '{}',
    ...over,
  })
const start = () =>
  startRelay({ pollMs: 20, log: { error: vi.fn(), warn: vi.fn() }, allowPrivate: true, timeoutMs: 5000 })
const to = (path) => seen.filter((r) => r.path === path)

describe('a relay with one slow organisation', () => {
  it("sends another organisation's event within 2 s, and never more than 2 at once for the slow one", async () => {
    const [a, b] = [await tenant('/a'), await tenant('/b')]
    delays.set('/a', () => 1500)
    for (let i = 0; i < 20; i += 1) await queue(a, { nextAttemptAt: new Date(Date.now() - 60_000 + i) })
    await queue(b)
    const started = Date.now()
    relay = start()
    await until(() => to('/b').length === 1, 20_000)
    expect(to('/b')[0].at - started).toBeLessThan(2000)
    await wait(1800)
    expect(peak['/a']).toBe(2)
  }, 30_000)

  it('keeps the order of versions for each record while sending many at once', async () => {
    const tenants = [await tenant('/a'), await tenant('/b'), await tenant('/c'), await tenant('/d')]
    const records = tenants.flatMap((t) => [0, 1, 2].map(() => ({ t, aggregateId: id() })))
    // Later versions would overtake earlier ones if they were ever sent together: the first is the slowest.
    for (const path of ['/a', '/b', '/c', '/d']) delays.set(path, (body) => (6 - JSON.parse(body).version) * 20)
    for (const { t, aggregateId } of records)
      for (let version = 1; version <= 5; version += 1)
        await queue(t, { aggregateId, version, body: JSON.stringify({ record: String(aggregateId), version }) })
    relay = start()
    await until(async () => (await WebhookDelivery.countDocuments({ state: 'done' })) === 60, 30_000)
    for (const { aggregateId } of records) {
      const versions = seen
        .map((r) => JSON.parse(r.body))
        .filter((b) => b.record === String(aggregateId))
        .map((b) => b.version)
      expect(versions).toEqual([1, 2, 3, 4, 5])
    }
  }, 60_000)

  it('stop() waits for every delivery in flight and claims no more', async () => {
    const tenants = [await tenant('/a'), await tenant('/b'), await tenant('/c')]
    for (const path of ['/a', '/b', '/c']) delays.set(path, () => 800)
    for (const t of tenants) for (let i = 0; i < 4; i += 1) await queue(t)
    relay = start()
    await until(() => seen.length === 6)
    await relay.stop()
    relay = undefined
    const states = await WebhookDelivery.find({}).lean()
    expect(states.filter((d) => d.state === 'running')).toHaveLength(0)
    expect(states.filter((d) => d.state === 'done')).toHaveLength(6)
    expect(seen).toHaveLength(6)
  }, 30_000)
})
