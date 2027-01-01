// What the webhook endpoint service does below the routes, as behaviour: what the view shows, which URLs it accepts, whose
// names it looks up, what a write leaves when it fails, what a delete takes with it and what it leaves, and that every
// write refuses an actor who lost the role since the request began. Written for the survivors of the weekly runs
// 52091818158 and 52096555979 in webhookService.js.
import mongoose from 'mongoose'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint, { MAX_ENDPOINTS_PER_ORG } from '../src/models/WebhookEndpoint.js'
import { create, list, publicView, remove, rotateSecret, update } from '../src/services/webhookService.js'
import { seedOrg } from './helpers.js'

const GOOD = 'https://93.184.216.34/hooks/nimbus'
const was = { allowPrivate: env.webhookAllowPrivate, nodeEnv: env.nodeEnv }
const actorOf = (ctx, role = 'owner') => ({ id: String(ctx.users[role]._id), orgId: String(ctx.org._id), role })
const input = (over = {}) => ({ url: GOOD, events: ['lead.created'], ...over })
const oid = () => new mongoose.Types.ObjectId()

afterEach(() => {
  Object.assign(env, { webhookAllowPrivate: was.allowPrivate, nodeEnv: was.nodeEnv })
  vi.restoreAllMocks()
})

function failAfterAudit() {
  const real = ActivityLog.create.bind(ActivityLog)
  return vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
    await real(...args)
    throw new Error('boom after the audit entry')
  })
}
const auditMessages = async (ctx, action) =>
  (await ActivityLog.find({ orgId: ctx.org._id, action }).sort({ createdAt: 1 }).lean()).map((e) => e.message)

describe('publicView', () => {
  const base = {
    _id: 'e1',
    url: GOOD,
    description: '',
    events: ['*'],
    active: true,
    secretHint: 'abcd',
    consecutiveFailures: 0,
  }
  const soon = new Date('2030-01-01T00:00:00Z')

  it('shows the end of the previous secret only for a secret after the first one that has one', () => {
    expect(
      publicView({ ...base, secrets: [{ expiresAt: soon }, { expiresAt: null }] }).previousSecretExpiresAt,
    ).toBeNull()
    expect(publicView({ ...base, secrets: [{ expiresAt: null }, { expiresAt: soon }] }).previousSecretExpiresAt).toBe(
      soon,
    )
    expect(
      publicView({ ...base, secrets: [{ expiresAt: null }, { expiresAt: null }] }).previousSecretExpiresAt,
    ).toBeNull()
    expect(publicView({ ...base, secrets: [{ expiresAt: null }] }).previousSecretExpiresAt).toBeNull()
  })

  it('names the creator when known, null when the member is gone, and null when there was none', () => {
    const secrets = [{ expiresAt: null }]
    expect(publicView({ ...base, secrets, createdBy: 'u1' }, new Map([['u1', 'Ana']])).createdBy).toEqual({
      id: 'u1',
      name: 'Ana',
    })
    expect(publicView({ ...base, secrets, createdBy: 'u2' }, new Map()).createdBy).toEqual({ id: 'u2', name: null })
    expect(publicView({ ...base, secrets, createdBy: null }).createdBy).toBeNull()
  })
})

