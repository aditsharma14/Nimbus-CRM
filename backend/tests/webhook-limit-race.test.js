// Parallel creates never take an organisation past MAX_ENDPOINTS_PER_ORG (CRM-7): the count is read inside the creating
// transaction, after a write to the organisation that two transactions cannot both make, so the second one waits for the
// first and then counts it. Another organisation's creates do not wait for it.
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import WebhookEndpoint, { MAX_ENDPOINTS_PER_ORG } from '../src/models/WebhookEndpoint.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1/integrations/webhooks'
const GOOD = 'https://93.184.216.34/hooks/nimbus'
const create = (c, role = 'owner') =>
  request(app)
    .post(api)
    .set(bearer(c.tokens[role]))
    .send({ url: GOOD, events: ['lead.created'] })
const fill = (c, n) =>
  WebhookEndpoint.insertMany(
    Array.from({ length: n }, () => ({ orgId: c.org._id, url: GOOD, events: ['*'], secrets: [] })),
  )

let ctx
let other
beforeEach(async () => {
  await WebhookEndpoint.deleteMany({})
  ctx = await seedOrg('Limit race')
  other = await seedOrg('Limit race other')
})

describe('the endpoint limit under parallel creates (CRM-7)', () => {
  it('ten creates at once with room for two give exactly two endpoints and eight LIMIT_REACHED', async () => {
    await fill(ctx, MAX_ENDPOINTS_PER_ORG - 2)
    const roles = ['owner', 'admin', 'owner', 'admin', 'owner', 'admin', 'owner', 'admin', 'owner', 'admin']
    const results = await Promise.all(roles.map((role) => create(ctx, role)))
    const statuses = results.map((r) => r.status).sort()
    expect(statuses).toEqual([201, 201, 409, 409, 409, 409, 409, 409, 409, 409])
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.error.code).toBe('LIMIT_REACHED')
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id })).toBe(MAX_ENDPOINTS_PER_ORG)
  })

  it('from empty, thirty creates at once end at exactly the limit', async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => create(ctx)))
    expect(results.filter((r) => r.status === 201)).toHaveLength(MAX_ENDPOINTS_PER_ORG)
    expect(results.filter((r) => r.status === 409)).toHaveLength(30 - MAX_ENDPOINTS_PER_ORG)
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id })).toBe(MAX_ENDPOINTS_PER_ORG)
  })

  it("another organisation's endpoints are neither counted nor held up", async () => {
    await fill(other, MAX_ENDPOINTS_PER_ORG)
    await fill(ctx, MAX_ENDPOINTS_PER_ORG - 1)
    const [mine, theirs] = await Promise.all([create(ctx), create(other)])
    expect(mine.status).toBe(201)
    expect(theirs.status).toBe(409)
    expect(await WebhookEndpoint.countDocuments({ orgId: other.org._id })).toBe(MAX_ENDPOINTS_PER_ORG)
  })
})
