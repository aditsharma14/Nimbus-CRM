// Gives done activities from before `completedAt` existed a completion date: their last save, the best there is (an edit
// since would be taken for the completion). Without it the quiet-deals list counts them from when they were made.
// Usage (from backend/): node scripts/backfill-activity-completed-at.js           reports what would change
//                        node scripts/backfill-activity-completed-at.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Activity from '../src/models/Activity.js'

const LEGACY = { status: 'done', completedAt: { $exists: false } }

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, activities: number }>} How many would change (dry run) or did (apply).
 */
export async function backfillActivityCompletedAt({ apply = false } = {}) {
  const activities = await Activity.collection.countDocuments(LEGACY)
  // Past Mongoose, so updatedAt is read, not moved.
  if (apply && activities) await Activity.collection.updateMany(LEGACY, [{ $set: { completedAt: '$updatedAt' } }])
  return { apply, activities }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { activities } = await backfillActivityCompletedAt({ apply })
  if (!activities) console.log('no done activity is missing its completion date')
  else if (apply) console.log(`dated ${activities} done activity(ies) from their last save`)
  else console.log(`dry run: ${activities} done activity(ies) would change. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
