// `completedAt`: set by the server on every path that finishes an activity, cleared on reopening, and left alone by
// everything else. The quiet-deals side of it is in deals-quiet.test.js.
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { backfillActivityCompletedAt } from '../scripts/backfill-activity-completed-at.js'
import app from '../src/app.js'
import { buildOrgData } from '../src/demo/build.js'
import { DEFAULT_COUNTS, DEMO_ORGS } from '../src/demo/orgSpecs.js'
import Activity from '../src/models/Activity.js'
import { executeAction } from '../src/services/agentToolsService.js'
import { bearer, seedOrg } from './helpers.js'

let ctx
const LONG_AGO = new Date('2020-01-01T00:00:00.000Z')
const api = (method, path, body) =>
  request(app)
    [method](`/api/v1/activities${path}`)
    .set(bearer(ctx.tokens.owner))
    .send(body)
    .then((res) => {
      expect(res.status).toBeLessThan(300)
      return res.body.data
    })
const create = (extra = {}) => api('post', '', { type: 'task', title: 'Call back', ...extra })
const stored = async (id) => (await Activity.findById(id).lean()).completedAt
const isNow = (date) => expect(Date.now() - new Date(date).getTime()).toBeLessThan(60_000)
/** A task finished long ago, so that any rewrite of its date shows. */
const oldDone = async () => {
  const task = await create({ status: 'done' })
  await Activity.collection.updateOne({ title: 'Call back' }, { $set: { completedAt: LONG_AGO } })
  return task
}

beforeAll(async () => {
  ctx = await seedOrg('CompletedAt')
})
beforeEach(() => Activity.deleteMany({}))
afterAll(() => Activity.deleteMany({}))

describe('every path that finishes an activity dates it', () => {
  it('create with status done', async () => {
    isNow((await create({ status: 'done' })).completedAt)
  })

  it('create open has no date', async () => {
    expect((await create()).completedAt).toBeUndefined()
  })

  it('PATCH status done, which is what the Done button sends', async () => {
    const task = await create()
    isNow((await api('patch', `/${task._id}`, { status: 'done' })).completedAt)
  })

  it('the toggle', async () => {
    const task = await create()
    isNow((await api('patch', `/${task._id}/toggle-status`)).completedAt)
  })

  it('an activity the chat agent creates is open, so it has none', async () => {
    const actor = { id: String(ctx.users.owner._id), orgId: String(ctx.org._id), role: 'owner' }
    const { recordId } = await executeAction(actor, {
      tool: 'create_activity',
      args: { type: 'task', title: 'From chat' },
    })
    expect(await stored(recordId)).toBeUndefined()
  })

  it('the demo data: done activities are dated, open ones are not (insertMany skips save hooks)', () => {
    const users = Object.values(ctx.users).map((u) => ({ _id: u._id, name: u.name }))
    const { activities } = buildOrgData({
      spec: DEMO_ORGS[0],
      orgId: ctx.org._id,
      users,
      now: new Date(),
      counts: DEFAULT_COUNTS,
    })
    expect(activities.some((a) => a.status === 'done')).toBe(true)
    for (const a of activities) expect(Boolean(a.completedAt)).toBe(a.status === 'done')
  })
})

describe('reopening clears it', () => {
  it.each([
    ['PATCH', (id) => api('patch', `/${id}`, { status: 'open' })],
    ['the toggle', (id) => api('patch', `/${id}/toggle-status`)],
  ])('by %s', async (_name, reopen) => {
    const task = await oldDone()
    expect((await reopen(task._id)).completedAt).toBeUndefined()
    expect(await stored(task._id)).toBeUndefined()
  })
})

describe('editing a done activity leaves it', () => {
  it.each([
    ['a new title', { title: 'Renamed' }],
    ['a description and due date', { description: 'x', dueDate: '2030-01-01' }],
    ['the edit form, which sends the status again', { title: 'Renamed', status: 'done' }],
    ['only one end of its time', { startAt: '2020-01-01T10:00:00.000Z' }],
  ])('%s', async (_name, body) => {
    const task = await oldDone()
    await api('patch', `/${task._id}`, body)
    expect(await stored(task._id)).toEqual(LONG_AGO)
  })
})

describe('a client cannot set it', () => {
  const forged = LONG_AGO.toISOString()

  it('on create, open or done', async () => {
    expect((await create({ completedAt: forged })).completedAt).toBeUndefined()
    isNow((await create({ status: 'done', completedAt: forged })).completedAt)
  })

  it('on PATCH, alone, with an edit or with the status', async () => {
    const task = await create()
    await api('patch', `/${task._id}`, { completedAt: forged })
    await api('patch', `/${task._id}`, { title: 'Renamed', completedAt: forged })
    expect(await stored(task._id)).toBeUndefined()
    isNow((await api('patch', `/${task._id}`, { status: 'done', completedAt: forged })).completedAt)
    const dated = await stored(task._id)
    await api('patch', `/${task._id}`, { completedAt: null })
    expect(await stored(task._id)).toEqual(dated)
  })
})

describe('the backfill', () => {
  it('a dry run writes nothing, and a second run changes nothing, even after an edit', async () => {
    const task = await create({ status: 'done' })
    await Activity.collection.updateOne({}, { $unset: { completedAt: '' } })
    const { updatedAt } = await Activity.findById(task._id).lean()
    expect(await backfillActivityCompletedAt()).toEqual({ apply: false, activities: 1 })
    expect(await stored(task._id)).toBeUndefined()
    await backfillActivityCompletedAt({ apply: true })
    expect(await stored(task._id)).toEqual(updatedAt)
    await api('patch', `/${task._id}`, { title: 'Renamed' })
    expect(await backfillActivityCompletedAt({ apply: true })).toEqual({ apply: true, activities: 0 })
    expect(await stored(task._id)).toEqual(updatedAt)
  })
})
