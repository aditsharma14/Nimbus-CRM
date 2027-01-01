// Page-numbered lists return every record exactly once when sort values are equal (NX-17): the order ends on _id.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact } from '../src/models/CRM.js'
import { ActivityLog, Notification } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import { bearer, seedOrg } from './helpers.js'

const COUNT = 95
const AT = new Date(Date.UTC(2026, 5, 1, 9))
let ctx

beforeAll(async () => {
  ctx = await seedOrg('Ties')
  const orgId = ctx.org._id
  const userId = ctx.users.owner._id
  const rows = (make) => Array.from({ length: COUNT }, (_, i) => ({ orgId, createdAt: AT, updatedAt: AT, ...make(i) }))
  // Straight into the collections, so every sort value really is equal.
  await Contact.collection.insertMany(rows(() => ({ name: 'Same Name', ownerId: userId })))
  await Company.collection.insertMany(rows(() => ({ name: 'Same Name', ownerId: userId })))
  const linkedTo = { entityType: 'contact', entityId: userId }
  await Note.collection.insertMany(rows((i) => ({ body: `n${i}`, authorId: userId, ...linkedTo })))
  await Activity.collection.insertMany(rows(() => ({ type: 'event', title: 'Same', startAt: AT, assigneeId: userId })))
  await Activity.collection.insertMany(rows(() => ({ type: 'task', title: 'Same', dueDate: AT, assigneeId: userId })))
  await ActivityLog.collection.insertMany(
    rows(() => ({ kind: 'activity_log', userId, action: 'update', message: 'm' })),
  )
  await Notification.collection.insertMany(rows(() => ({ kind: 'notification', userId, message: 'm', read: false })))
  for (const model of [Contact, Company, Note, Activity, ActivityLog]) await model.syncIndexes()
})

describe(`${COUNT} equal sort values over 5 pages`, () => {
  it.each([
    ['contacts, default order', '/contacts'],
    ['contacts by name', '/contacts?sort=name'],
    ['companies, default order', '/companies'],
    ['companies by name', '/companies?sort=-name'],
    ['notes', '/notes'],
    ['calendar events at one moment', '/activities?type=event'],
    ['tasks due at one moment', '/activities?type=task'],
    ['activity log', '/notifications/activity-log'],
    ['notifications', '/notifications'],
  ])('%s: 95 distinct records', async (_, path) => {
    const ids = []
    for (let page = 1; page <= 5; page += 1) {
      const res = await request(app)
        .get(`/api/v1${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=20`)
        .set(bearer(ctx.tokens.owner))
      expect(res.status, JSON.stringify(res.body.error)).toBe(200)
      ids.push(...res.body.data.map((r) => r._id))
    }
    expect(ids).toHaveLength(COUNT)
    expect(new Set(ids).size).toBe(COUNT)
  })
})
