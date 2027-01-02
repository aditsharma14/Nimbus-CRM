// POST /activities honours Idempotency-Key, so a retry after a lost response (the lead page's "Add as task") replays the
// first answer instead of making a second task. Marking done is a PATCH of the status, which is safe to send twice.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1/activities'
const body = { type: 'task', title: 'Call back', dueDate: '2027-01-08' }

describe('activities: retries', () => {
  it('the same key sent twice, and at once, makes one task', async () => {
    const { org, tokens } = await seedOrg('Retry')
    const send = () =>
      request(app).post(api).set(bearer(tokens.member)).set('Idempotency-Key', 'next-step-0000000001').send(body)
    const [a, b] = await Promise.all([send(), send()])
    expect([a.status, b.status].sort()).toContain(201)
    const again = await send()
    expect(again.status).toBe(201)
    expect(await Activity.countDocuments({ orgId: org._id })).toBe(1)
  })

  it('PATCH status done twice leaves the task done (a toggle would reopen it)', async () => {
    const { org, users, tokens } = await seedOrg('Done')
    const task = await makeRecord('activities', org, users.member)
    for (let i = 0; i < 2; i++) {
      const res = await request(app).patch(`${api}/${task._id}`).set(bearer(tokens.member)).send({ status: 'done' })
      expect(res.status).toBe(200)
      expect(res.body.data.status).toBe('done')
    }
  })
})
