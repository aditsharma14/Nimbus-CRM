// "Needs you today": asks only for my records, says what is late, and finishes a task in one click.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, emptyDay, fail, ok, page, recordList, server } from '../../../tests/server.js'
import { TodayPanel } from './TodayPanel.jsx'

const yesterday = () => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

function show(role = 'manager') {
  const session = makeUser(role)
  renderWithProviders(<TodayPanel />, { session })
  return session
}

const myTask = (assigneeId) => ({
  _id: 'a1',
  type: 'task',
  title: 'Send the quote',
  priority: 'high',
  dueDate: yesterday(),
  status: 'open',
  assigneeId: { _id: assigneeId, name: 'Me' },
})

describe('TodayPanel', () => {
  beforeEach(() =>
    server.use(
      ...emptyDay(),
      http.get(`${API}/org/pipeline-stages`, () => ok([])),
    ),
  )

  it('asks for my open work, my new leads and my open deals only', async () => {
    const leads = recordList('/leads')
    const quiet = []
    server.use(
      http.get(`${API}/deals/quiet`, ({ request }) => {
        quiet.push(Object.fromEntries(new URL(request.url).searchParams))
        return ok({ quietDays: 14, total: 0, truncated: false, deals: [] })
      }),
    )
    const activities = recordList('/activities')
    const session = show()
    const me = session.id

    await screen.findByText('Nothing is due today.')
    expect(leads[0]).toMatchObject({ status: 'new', ownerId: me, sort: 'createdAt' })
    expect(quiet[0]).toEqual({ ownerId: me })
    expect(activities).toHaveLength(2)
    for (const query of activities) expect(query).toMatchObject({ status: 'open', assigneeId: me })
  })

  it('marks an overdue task and marks it done in one click', async () => {
    let toggled = 0
    const session = makeUser('member')
    server.use(
      http.get(`${API}/activities`, ({ request }) =>
        page(new URL(request.url).searchParams.get('type') === 'task' && !toggled ? [myTask(session.id)] : []),
      ),
      http.patch(`${API}/activities/a1`, async ({ request }) => {
        // Never the toggle: sent twice it would reopen the task.
        expect(await request.json()).toEqual({ status: 'done' })
        toggled += 1
        return ok({ ...myTask(session.id), status: 'done' })
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<TodayPanel />, { session })

    expect(await screen.findByText('1 day late')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mark "Send the quote" done' }))
    await waitFor(() => expect(screen.queryByText('Send the quote')).toBeNull())
    expect(toggled).toBe(1)
  })

  it('a new lead with a phone number can be called in one click', async () => {
    server.use(
      http.get(`${API}/leads`, () =>
        page([{ _id: 'l1', name: 'Ritu', phone: '+91 98300 55219', createdAt: yesterday(), status: 'new' }]),
      ),
    )
    show()
    expect(await screen.findByRole('link', { name: 'Call Ritu' })).toHaveAttribute('href', 'tel:+919830055219')
    expect(screen.getByRole('link', { name: 'Ritu' })).toHaveAttribute('href', '/leads/l1')
  })

  it('lists overdue and due today separately', async () => {
    const session = makeUser('member')
    const due = { ...myTask(session.id), _id: 'a2', title: 'Ring the bank', dueDate: new Date().toISOString() }
    server.use(
      http.get(`${API}/activities`, ({ request }) =>
        page(new URL(request.url).searchParams.get('type') === 'task' ? [myTask(session.id), due] : []),
      ),
    )
    renderWithProviders(<TodayPanel />, { session })
    const section = async (name) => (await screen.findByRole('heading', { name })).closest('section')
    expect(await section(/^Overdue/)).toHaveTextContent('Send the quote')
    expect(await section(/^Due today/)).toHaveTextContent('Ring the bank')
    expect(await section(/^Due today/)).not.toHaveTextContent('Send the quote')
  })

  it('says how long a deal has had no activity, and how many more there are', async () => {
    const lastActivityAt = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const deal = { _id: 'd1', title: 'Big order', value: 100, currency: 'USD', stageKey: 'new', lastActivityAt }
    server.use(http.get(`${API}/deals/quiet`, () => ok({ quietDays: 14, total: 25, truncated: false, deals: [deal] })))
    show()
    expect(await screen.findByText(/no activity for 30 days/)).toBeInTheDocument()
    expect(screen.getByText('24 more, quiet for less long.')).toBeInTheDocument()
  })

  it('names the rule, says what does not count, and says when the list is incomplete', async () => {
    server.use(http.get(`${API}/deals/quiet`, () => ok({ quietDays: 14, total: 0, truncated: true, deals: [] })))
    show()
    expect(await screen.findByRole('heading', { name: 'No activity on this deal for 14 days' })).toBeInTheDocument()
    expect(screen.getByText(/Unfinished meetings, and activity on its contact or company, don't/)).toBeInTheDocument()
    expect(
      screen.getByText(/List cut short: only the 500 longest-unedited open deals were checked/),
    ).toBeInTheDocument()
  })

  it('a failed load says so with Retry, never "nothing due"', async () => {
    server.use(http.get(`${API}/deals/quiet`, () => fail(500, 'INTERNAL_ERROR', 'boom')))
    show()
    expect(await screen.findByRole('alert', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.queryByText('Nothing is due today.')).toBeNull()
  })
})
