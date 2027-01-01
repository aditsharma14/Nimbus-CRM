// Search finds people by the start of their words, exact names first, never across organisations (NX-04).
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { backfillSearchTerms } from '../scripts/backfill-search-terms.js'
import app from '../src/app.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import { drain } from '../src/services/importService.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx
const as = () => bearer(ctx.tokens.owner)

async function make(path, body) {
  const res = await request(app).post(`${api}/${path}`).set(as()).send(body)
  expect(res.status, JSON.stringify(res.body.error)).toBe(201)
  return res.body.data
}
const palette = async (q) => {
  const res = await request(app).get(`${api}/search`).query({ q }).set(as())
  expect(res.status, JSON.stringify(res.body.error)).toBe(200)
  return res.body.data
}
const names = async (path, q) =>
  (await request(app).get(`${api}/${path}`).query({ q }).set(as())).body.data.map((r) => r.name)

/** A new organisation is searchable this way from registration on; the seeded ones of the tests are marked here. */
const markReady = () => Organization.collection.updateMany({}, { $set: { searchReady: true } })

beforeEach(async () => {
  ctx = await seedOrg('Search')
  await markReady()
})

describe('word beginnings', () => {
  it.each(['leads', 'contacts', 'companies'])('%s: a part of a word, and two words in either order', async (path) => {
    await make(path, { name: 'Priya Sharma' })
    await make(path, { name: 'Priya Iyer' })
    for (const q of ['Pri', 'sharma pri', 'PRI SHA']) expect(await names(path, q)).toContain('Priya Sharma')
    expect(await names(path, 'sharma pri')).toEqual(['Priya Sharma'])
    expect(await names(path, 'riya')).toEqual([]) // not from the middle of a word
    expect(await names(path, 'Priya Zzz')).toEqual([]) // every word has to match
  })

  it('the palette covers all four types, deals by title', async () => {
    await make('leads', { name: 'Zenith Lead' })
    await make('contacts', { name: 'Zenith Person' })
    await make('companies', { name: 'Zenith Traders' })
    await make('deals', { title: 'Zenith Renewal', value: 10 })
    const found = await palette('zen')
    expect(found.leads.map((r) => r.name)).toEqual(['Zenith Lead'])
    expect(found.contacts.map((r) => r.name)).toEqual(['Zenith Person'])
    expect(found.companies.map((r) => r.name)).toEqual(['Zenith Traders'])
    expect(found.deals.map((r) => r.title)).toEqual(['Zenith Renewal'])
    expect(Object.keys(found.leads[0]).sort()).toEqual(['_id', 'name'])
  })

  it.each([
    ['accents, typed without', 'José Álvarez', 'jose alv'],
    ['accents, typed with', 'Jose Alvarez', 'josé'],
    ['an apostrophe', "Sean O'Brien", "o'bri"],
    ['a hyphen', 'Anne-Marie Dupont', 'marie anne'],
    ['regex characters', 'C++ (Pune) Traders', 'c++ (pune'],
    ['Devanagari', 'प्रिया शर्मा', 'प्रि शर'],
  ])('%s', async (_, name, q) => {
    await make('contacts', { name })
    expect(await names('contacts', q)).toEqual([name])
  })

  it('finds by the start of the email address, or of a part of it', async () => {
    await make('leads', { name: 'Someone', email: 'priya.s@kaveri.example' })
    for (const q of ['priya.s@kav', 'kaveri']) expect(await names('leads', q)).toEqual(['Someone'])
  })

  it('a query with nothing searchable matches nothing', async () => {
    await make('leads', { name: 'Priya' })
    expect(await names('leads', '!!! ...')).toEqual([])
    expect((await palette('***')).leads).toEqual([])
  })
})

describe('exact names first', () => {
  it.each(['leads', 'contacts', 'companies'])(
    '%s: the exact name leads although 25 newer records match too, and no record is listed twice',
    async (path) => {
      await make(path, { name: 'Priya Sharma' })
      for (let i = 0; i < 25; i += 1) await make(path, { name: `Priya Sharmaji ${i}` })

      const first = await request(app).get(`${api}/${path}`).query({ q: 'priya sharma' }).set(as())
      expect(first.body.data[0].name).toBe('Priya Sharma')
      expect(first.body.data).toHaveLength(20)
      const { nextCursor } = first.body.meta
      const second = await request(app)
        .get(`${api}/${path}`)
        .query({ q: 'priya sharma', ...(path === 'leads' ? { cursor: nextCursor } : { page: 2 }) })
        .set(as())
      const ids = [...first.body.data, ...second.body.data].map((r) => r._id)
      expect(new Set(ids).size).toBe(26)
      expect(ids).toHaveLength(26)

      const model = { leads: 'leads', contacts: 'contacts', companies: 'companies' }[path]
      expect((await palette('priya sharma'))[model][0].name).toBe('Priya Sharma')
    },
  )

  it('a sort the caller chose is kept', async () => {
    await make('contacts', { name: 'Priya Sharmaji' })
    await make('contacts', { name: 'Priya Sharma' })
    const res = await request(app).get(`${api}/contacts`).query({ q: 'priya sharma', sort: '-name' }).set(as())
    expect(res.body.data.map((r) => r.name)).toEqual(['Priya Sharmaji', 'Priya Sharma'])
  })
})

