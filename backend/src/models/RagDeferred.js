// @ts-check
// A record written while AI was off, waiting to be indexed: one row per record, no text. The worker turns these into
// search-index jobs once AI is on (ragDeferredService). Deletions do not wait here: they are queued at once.
import mongoose from 'mongoose'

import { RAG_TYPES } from './RagIndexJob.js'

const { Schema } = mongoose

const ragDeferredSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    recordType: { type: String, enum: RAG_TYPES, required: true },
    recordId: { type: Schema.Types.ObjectId, required: true },
    // Rewritten by every later write: a promotion running at the same time then conflicts and is rerun.
    changedAt: { type: Date, required: true },
  },
  { versionKey: false },
)
ragDeferredSchema.index({ orgId: 1, recordType: 1, recordId: 1 }, { unique: true })

export default mongoose.model('RagDeferred', ragDeferredSchema)
