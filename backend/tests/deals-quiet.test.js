// GET /deals/quiet: open deals with nothing that has happened for 14 days. "Happened" is a note, a completed call,
// meeting or task, or an edit of the deal. Scoped by org and read policy like the deals list; no query per deal.
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { backfillActivityCompletedAt } from '../scripts/backfill-activity-completed-at.js'
import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import Deal from '../src/models/Deal.js'
import Note from '../src/models/Note.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1/deals/quiet'
const DAY = 86_400_000
const ago = (days) => new Date(Date.now() - days * DAY)
let ctx
let other

beforeAll(async () => {
  ctx = await seedOrg('Quiet')
  other = await seedOrg('Elsewhere')
  for (const model of [Deal, Note, Activity]) await model.syncIndexes()
})
beforeEach(async () => {
  await Promise.all([Deal.deleteMany({}), Note.deleteMany({}), Activity.deleteMany({})])
})

/** A deal last edited `days` ago (written past Mongoose, which would stamp now). */
async function deal(title, days = 30, { role = 'member', org = ctx, status = 'open' } = {}) {
  const doc = await Deal.create({
    orgId: org.org._id,
    title,
    value: 100,
    currency: 'USD',
    stageKey: 'new',
    status,
    ownerId: org.users[role]._id,
  })
  await Deal.collection.updateOne({ _id: doc._id }, { $set: { updatedAt: ago(days), createdAt: ago(days) } })
  return doc
}
const note = async (target, days, { org = ctx } = {}) => {
  const doc = await Note.create({
    orgId: org.org._id,
    entityType: 'deal',
    entityId: target._id,
    body: 'Rang them',
    authorId: org.users.member._id,
  })
  await Note.collection.updateOne({ _id: doc._id }, { $set: { createdAt: ago(days) } })
}
async function activity(target, fields, { org = ctx, touched = 1 } = {}) {
  const doc = await Activity.create({
    orgId: org.org._id,
    type: 'call',
    title: 'Call',
    status: 'done',
    assigneeId: org.users.member._id,
    linkedTo: { entityType: 'deal', entityId: target._id },
    ...fields,
  })
  await Activity.collection.updateOne({ _id: doc._id }, { $set: { updatedAt: ago(touched) } })
}
const get = async (role = 'manager', query = {}) => {
  const res = await request(app).get(api).query(query).set(bearer(ctx.tokens[role]))
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body.data
}
const titles = (data) => data.deals.map((d) => d.title)

describe('what counts as activity', () => {
  it('lists open deals with nothing for 14 days, longest quiet first, with when it last happened', async () => {
    await deal('thirty', 30)
    await deal('forty', 40)
    await deal('fresh', 3)
    await deal('won', 60, { status: 'won' })
    const data = await get()
    expect(titles(data)).toEqual(['forty', 'thirty'])
    expect(data).toMatchObject({ quietDays: 14, total: 2, truncated: false })
    expect(Date.now() - Date.parse(data.deals[0].lastActivityAt)).toBeGreaterThan(39 * DAY)
    expect(Object.keys(data.deals[0]).sort()).toEqual(
      ['_id', 'currency', 'lastActivityAt', 'ownerId', 'stageKey', 'title', 'value'].sort(),
    )
  })

  it('a recent note, or a recently completed call, meeting or task, keeps a deal off the list', async () => {
    await note(await deal('noted'), 2)
    await activity(await deal('called'), { startAt: ago(3) })
    await activity(await deal('met'), { type: 'meeting', startAt: ago(5) })
    await activity(await deal('tasked'), { type: 'task', dueDate: ago(40) }, { touched: 1 })
    expect(titles(await get())).toEqual([])
  })

  it('an old note or call does not, and the latest one dates the deal', async () => {
    const d = await deal('old', 60)
    await note(d, 50)
    await activity(d, { startAt: ago(20) })
    const [row] = (await get()).deals
    expect(Math.round((Date.now() - Date.parse(row.lastActivityAt)) / DAY)).toBe(20)
  })

  it('what has not happened does not count: planned, open, or marked done for a date still ahead', async () => {
    await activity(await deal('booked'), { type: 'meeting', status: 'open', startAt: ago(-7) })
    await activity(await deal('unconfirmed'), { status: 'open', startAt: ago(2) })
    await activity(await deal('todo'), { type: 'task', status: 'open', dueDate: ago(1) })
    await activity(await deal('early'), { type: 'meeting', startAt: ago(-7) })
    expect(titles(await get()).sort()).toEqual(['booked', 'early', 'todo', 'unconfirmed'])
  })

  it("a note or activity on a lead with the same id is not this deal's", async () => {
    const d = await deal('mine')
    await Note.create({
      orgId: ctx.org._id,
      entityType: 'lead',
      entityId: d._id,
      body: 'x',
      authorId: ctx.users.member._id,
    })
    expect(titles(await get())).toEqual(['mine'])
  })
})