describe('the URL check', () => {
  it('accepts a private address only while WEBHOOK_ALLOW_PRIVATE is on', async () => {
    const ctx = await seedOrg('Url private')
    env.webhookAllowPrivate = false
    await expect(create(actorOf(ctx), input({ url: 'http://127.0.0.1:9/h' }))).rejects.toMatchObject({ status: 400 })
    env.webhookAllowPrivate = true
    expect(await create(actorOf(ctx), input({ url: 'http://127.0.0.1:9/h' }))).toMatchObject({
      url: 'http://127.0.0.1:9/h',
    })
  })

  it('wants https in production and accepts http elsewhere', async () => {
    const ctx = await seedOrg('Url production')
    env.nodeEnv = 'production'
    await expect(create(actorOf(ctx), input({ url: 'http://93.184.216.34/h' }))).rejects.toMatchObject({ status: 400 })
    env.nodeEnv = 'test'
    expect(await create(actorOf(ctx), input({ url: 'http://93.184.216.34/h' }))).toMatchObject({
      url: 'http://93.184.216.34/h',
    })
  })

  it('is applied to a changed URL on update too, and not to an update that leaves the URL alone', async () => {
    const ctx = await seedOrg('Url update')
    const made = await create(actorOf(ctx), input())
    env.webhookAllowPrivate = false
    await expect(update(actorOf(ctx), String(made._id), { url: 'http://127.0.0.1:9/h' })).rejects.toMatchObject({
      status: 400,
    })
    expect((await update(actorOf(ctx), String(made._id), { description: 'only this' })).description).toBe('only this')
  })
})

describe('list', () => {
  it('goes oldest first and names creators of this organisation only', async () => {
    const ctx = await seedOrg('List names')
    const other = await seedOrg('List names other')
    const first = await WebhookEndpoint.create({
      orgId: ctx.org._id,
      url: GOOD,
      events: ['*'],
      secrets: [],
      createdBy: ctx.users.owner._id,
      createdAt: new Date(1000),
    })
    const second = await WebhookEndpoint.create({
      orgId: ctx.org._id,
      url: GOOD,
      events: ['*'],
      secrets: [],
      createdBy: other.users.owner._id,
      createdAt: new Date(2000),
    })
    const third = await WebhookEndpoint.create({
      orgId: ctx.org._id,
      url: GOOD,
      events: ['*'],
      secrets: [],
      createdAt: new Date(500),
    })
    const rows = await list(actorOf(ctx))
    expect(rows.map((r) => String(r._id))).toEqual([String(third._id), String(first._id), String(second._id)])
    expect(rows[1].createdBy).toEqual({ id: String(ctx.users.owner._id), name: ctx.users.owner.name })
    expect(rows[2].createdBy, "another organisation's member is not named").toEqual({
      id: String(other.users.owner._id),
      name: null,
    })
    expect(rows[0].createdBy).toBeNull()
  })

  it('does not look anyone up when no endpoint has a creator', async () => {
    const ctx = await seedOrg('List none')
    await WebhookEndpoint.create({ orgId: ctx.org._id, url: GOOD, events: ['*'], secrets: [] })
    const find = vi.spyOn(User, 'find')
    expect(await list(actorOf(ctx))).toHaveLength(1)
    expect(find).not.toHaveBeenCalled()
  })

  it("lists only this organisation's endpoints", async () => {
    const ctx = await seedOrg('List mine')
    const other = await seedOrg('List theirs')
    await WebhookEndpoint.create({ orgId: other.org._id, url: GOOD, events: ['*'], secrets: [] })
    expect(await list(actorOf(ctx))).toHaveLength(0)
  })
})

