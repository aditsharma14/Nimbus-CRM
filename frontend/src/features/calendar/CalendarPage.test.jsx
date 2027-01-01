// Calendar: the chosen assignee is saved, and every event of the grid is loaded.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { asMember, makeMember, makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../../tests/server.js'
import { buildMonthGrid } from './calendarDates.js'
import CalendarPage from './CalendarPage.jsx'

const MANAGER = makeUser('manager')
const COLLEAGUE = makeMember('member', { name: 'Mia Member' })
const thisMonth = (day, hour) => new Date(new Date().getFullYear(), new Date().getMonth(), day, hour).toISOString()
const EVENT = {
  _id: 'e1',
  type: 'event',
  title: 'Standup',
  startAt: thisMonth(15, 9),
  assigneeId: { _id: MANAGER.id, name: MANAGER.name },
  updatedAt: '2026-10-01T00:00:00.000Z',
}

/** Serves the calendar and records what each save sends. */
function serve(events = []) {
  const sent = { posts: [], patches: [] }
  server.use(
    http.get(`${API}/activities`, () => page(events)),
    http.get(`${API}/org/members`, () => ok([asMember(MANAGER), COLLEAGUE])),
    http.post(`${API}/activities`, async ({ request }) => {
      sent.posts.push(await request.json())
      return ok(EVENT)
    }),
    http.patch(`${API}/activities/:id`, async ({ request }) => {
      sent.patches.push(await request.json())
      return ok(EVENT)
    }),
  )
  return sent
}

async function assign(user, dialog, name) {
  await user.click(dialog.getByRole('combobox', { name: 'Assignee' }))
  await user.click(await screen.findByRole('option', { name }))
}

