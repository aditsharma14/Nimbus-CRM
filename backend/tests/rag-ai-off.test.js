// AI switched off and on again: what was deleted in between leaves the search index, and what was written in between
// reaches it. The switch is an environment value, so "on again" is a worker started with AI enabled.
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { Lead } from '../src/models/CRM.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { startWorker } from '../src/services/aiJobService.js'
import { startAiStub } from './aiStub.js'
import { bearer, seedOrg } from './helpers.js'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }
let ctx, stub, saved

const send = async (method, path, body) => {
  const res = await request(app)[method](`/api/v1/${path}`).set(bearer(ctx.tokens.owner)).send(body)
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
  return res.body.data
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const indexed = (type, id) => stub.state.index.get(`${ctx.org._id}/${type}/${id}`)

/** Runs a worker until the index has taken everything owed to it (or two seconds pass: then the assertions say what is missing). */
async function runWorker(done) {
  const worker = startWorker({ log: quiet, pollMs: 10 })
  for (let i = 0; i < 200 && !done(); i++) await wait(10)
  await worker.stop()
}
const aiOff = () => (env.aiEnabled = false)
const aiOn = () => (env.aiEnabled = true)

beforeAll(async () => {
  ctx = await seedOrg('AiOff')
  stub = await startAiStub()
  saved = { ...env }
  await RagIndexJob.syncIndexes()
})
beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
  Object.assign(stub.state, {
    index: new Map(),
    tombstones: new Map(),
    indexCalls: [],
    onIndex: null,
    indexStatus: 200,
  })
  await Promise.all([RagIndexJob.deleteMany({}), Lead.deleteMany({})])
})
afterEach(() => Object.assign(env, saved))
afterAll(() => new Promise((resolve) => stub.server.close(resolve)))

describe('records changed while AI is off', () => {
  it('a lead and a note deleted while AI was off are gone from the index afterwards', async () => {
    const lead = await send('post', 'leads', { name: 'Deleted Lead' })
    const note = await send('post', 'notes', { entityType: 'lead', entityId: lead._id, body: 'Secret pilot' })
    await runWorker(() => indexed('lead', lead._id) && indexed('note', note._id))
    expect(indexed('lead', lead._id)).toBeDefined()
    expect(indexed('note', note._id)).toBeDefined()

    aiOff()
    await send('delete', `leads/${lead._id}`) // takes the note with it
    aiOn()
    await runWorker(() => !indexed('lead', lead._id) && !indexed('note', note._id))

    expect(indexed('lead', lead._id)).toBeUndefined()
    expect(indexed('note', note._id)).toBeUndefined()
  })

  it('a lead and a note edited while AI was off are indexed as they are now', async () => {
    const lead = await send('post', 'leads', { name: 'Old Name' })
    const note = await send('post', 'notes', { entityType: 'lead', entityId: lead._id, body: 'Old words' })
    await runWorker(() => indexed('lead', lead._id) && indexed('note', note._id))

    aiOff()
    await send('patch', `leads/${lead._id}`, { name: 'New Name' })
    await send('patch', `notes/${note._id}`, { body: 'New words' })
    aiOn()
    await runWorker(
      () => indexed('note', note._id)?.text === 'New words' && indexed('lead', lead._id)?.title.includes('New'),
    )

    expect(indexed('lead', lead._id).title).toBe('Lead New Name')
    expect(indexed('note', note._id).text).toBe('New words')
  })

  it('a record created while AI was off, and a company renamed then, reach the index', async () => {
    const company = await send('post', 'companies', { name: 'Before Ltd' })
    const member = await send('post', 'leads', { name: 'Employee', companyId: company._id })
    await runWorker(() => indexed('lead', member._id) && indexed('company', company._id))

    aiOff()
    await send('patch', `companies/${company._id}`, { name: 'After Ltd' })
    const born = await send('post', 'leads', { name: 'Born Offline' })
    aiOn()
    await runWorker(() => indexed('lead', born._id) && indexed('lead', member._id)?.text.includes('After Ltd'))

    expect(indexed('lead', born._id)?.title).toBe('Lead Born Offline')
    expect(indexed('lead', member._id).text).toContain('After Ltd')
  })

  it('a worker with AI off leaves the queue alone', async () => {
    const lead = await send('post', 'leads', { name: 'Waiting' })
    await runWorker(() => indexed('lead', lead._id))
    aiOff()
    await send('delete', `leads/${lead._id}`)
    const calls = stub.state.indexCalls.length
    await runWorker(() => false)
    expect(stub.state.indexCalls).toHaveLength(calls)
    expect(await RagIndexJob.findOne({ recordId: lead._id, state: 'queued' }).lean()).toMatchObject({
      kind: 'delete',
      attempts: 0,
    })
  })
})
