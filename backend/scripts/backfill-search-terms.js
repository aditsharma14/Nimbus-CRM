// Sets searchName and searchTerms on records from before search matched word beginnings (NX-04), then marks each org
// `searchReady`: until then its searches use the old $text match, so nothing disappears from search meanwhile.
// Run it once every API and worker process runs the new code; running it again repairs what older code wrote since.
// Usage (from backend/): node scripts/backfill-search-terms.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-search-terms.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { searchFields } from '../src/utils/searchTerms.js'

const BATCH = 500
const MODELS = [Lead, Contact, Company, Deal]

/**
 * One model's records of one org. Writes go straight to the collection (no updatedAt, no version: not a change of the
 * record), each only while the name and email are still what the fields were derived from.
 */
async function backfillModel(Model, orgId, apply) {
  const nameField = Model.schema.path('name') ? 'name' : 'title'
  let stale = 0
  let ops = []
  const flush = async () => {
    if (apply && ops.length) await Model.collection.bulkWrite(ops, { ordered: false })
    ops = []
  }
  const cursor = Model.find({ orgId }).select(`${nameField} email +searchName +searchTerms`).lean().cursor()
  for await (const doc of cursor) {
    const next = searchFields(doc)
    if (doc.searchName === next.searchName && String(doc.searchTerms) === String(next.searchTerms)) continue
    stale += 1
    const unchanged = { _id: doc._id, [nameField]: doc[nameField], email: doc.email ?? null }
    ops.push({ updateOne: { filter: unchanged, update: { $set: next } } })
    if (ops.length >= BATCH) await flush()
  }
  await flush()
  return stale
}

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, records: number, orgs: number }>} Records out of date, and orgs not yet ready.
 */
export async function backfillSearchTerms({ apply = false } = {}) {
  let records = 0
  let orgs = 0
  for await (const org of Organization.find().select('+searchReady').lean().cursor()) {
    for (const Model of MODELS) records += await backfillModel(Model, org._id, apply)
    if (org.searchReady) continue
    orgs += 1
    if (apply) await Organization.collection.updateOne({ _id: org._id }, { $set: { searchReady: true } })
  }
  return { apply, records, orgs }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { records, orgs } = await backfillSearchTerms({ apply })
  if (!records && !orgs) console.log('every record is already searchable by word beginnings')
  else if (apply) console.log(`updated ${records} record(s); marked ${orgs} org(s) ready`)
  else
    console.log(`dry run: ${records} record(s) and ${orgs} org(s) would change. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
