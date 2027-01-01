// @ts-check
// Schema plugin (NX-04): keeps searchName and searchTerms in step with the name (a deal's title) and email, in the same
// write. They are storage, not API: not selected on reads and stripped from JSON, so no response or event carries them.
import { searchFields } from '../utils/searchTerms.js'

/**
 * @param {import('mongoose').Schema} schema
 * @param {{ nameField: 'name' | 'title' }} options
 */
export function searchable(schema, { nameField }) {
  const sources = [nameField, ...(schema.path('email') ? ['email'] : [])]
  schema.add({
    searchName: { type: String, select: false },
    searchTerms: { type: [String], select: false, default: undefined },
  })
  schema.index({ orgId: 1, searchTerms: 1 })
  schema.index({ orgId: 1, searchName: 1 })

  const prior = /** @type {{ transform?: Function } | undefined} */ (schema.get('toJSON'))?.transform
  schema.set('toJSON', {
    transform: (
      /** @type {unknown} */ doc,
      /** @type {Record<string, unknown>} */ ret,
      /** @type {unknown} */ options,
    ) => {
      prior?.(doc, ret, options)
      delete ret.searchName
      delete ret.searchTerms
      return ret
    },
  })

  // create, insertMany, save.
  schema.pre('validate', function setOnSave() {
    if (!this.isNew && !sources.some((field) => this.isModified(field))) return
    this.set(searchFields(Object.fromEntries(sources.map((field) => [field, this.get(field)]))))
  })

  // The conditional updates (the CRUD factory's). A change of the name alone needs the stored email, and the other way
  // round: it is read with the update's own filter and session, so inside a transaction a write in between conflicts.
  schema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], async function setOnUpdate() {
    const update = /** @type {Record<string, unknown> & { $set?: object, $unset?: object }} */ (this.getUpdate() ?? {})
    const set = /** @type {Record<string, unknown>} */ ({ ...update, ...update.$set })
    const unset = update.$unset ?? {}
    const changed = sources.filter((field) => field in set || field in unset)
    if (!changed.length) return
    if (/** @type {{ op?: string }} */ (/** @type {unknown} */ (this)).op === 'updateMany')
      throw new Error(`searchable: updateMany cannot change ${changed.join(', ')}`)
    let record = {}
    if (changed.length < sources.length) {
      const stored = await this.model
        .findOne(this.getFilter())
        .select(sources.join(' '))
        .session(this.getOptions().session ?? null)
        .lean()
      if (!stored) return // nothing matches, so the update changes nothing either
      record = stored
    }
    const merged = Object.fromEntries(
      sources.map((field) => [
        field,
        field in unset ? undefined : (set[field] ?? /** @type {Record<string, unknown>} */ (record)[field]),
      ]),
    )
    this.set(searchFields(merged))
  })
}