describe('create', () => {
  it('stores an empty description when none is given and keeps one that is, and only the sealed secret', async () => {
    const ctx = await seedOrg('Create fields')
    const plain = await create(actorOf(ctx), input())
    const described = await create(actorOf(ctx), input({ description: 'Billing hook' }))
    expect(plain.description).toBe('')
    expect(described.description).toBe('Billing hook')
    const stored = await WebhookEndpoint.findById(described._id).lean()
    expect(JSON.stringify(stored)).not.toContain(described.secret)
    expect(described.secretHint).toBe(described.secret.slice(-4))
  })

  it('says the limit in words', async () => {
    const ctx = await seedOrg('Create limit words')
    await WebhookEndpoint.insertMany(
      Array.from({ length: MAX_ENDPOINTS_PER_ORG }, () => ({
        orgId: ctx.org._id,
        url: GOOD,
        events: ['*'],
        secrets: [],
      })),
    )
    await expect(create(actorOf(ctx), input())).rejects.toMatchObject({
      status: 409,
      code: 'LIMIT_REACHED',
      message: `An organization can have at most ${MAX_ENDPOINTS_PER_ORG} webhook endpoints.`,
    })
  })

  it("writes to this organisation's row only, and does not touch its updatedAt", async () => {
    const ctx = await seedOrg('Create row')
    const bystander = await seedOrg('Create row bystander')
    const before = (await Organization.findById(ctx.org._id).lean()).updatedAt
    await new Promise((resolve) => setTimeout(resolve, 15))
    await create(actorOf(ctx), input())
    const seqOf = async (id) => (await Organization.findById(id).select('+webhookCreateSeq').lean()).webhookCreateSeq
    expect(await seqOf(ctx.org._id)).toBe(1)
    expect(await seqOf(bystander.org._id)).toBe(0)
    expect((await Organization.findById(ctx.org._id).lean()).updatedAt.getTime()).toBe(before.getTime())
  })

  it('a failure after its audit entry leaves no endpoint', async () => {
    const ctx = await seedOrg('Create undo')
    failAfterAudit()
    await expect(create(actorOf(ctx), input())).rejects.toThrow('boom')
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })
})

describe('update', () => {
  it('clears a description with an empty one, and a switch on resets the failure count while a switch off keeps it', async () => {
    const ctx = await seedOrg('Update fields')
    const made = await create(actorOf(ctx), input({ description: 'old' }))
    await WebhookEndpoint.updateOne(
      { _id: made._id },
      { consecutiveFailures: 4, disabledAt: new Date(), disabledReason: 'too many failures' },
    )
    expect((await update(actorOf(ctx), String(made._id), { description: '' })).description).toBe('')
    expect((await WebhookEndpoint.findById(made._id)).consecutiveFailures).toBe(4)
    const off = await update(actorOf(ctx), String(made._id), { active: false })
    expect(off).toMatchObject({ active: false, consecutiveFailures: 4, disabledReason: 'too many failures' })
    const on = await update(actorOf(ctx), String(made._id), { active: true })
    expect(on).toMatchObject({ active: true, consecutiveFailures: 0, disabledAt: null, disabledReason: null })
  })

  it('changes events when given and keeps them when not', async () => {
    const ctx = await seedOrg('Update events')
    const made = await create(actorOf(ctx), input())
    expect((await update(actorOf(ctx), String(made._id), { description: 'x' })).events).toEqual(['lead.created'])
    expect((await update(actorOf(ctx), String(made._id), { events: ['deal.created'] })).events).toEqual([
      'deal.created',
    ])
  })

  it('a failure after its audit entry leaves the endpoint as it was', async () => {
    const ctx = await seedOrg('Update undo')
    const made = await create(actorOf(ctx), input({ description: 'kept' }))
    failAfterAudit()
    await expect(update(actorOf(ctx), String(made._id), { description: 'lost' })).rejects.toThrow('boom')
    expect((await WebhookEndpoint.findById(made._id)).description).toBe('kept')
  })
})

