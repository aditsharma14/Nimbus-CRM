// What counts as "needs you today": lateness by calendar day, quiet deals, and the order of each list.
import { describe, expect, it } from 'vitest'

import { buildToday, dayDiff, todayRange } from './todayModel.js'

const NOW = new Date(2027, 0, 4, 9, 30)
const at = (days, hour = 10) => new Date(2027, 0, 4 + days, hour).toISOString()
const task = (id, days) => ({ _id: id, type: 'task', title: id, dueDate: at(days) })

describe('dayDiff', () => {
  it('counts calendar days, not 24-hour spans', () => {
    expect(dayDiff(at(-1, 23), NOW)).toBe(-1)
    expect(dayDiff(at(0, 0), NOW)).toBe(0)
    expect(dayDiff(at(1, 0), NOW)).toBe(1)
  })
})

describe('todayRange', () => {
  it('runs from the start of today to the end of the seventh day after', () => {
    expect(todayRange(NOW)).toEqual({
      from: new Date(2027, 0, 4).toISOString(),
      to: new Date(2027, 0, 11, 23, 59, 59, 999).toISOString(),
    })
  })
})

describe('buildToday', () => {
  it('splits overdue from today, each in time order; later days are "coming up"', () => {
    const result = buildToday(
      {
        tasks: [task('today', 0), task('late', -3), task('later', 2)],
        events: [
          { _id: 'call', type: 'call', title: 'call', startAt: at(0, 8) },
          { _id: 'expo', type: 'event', title: 'expo', startAt: at(5) },
          // A task with a start time is already in `tasks`: never listed twice.
          { _id: 'today', type: 'task', title: 'today', startAt: at(0) },
        ],
      },
      NOW,
    )
    expect(result.overdue.map((i) => [i.record._id, i.days])).toEqual([['late', -3]])
    expect(result.today.map((i) => i.record._id)).toEqual(['call', 'today'])
    expect(result.upcoming.map((i) => i.record._id)).toEqual(['later', 'expo'])
  })

  it('a quiet deal carries the days since anything last happened, in the order the API gave', () => {
    const deals = [
      { _id: 'silent', lastActivityAt: at(-40) },
      { _id: 'quiet', lastActivityAt: at(-14) },
    ]
    expect(buildToday({ quiet: deals }, NOW).quiet.map((i) => [i.record._id, i.days])).toEqual([
      ['silent', 40],
      ['quiet', 14],
    ])
  })

  it('new leads carry how long they have waited', () => {
    const result = buildToday({ leads: [{ _id: 'l1', createdAt: at(-2) }] }, NOW)
    expect(result.leads).toEqual([{ record: { _id: 'l1', createdAt: at(-2) }, days: 2 }])
  })
})