describe('when a completed activity counts', () => {
  const api = '/api/v1/activities'
  const send = async (method, path, body) => {
    const res = await request(app)[method](`${api}${path}`).set(bearer(ctx.tokens.manager)).send(body)
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    return res.body.data
  }
  const linked = (d, more) => ({
    type: 'task',
    title: 'Send quote',
    linkedTo: { entityType: 'deal', entityId: String(d._id) },
    ...more,
  })
  /** As if the task was made, and finished, `days` ago. */
  const backdate = (id, days) =>
    Activity.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(String(id)) },
      { $set: { completedAt: ago(days), createdAt: ago(days), updatedAt: ago(days) } },
    )

  it('is when it was marked done: editing it later does not make the deal look active', async () => {
    const d = await deal('edited', 60)
    const task = await send('post', '', linked(d, { status: 'done' }))
    await backdate(task._id, 40)
    await send('patch', `/${task._id}`, { title: 'Send quote (filed)' })
    await send('patch', `/${task._id}`, { status: 'done' })
    const [row] = (await get()).deals
    expect(Math.round((Date.now() - Date.parse(row.lastActivityAt)) / DAY)).toBe(40)
  })

  it('finishing an old task now, by PATCH or by toggle, does count', async () => {
    for (const finish of [
      (id) => send('patch', `/${id}`, { status: 'done' }),
      (id) => send('patch', `/${id}/toggle-status`),
    ]) {
      const d = await deal('finished', 60)
      const task = await send('post', '', linked(d))
      await finish(task._id)
      expect(titles(await get())).toEqual([])
      await Promise.all([Deal.deleteMany({}), Activity.deleteMany({})])
    }
  })

  it('reopening forgets it, and a client cannot send its own completion date', async () => {
    const d = await deal('reopened', 60)
    const task = await send('post', '', linked(d, { status: 'done', completedAt: ago(99).toISOString() }))
    expect(Date.now() - Date.parse(task.completedAt)).toBeLessThan(DAY)
    const reopened = await send('patch', `/${task._id}`, { status: 'open' })
    expect(reopened.completedAt).toBeUndefined()
    expect(titles(await get())).toEqual(['reopened'])
  })

  it('one saved before completion dates existed counts from when it was made, until the backfill', async () => {
    const d = await deal('legacy', 60)
    await activity(d, { type: 'task', title: 'Old' }, { touched: 1 })
    await Activity.collection.updateMany({}, { $set: { createdAt: ago(50) }, $unset: { completedAt: '' } })
    const [row] = (await get()).deals
    expect(Math.round((Date.now() - Date.parse(row.lastActivityAt)) / DAY)).toBe(50)
    expect(await backfillActivityCompletedAt()).toEqual({ apply: false, activities: 1 })
    expect(await backfillActivityCompletedAt({ apply: true })).toEqual({ apply: true, activities: 1 })
    expect(titles(await get())).toEqual([])
    expect(await backfillActivityCompletedAt({ apply: true })).toEqual({ apply: true, activities: 0 })
  })
})

