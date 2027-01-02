// The demo's GET /deals/quiet: the rules of backend/src/services/quietDealsService.js over the in-memory data.

export const QUIET_DAYS = 14
const LIMIT = 20
const DAY_MS = 86_400_000

/** Dates a record that is done and undated, and forgets the date of one that is not (models/Activity.js). */
export function dateCompletion(record, when) {
  if (record.status === 'done') record.completedAt ??= when
  else delete record.completedAt
  return record
}

/** When a completed activity happened (as quietDealsService.happenedAt); null if it is dated ahead. */
function happenedAt(activity, now) {
  if (activity.type === 'task' || !activity.startAt) return activity.completedAt ?? activity.createdAt
  return activity.startAt <= now ? activity.startAt : null
}

export function quietDeals(db, params, now) {
  const at = now.toISOString()
  const cutoff = new Date(now.getTime() - QUIET_DAYS * DAY_MS).toISOString()
  const ownerId = params.get('ownerId') || undefined
  const latest = (deal) =>
    [
      deal.updatedAt,
      ...db.notes
        .filter((n) => n.entityType === 'deal' && n.entityId === deal._id && n.createdAt <= at)
        .map((n) => n.createdAt),
      ...db.activities
        .filter((a) => a.linkedTo?.entityType === 'deal' && a.linkedTo.entityId === deal._id && a.status === 'done')
        .map((a) => happenedAt(a, at)),
    ]
      .filter(Boolean)
      .sort()
      .at(-1)
  const quiet = db.deals
    .filter((d) => d.status === 'open' && (ownerId === undefined || d.ownerId === ownerId))
    .map(({ _id, title, value, currency, stageKey, ownerId: owner, ...d }) => ({
      _id,
      title,
      value,
      currency,
      stageKey,
      ownerId: owner,
      lastActivityAt: latest({ _id, updatedAt: d.updatedAt }),
    }))
    .filter((d) => d.lastActivityAt < cutoff)
    .sort((a, b) => a.lastActivityAt.localeCompare(b.lastActivityAt))
  return [{ quietDays: QUIET_DAYS, total: quiet.length, truncated: false, deals: quiet.slice(0, LIMIT) }]
}
