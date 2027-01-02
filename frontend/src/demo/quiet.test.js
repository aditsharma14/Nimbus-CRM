// The demo's quiet deals follow the API's rules (backend/tests/deals-quiet.test.js).
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS, KIND, oid } from './seed.js'

const NOW = new Date('2027-01-04T04:00:00.000Z')
const TAPTI = oid(KIND.deal, 4)
let demo
let me
let clock

beforeEach(async () => {
  clock = NOW
  demo = createDemoApi({ now: () => clock, chatDelayMs: 0 })
  server.use(...demo.handlers)
  const res = await api.post('/auth/login', { email: DEMO_ACCOUNTS.manager.email, password: 'x' })
  setAccessToken(res.data.data.accessToken)
  me = res.data.data.user.id
})

const quiet = async () => (await api.get('/deals/quiet', { params: { ownerId: me } })).data.data
const ids = async () => (await quiet()).deals.map((d) => d._id)

describe('demo GET /deals/quiet', () => {
  it('lists my open deals with nothing for 14 days, longest quiet first', async () => {
    const data = await quiet()
    const times = data.deals.map((d) => d.lastActivityAt)
    expect(times).toEqual([...times].sort())
    expect(times.every((t) => NOW - Date.parse(t) >= 14 * 86_400_000)).toBe(true)
    expect(data.total).toBe(data.deals.length)
    expect(data.deals.map((d) => d._id)).toContain(TAPTI)
    expect(data.deals.every((d) => d.ownerId === me)).toBe(true)
  })

  it('a note takes a deal off the list', async () => {
    await api.post('/notes', { entityType: 'deal', entityId: TAPTI, body: 'Called' })
    expect(await ids()).not.toContain(TAPTI)
  })

  it('an open meeting booked ahead does not; completing a task does', async () => {
    const link = { linkedTo: { entityType: 'deal', entityId: TAPTI } }
    await api.post('/activities', { type: 'meeting', title: 'Visit', startAt: '2027-01-08T10:00:00.000Z', ...link })
    expect(await ids()).toContain(TAPTI)
    const task = (await api.post('/activities', { type: 'task', title: 'Chase', ...link })).data.data
    expect(await ids()).toContain(TAPTI)
    await api.patch(`/activities/${task._id}`, { status: 'done' })
    expect(await ids()).not.toContain(TAPTI)
  })

  it('editing a task finished long ago does not make its deal look active', async () => {
    clock = new Date(NOW - 40 * 86_400_000)
    const linkedTo = { entityType: 'deal', entityId: TAPTI }
    const task = (await api.post('/activities', { type: 'task', title: 'Old', status: 'done', linkedTo })).data.data
    clock = NOW
    await api.patch(`/activities/${task._id}`, { title: 'Old (filed)', status: 'done' })
    expect(await ids()).toContain(TAPTI)
  })
})