describe('tenancy and roles', () => {
  it("another org's deals never show, and its notes and calls never count for ours", async () => {
    const ours = await deal('ours')
    await deal('theirs', 30, { org: other })
    await note(ours, 1, { org: other })
    await activity(ours, { startAt: ago(1) }, { org: other })
    expect(titles(await get())).toEqual(['ours'])
    expect(titles(await get('manager', { ownerId: String(other.users.member._id) }))).toEqual([])
  })

  it('a member sees their own with ownerId=me, and no more than the deals list shows without it', async () => {
    await deal('member deal', 30, { role: 'member' })
    await deal('manager deal', 20, { role: 'manager' })
    expect(titles(await get('member', { ownerId: String(ctx.users.member._id) }))).toEqual(['member deal'])
    // Reads are org-wide for every role (policies/ownership.js::scopeFor), as on GET /deals.
    expect(titles(await get('member'))).toEqual(['member deal', 'manager deal'])
  })

  it('a guest is 401, and a query it does not know, orgId included, is 400', async () => {
    expect((await request(app).get(api)).status).toBe(401)
    for (const query of [{ orgId: String(other.org._id) }, { days: '3' }, { ownerId: 'nope' }]) {
      const res = await request(app).get(api).query(query).set(bearer(ctx.tokens.manager))
      expect(res.status, JSON.stringify(query)).toBe(400)
    }
  })
})

describe('cost', () => {
  async function commandsFor(query) {
    const client = mongoose.connection.getClient()
    const commands = []
    const on = (e) => commands.push(e.command)
    client.on('commandStarted', on)
    try {
      await get('manager', query)
    } finally {
      client.off('commandStarted', on)
    }
    return commands.filter((c) => c.find === 'deals' || c.aggregate)
  }

  it('sends the same three reads for 2 deals as for 60', async () => {
    await deal('a')
    await deal('b')
    const two = await commandsFor()
    for (let i = 0; i < 58; i++) await deal(`d${i}`)
    const sixty = await commandsFor()
    expect(two).toHaveLength(3)
    expect(sixty).toHaveLength(3)
  })

  it('each read is answered from an index', async () => {
    for (let i = 0; i < 40; i++) {
      const d = await deal(`d${i}`, i + 1, { role: i % 2 ? 'member' : 'manager' })
      await note(d, 60)
      await activity(d, { startAt: ago(60) })
    }
    for (const query of [{}, { ownerId: String(ctx.users.member._id) }]) {
      for (const command of await commandsFor(query)) {
        // The driver's own fields are not part of what is explained.
        const skip = ['lsid', '$db', '$clusterTime', 'cursor']
        const rest = Object.fromEntries(Object.entries(command).filter(([key]) => !skip.includes(key)))
        const { cursor } = command
        const explained = await mongoose.connection.db.command({
          explain: rest.aggregate ? { ...rest, cursor } : rest,
          verbosity: 'executionStats',
        })
        const plan = JSON.stringify(explained)
        const name = rest.aggregate ?? rest.find
        expect(plan, name).toContain('IXSCAN')
        expect(plan, name).not.toContain('COLLSCAN')
        if (process.env.PRINT_PLANS) console.log(name, query.ownerId ? '(one owner)' : '(org)', summary(explained))
      }
    }
  })
})

/** "FETCH > IXSCAN {index} | returned 5, keys 5, docs 5", from either explain shape. */
function summary(explained) {
  const root = explained.stages?.[0]?.$cursor ?? explained
  const stats = root.executionStats
  const out = []
  for (let n = root.queryPlanner.winningPlan.queryPlan ?? root.queryPlanner.winningPlan; n; n = n.inputStage)
    out.push(`${n.stage}${n.indexName ? ` {${n.indexName}}` : ''}`)
  return `${out.join(' > ')} | returned ${stats.nReturned}, keys ${stats.totalKeysExamined}, docs ${stats.totalDocsExamined}`
}
