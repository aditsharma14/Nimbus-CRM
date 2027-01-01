// A user cannot fill the database with uploads nobody applies (NX-16).
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import ImportJob from '../src/models/ImportJob.js'
import { bearer, seedOrg } from './helpers.js'

let ctx
beforeEach(async () => {
  ctx = await seedOrg('Uploads')
  await ImportJob.syncIndexes()
})

const as = (role) => bearer(ctx.tokens[role])
const upload = async (role = 'member', filename = 'a.csv') => {
  const res = await request(app)
    .post(`/api/v1/imports?resource=lead&filename=${filename}`)
    .set(as(role))
    .set('Content-Type', 'text/csv')
    .send('name\nSomeone')
  expect(res.status, JSON.stringify(res.body.error)).toBe(201)
  return res.body.data._id
}
const waiting = async (where = {}) =>
  (await ImportJob.find({ orgId: ctx.org._id, state: 'uploaded', ...where }).sort({ createdAt: 1, _id: 1 })).map((j) =>
    String(j._id),
  )
const apply = (id, role = 'member') =>
  request(app)
    .post(`/api/v1/imports/${id}/apply`)
    .set(as(role))
    .send({ mapping: { name: 'name' } })

describe('waiting uploads', () => {
  it('keeps 3 waiting uploads for a user, the newest replacing the oldest', async () => {
    const ids = []
    for (let i = 0; i < 5; i += 1) ids.push(await upload('member', `${i}.csv`))
    expect(await waiting()).toEqual(ids.slice(2))
    expect((await apply(ids[0])).status).toBe(404)
    expect((await apply(ids[4])).status).toBe(202)
  })

  it('stays at 3 when they arrive at once, and two at once both work', async () => {
    const two = await Promise.all([upload(), upload()])
    expect(await waiting()).toHaveLength(2)
    expect(two[0]).not.toBe(two[1])
    await Promise.all(Array.from({ length: 6 }, () => upload()))
    expect(await waiting()).toHaveLength(3)
  })

  it('keeps 20 for an organisation, whoever uploads', async () => {
    const { uploadLimits } = await import('../src/config/limits.js')
    const before = { ...uploadLimits }
    Object.assign(uploadLimits, { waitingPerUser: 100 })
    try {
      for (let i = 0; i < 23; i += 1) await upload(i % 2 ? 'member' : 'manager')
      expect(await waiting()).toHaveLength(20)
    } finally {
      Object.assign(uploadLimits, before)
    }
  })

  it('expires an unapplied upload after an hour; an applied one is kept', async () => {
    const id = await upload()
    const job = await ImportJob.findById(id).lean()
    expect(Math.round((job.expiresAt - job.createdAt) / 60_000)).toBe(60)
    const ttl = (await ImportJob.collection.indexes()).find((index) => index.key.expiresAt)
    expect(ttl.expireAfterSeconds).toBe(0)

    await ImportJob.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    expect((await apply(id)).status).toBe(404) // before MongoDB's TTL monitor has removed it

    const applied = await upload()
    expect((await apply(applied)).status).toBe(202)
    expect((await ImportJob.findById(applied).lean()).expiresAt).toBeUndefined()
  })
})