describe('the calendar sends the chosen assignee', () => {
  it('on create', async () => {
    const sent = serve()
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click((await screen.findAllByRole('button', { name: /^15\b/ }))[0])
    const dialog = within(await screen.findByRole('dialog', { name: 'New event' }))
    await user.type(dialog.getByLabelText('Title'), 'Call')
    await assign(user, dialog, 'Mia Member')
    await user.click(dialog.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(sent.posts).toHaveLength(1))
    expect(sent.posts[0]).toMatchObject({ type: 'event', title: 'Call', assigneeId: COLLEAGUE._id })
  })

  it('on edit, when it changed, and nothing else', async () => {
    const sent = serve([EVENT])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click(await screen.findByText('Standup'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit event' }))
    await assign(user, dialog, 'Mia Member')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent.patches).toHaveLength(1)
    expect(sent.patches[0]).toEqual({ assigneeId: COLLEAGUE._id, ifUpdatedAt: EVENT.updatedAt })
  })

  it('not on edit when it did not change', async () => {
    const sent = serve([EVENT])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click(await screen.findByText('Standup'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit event' }))
    await user.type(dialog.getByLabelText('Title'), ' moved')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent.patches).toHaveLength(1))
    expect(sent.patches[0]).toEqual({ title: 'Standup moved', ifUpdatedAt: EVENT.updatedAt })
  })
})

const eventAt = (i, startAt) => ({
  _id: `ev${i}`,
  type: 'event',
  title: `Event ${i}`,
  startAt,
  assigneeId: MANAGER.id,
  updatedAt: EVENT.updatedAt,
})

/** As the API lists events: the date range (both ends inclusive), then pages of at most `limit`. */
function serveRange(events) {
  const requests = []
  server.use(
    http.get(`${API}/activities`, ({ request }) => {
      const q = Object.fromEntries(new URL(request.url).searchParams)
      requests.push(q)
      const rows = events.filter((e) => e.startAt >= q.dateFrom && e.startAt <= q.dateTo)
      const [number, limit] = [Number(q.page ?? 1), Number(q.limit)]
      const items = rows.slice((number - 1) * limit, number * limit)
      return ok(items, { page: number, limit, total: rows.length, hasMore: number * limit < rows.length })
    }),
  )
  return requests
}

describe('the calendar loads every event of the grid', () => {
  it('shows an event later than midnight on the last day of the grid', async () => {
    const now = new Date()
    const last = buildMonthGrid(new Date(now.getFullYear(), now.getMonth(), 1))[41]
    last.setHours(11, 0, 0, 0)
    serveRange([eventAt(1, last.toISOString())])
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    expect(await screen.findByText('Event 1')).toBeInTheDocument()
  })

  it('loads more than one page, 100 at a time', async () => {
    const requests = serveRange(Array.from({ length: 101 }, (_, i) => eventAt(i + 1, thisMonth(15, 9))))
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    expect(await screen.findByText('+98 more')).toBeInTheDocument()
    expect(requests.map((r) => [r.page, r.limit])).toEqual([
      ['1', '100'],
      ['2', '100'],
    ])
    expect(screen.queryByText(/Only the first/)).toBeNull()
  })

  it('stops at 1,000 events and says that the rest are not shown', async () => {
    const requests = serveRange(Array.from({ length: 1001 }, (_, i) => eventAt(i + 1, thisMonth(15, 9))))
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    const notice = await screen.findByText(/Only the first/, {}, { timeout: 10_000 })
    expect(notice).toHaveTextContent('Only the first 1,000 of 1,001 events in this view are shown.')
    expect(notice).toHaveAttribute('role', 'status')
    expect(requests).toHaveLength(10)
  }, 15_000)
})

describe('the calendar opens every event of a day', () => {
  const TITLES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']
  const busy = () => serve(TITLES.map((title, i) => ({ ...eventAt(i, thisMonth(15, 9 + i)), title })))
  const render = async () => {
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await screen.findByRole('button', { name: 'Alpha' })
    return user
  }
  const editing = async (title) => {
    const dialog = await screen.findByRole('dialog', { name: 'Edit event' })
    expect(within(dialog).getByLabelText('Title')).toHaveValue(title)
  }
  const tabTo = async (user, element) => {
    for (let i = 0; i < 80 && document.activeElement !== element; i += 1) await user.tab()
    expect(element).toHaveFocus()
  }

  it('events and "+N more" are buttons of their own, not inside the day button', async () => {
    busy()
    await render()
    for (const name of ['Alpha', 'Bravo', 'Charlie', /^\+2 more/]) {
      expect(screen.getByRole('button', { name }).parentElement.closest('button')).toBeNull()
    }
  })

  it('by mouse: the three in the cell, and all five behind "+2 more"', async () => {
    busy()
    const user = await render()
    for (const title of TITLES.slice(0, 3)) {
      await user.click(screen.getByRole('button', { name: title }))
      await editing(title)
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
    }
    await user.click(screen.getByRole('button', { name: /^\+2 more/ }))
    const list = await screen.findByRole('dialog', { name: /^Events on / })
    for (const title of TITLES) {
      await user.click(within(list).getByRole('button', { name: new RegExp(title) }))
      await editing(title)
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
    }
    expect(screen.queryByRole('dialog', { name: 'New event' })).toBeNull()
  }, 20_000)

  it('by keyboard: the same, and focus comes back to the event that was opened', async () => {
    busy()
    const user = await render()
    for (const title of TITLES.slice(0, 3)) {
      const button = screen.getByRole('button', { name: title })
      await tabTo(user, button)
      await user.keyboard('{Enter}')
      await editing(title)
      await user.keyboard('{Escape}')
      await waitFor(() => expect(button).toHaveFocus())
    }
    const more = screen.getByRole('button', { name: /^\+2 more/ })
    await tabTo(user, more)
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('dialog', { name: /^Events on / })
    for (const title of TITLES) {
      const item = within(list).getByRole('button', { name: new RegExp(title) })
      await tabTo(user, item)
      await user.keyboard('{Enter}')
      await editing(title)
      await user.keyboard('{Escape}')
      await waitFor(() => expect(item).toHaveFocus())
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(more).toHaveFocus())
  }, 30_000)
})

/** A save that someone else got to first; their version assigns the event to Mia. */
function serveConflict(record, theirs) {
  serve([record])
  server.use(
    http.patch(`${API}/activities/:id`, () => fail(409, 'STALE_SAVE', 'Someone else saved this first.')),
    http.get(`${API}/activities/:id`, () => ok({ ...record, ...theirs, updatedAt: '2026-10-02T00:00:00.000Z' })),
  )
}

describe('a save conflict over the assignee', () => {
  it.each([
    ['as a populated record', { _id: COLLEAGUE._id, name: 'Mia Member' }, 'Mia Member'],
    ['as a bare id', COLLEAGUE._id, 'Mia Member'],
    ['of someone no longer a member', '60a0000000000000000000ff', 'Unknown member'],
  ])('shows "Assignee" and names, theirs %s', async (_how, assigneeId, theirName) => {
    serveConflict(EVENT, { assigneeId })
    server.use(http.get(`${API}/org/members`, () => ok([asMember(MANAGER), COLLEAGUE, makeMember('admin')])))
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click(await screen.findByText('Standup'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit event' }))
    await assign(user, dialog, 'The admin')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    const row = await dialog.findByRole('row', { name: /^Assignee/ })
    await waitFor(() =>
      expect(
        within(row)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      ).toEqual(['Assignee', 'The admin', theirName]),
    )
  })
})

describe('the calendar below md', () => {
  afterEach(() => {
    delete window.matchMedia
  })
  const phone = () => {
    window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })
    const titles = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']
    serve([
      ...titles.map((title, i) => ({ ...eventAt(i, thisMonth(15, 9 + i)), title })),
      { ...eventAt(9, thisMonth(16, 9)), title: 'Solo' },
    ])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    return user
  }

  it('shows one button per day with its count, and no event titles', async () => {
    phone()
    expect(await screen.findByRole('button', { name: /^5 events on / })).toHaveTextContent('5 events')
    expect(screen.getByRole('button', { name: /^1 event on / })).toHaveTextContent('1 event')
    expect(screen.queryByText('Alpha')).toBeNull()
    expect(screen.queryByText('Solo')).toBeNull()
    expect(screen.queryByText(/more$/)).toBeNull()
  })

  it('opens the day’s list from the count, and every event from the list', async () => {
    const user = phone()
    await user.click(await screen.findByRole('button', { name: /^1 event on / }))
    const list = await screen.findByRole('dialog', { name: /^Events on / })
    await user.click(within(list).getByRole('button', { name: /Solo/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit event' })
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Solo')
  })

  it('still creates an event from the day itself', async () => {
    const user = phone()
    await screen.findByRole('button', { name: /^5 events on / })
    await user.click(screen.getAllByRole('button', { name: /^15, new event/ })[0])
    expect(await screen.findByRole('dialog', { name: 'New event' })).toBeInTheDocument()
  })
})
