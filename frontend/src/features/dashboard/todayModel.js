// @ts-check
// Turns the API's records into the rep's day: what is late or due today, who is waiting, which deals went quiet.

const AHEAD_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

/** @typedef {{ _id: string, type?: string, dueDate?: string, startAt?: string, createdAt?: string, updatedAt?: string }} Rec */
/** @typedef {{ record: any, days: number, at: string }} DatedItem */

/** @param {Date} d */
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/**
 * Calendar days from today to `value` in the viewer's timezone: -1 is yesterday. Rounded, so a 23-hour day is one day.
 * @param {string | Date} value
 * @param {Date} now
 */
export const dayDiff = (value, now) =>
  Math.round((startOfDay(new Date(value)).getTime() - startOfDay(now).getTime()) / DAY_MS)

/** The window the dashboard asks the API for: from today's start to the end of the seventh day after. @param {Date} now */
export function todayRange(now) {
  const from = startOfDay(now)
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + AHEAD_DAYS, 23, 59, 59, 999)
  return { from: from.toISOString(), to: to.toISOString() }
}

/**
 * `quiet` is GET /deals/quiet's list: which deals, and their order, are the server's answer.
 * @param {{ tasks?: Rec[], events?: Rec[], leads?: Rec[], quiet?: (Rec & { lastActivityAt: string })[] }} data
 * @param {Date} now
 */
export function buildToday({ tasks = [], events = [], leads = [], quiet = [] }, now) {
  const dated = [
    ...tasks.map((record) => ({ record, at: record.dueDate })),
    // A task with a start time is already in `tasks`.
    ...events.filter((e) => e.type !== 'task').map((record) => ({ record, at: record.startAt })),
  ]
    .filter((item) => item.at)
    .map(({ record, at }) => ({ record, at: String(at), days: dayDiff(String(at), now) }))
    .sort((a, b) => a.at.localeCompare(b.at))

  return {
    overdue: dated.filter((i) => i.days < 0),
    today: dated.filter((i) => i.days === 0),
    upcoming: dated.filter((i) => i.days > 0),
    leads: leads.map((record) => ({ record, days: Math.max(0, -dayDiff(String(record.createdAt), now)) })),
    quiet: quiet.map((record) => ({ record, days: -dayDiff(record.lastActivityAt, now) })),
  }
}