describe('every write keeps the words', () => {
  it.each(['leads', 'contacts', 'companies'])('%s: an edit is found by the new name, not the old', async (path) => {
    const made = await make(path, { name: 'Oldname Person' })
    const res = await request(app).patch(`${api}/${path}/${made._id}`).set(as()).send({ name: 'Newname Person' })
    expect(res.status).toBe(200)
    expect(await names(path, 'newn')).toEqual(['Newname Person'])
    expect(await names(path, 'oldn')).toEqual([])
  })

  it('a deal is found by its new title', async () => {
    const made = await make('deals', { title: 'Oldtitle', value: 1 })
    await request(app).patch(`${api}/deals/${made._id}`).set(as()).send({ title: 'Newtitle' })
    expect((await palette('newt')).deals).toHaveLength(1)
    expect((await palette('oldt')).deals).toEqual([])
  })

  it('a change of the email alone keeps the name, and a cleared email is forgotten', async () => {
    const made = await make('contacts', { name: 'Priya', email: 'first@one.example' })
    const patch = (body) => request(app).patch(`${api}/contacts/${made._id}`).set(as()).send(body)
    await patch({ email: 'second@two.example' })
    expect(await names('contacts', 'second@')).toEqual(['Priya'])
    expect(await names('contacts', 'first@')).toEqual([])
    expect(await names('contacts', 'pri')).toEqual(['Priya'])
    await patch({ email: '' })
    expect(await names('contacts', 'second@')).toEqual([])
    expect(await names('contacts', 'pri')).toEqual(['Priya'])
  })

  it('an imported row and a converted lead’s deal are found at once', async () => {
    const up = await request(app)
      .post(`${api}/imports?resource=lead`)
      .set(as())
      .set('Content-Type', 'text/csv')
      .send('name,email\nImported Person,imp@x.example')
    const applied = await request(app)
      .post(`${api}/imports/${up.body.data._id}/apply`)
      .set(as())
      .send({ mapping: { name: 'name', email: 'email' } })
    expect(applied.status, JSON.stringify(applied.body.error)).toBe(202)
    await drain()
    expect(await names('leads', 'impor pers')).toEqual(['Imported Person'])
    const lead = await make('leads', { name: 'Convertible Person' })
    const converted = await request(app).post(`${api}/leads/${lead._id}/convert`).set(as()).send({})
    expect(converted.status).toBe(201)
    expect((await palette('convert')).deals.map((r) => r.title)).toEqual(['Convertible Person'])
  })

  it('no response and no event carries the derived fields', async () => {
    const made = await make('leads', { name: 'Hidden Fields' })
    const listed = await request(app).get(`${api}/leads`).set(as())
    const one = await request(app).get(`${api}/leads/${made._id}`).set(as())
    const events = await OutboxEvent.find({ orgId: ctx.org._id }).lean()
    for (const body of [made, listed.body, one.body, events]) {
      expect(JSON.stringify(body)).not.toMatch(/searchTerms|searchName/)
    }
  })
})

describe('organisations', () => {
  it('never returns another organisation’s record', async () => {
    const other = await seedOrg('Other')
    await markReady()
    await request(app).post(`${api}/contacts`).set(bearer(other.tokens.owner)).send({ name: 'Priya Secret' })
    expect(await names('contacts', 'pri')).toEqual([])
    expect((await palette('pri')).contacts).toEqual([])
    expect((await palette('priya secret')).contacts).toEqual([])
  })
})

describe('records from before the backfill', () => {
  const older = async () => {
    for (const model of [Lead, Contact, Company, Deal]) await model.deleteMany({})
    await Organization.collection.updateMany({}, { $set: { searchReady: false } })
    const orgId = ctx.org._id
    const ownerId = ctx.users.owner._id
    const base = { orgId, ownerId, createdAt: new Date(), updatedAt: new Date() }
    // Straight into the collections, as the previous code left them: no derived fields.
    await Lead.collection.insertOne({ ...base, name: 'Legacy Person', email: 'legacy@old.example' })
    await Contact.collection.insertOne({ ...base, name: 'Legacy Contact' })
    await Company.collection.insertOne({ ...base, name: 'Legacy Traders' })
    await Deal.collection.insertOne({ ...base, title: 'Legacy Deal', value: 1, currency: 'INR', stageKey: 'new' })
  }

  it('are still found by whole words until the org is ready, and a new one too', async () => {
    await older()
    await make('leads', { name: 'Fresh Person' })
    expect(await names('leads', 'legacy')).toEqual(['Legacy Person'])
    expect(await names('leads', 'fresh')).toEqual(['Fresh Person'])
    expect((await palette('legacy')).companies).toHaveLength(1)
  })

  it('the backfill is a dry run by default, then makes them searchable, and repeats safely', async () => {
    await older()
    const before = await Lead.findOne({ name: 'Legacy Person' }).lean()

    expect(await backfillSearchTerms()).toMatchObject({ apply: false, records: 4 })
    expect(await names('leads', 'leg')).toEqual([])

    expect(await backfillSearchTerms({ apply: true })).toMatchObject({ records: 4 })
    expect(await names('leads', 'leg')).toEqual(['Legacy Person'])
    expect((await palette('leg')).deals).toHaveLength(1)
    expect((await Lead.findOne({ name: 'Legacy Person' }).lean()).updatedAt).toEqual(before.updatedAt)
    expect(await backfillSearchTerms({ apply: true })).toMatchObject({ records: 0, orgs: 0 })
  })
})