describe('remove', () => {
  it("takes this endpoint's deliveries with it and leaves other endpoints' and other organisations' alone", async () => {
    const ctx = await seedOrg('Remove scope')
    const other = await seedOrg('Remove scope other')
    const mine = await create(actorOf(ctx), input())
    const sibling = await create(actorOf(ctx), input())
    const foreign = await create(actorOf(other), input())
    const delivery = (org, endpoint) => ({
      orgId: org.org._id,
      endpointId: endpoint._id,
      eventId: oid(),
      eventType: 'lead.created',
      aggregateId: oid(),
      version: 1,
      body: '{}',
    })
    await WebhookDelivery.insertMany([
      delivery(ctx, mine),
      delivery(ctx, mine),
      delivery(ctx, sibling),
      delivery(other, foreign),
    ])
    await remove(actorOf(ctx), String(mine._id))
    expect(await WebhookDelivery.countDocuments({ endpointId: mine._id })).toBe(0)
    expect(await WebhookDelivery.countDocuments({ endpointId: sibling._id })).toBe(1)
    expect(await WebhookDelivery.countDocuments({ endpointId: foreign._id })).toBe(1)
    expect(await WebhookEndpoint.countDocuments({ _id: { $in: [sibling._id, foreign._id] } })).toBe(2)
  })

  it('writes how many deliveries went, in the singular and the plural', async () => {
    const ctx = await seedOrg('Remove words')
    const withDeliveries = async (n) => {
      const made = await create(actorOf(ctx), input())
      await WebhookDelivery.insertMany(
        Array.from({ length: n }, () => ({
          orgId: ctx.org._id,
          endpointId: made._id,
          eventId: oid(),
          eventType: 'lead.created',
          aggregateId: oid(),
          version: 1,
          body: '{}',
        })),
      )
      return made
    }
    for (const n of [0, 1, 2]) await remove(actorOf(ctx), String((await withDeliveries(n))._id))
    expect(await auditMessages(ctx, 'webhook_delete')).toEqual([
      'Deleted webhook endpoint 93.184.216.34 (0 deliveries removed with it)',
      'Deleted webhook endpoint 93.184.216.34 (1 delivery removed with it)',
      'Deleted webhook endpoint 93.184.216.34 (2 deliveries removed with it)',
    ])
  })

  it('a failure after its audit entry leaves the endpoint and its deliveries', async () => {
    const ctx = await seedOrg('Remove undo')
    const made = await create(actorOf(ctx), input())
    await WebhookDelivery.create({
      orgId: ctx.org._id,
      endpointId: made._id,
      eventId: oid(),
      eventType: 'lead.created',
      aggregateId: oid(),
      version: 1,
      body: '{}',
    })
    failAfterAudit()
    await expect(remove(actorOf(ctx), String(made._id))).rejects.toThrow('boom')
    expect(await WebhookEndpoint.countDocuments({ _id: made._id })).toBe(1)
    expect(await WebhookDelivery.countDocuments({ endpointId: made._id })).toBe(1)
  })
})

describe('rotateSecret', () => {
  it('shows the last four characters of the new secret, keeps the old one for the overlap, and undoes on failure', async () => {
    const ctx = await seedOrg('Rotate')
    const made = await create(actorOf(ctx), input())
    const rotated = await rotateSecret(actorOf(ctx), String(made._id), { overlapHours: 2 })
    expect(rotated.secretHint).toBe(rotated.secret.slice(-4))
    expect(rotated.secretHint).toHaveLength(4)
    expect(rotated.secret).not.toBe(made.secret)
    expect(rotated.previousSecretExpiresAt).toBeInstanceOf(Date)
    expect((await WebhookEndpoint.findById(made._id)).secrets).toHaveLength(2)
    failAfterAudit()
    await expect(rotateSecret(actorOf(ctx), String(made._id), { overlapHours: 2 })).rejects.toThrow('boom')
    expect((await WebhookEndpoint.findById(made._id)).secrets).toHaveLength(2)
  })
})

describe('an actor who lost the role since the request began', () => {
  it.each(['create', 'update', 'remove', 'rotateSecret'])('is refused by %s, and nothing changes', async (name) => {
    const ctx = await seedOrg(`Standing ${name}`)
    const made = await create(actorOf(ctx), input())
    const actor = actorOf(ctx, 'admin')
    await User.updateOne({ _id: actor.id }, { role: 'member' })
    const id = String(made._id)
    const call = {
      create: () => create(actor, input()),
      update: () => update(actor, id, { description: 'nope' }),
      remove: () => remove(actor, id),
      rotateSecret: () => rotateSecret(actor, id, { overlapHours: 1 }),
    }[name]
    await expect(call()).rejects.toMatchObject({ status: 401 })
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id })).toBe(1)
    expect((await WebhookEndpoint.findById(made._id)).description).toBe('')
  })
})
