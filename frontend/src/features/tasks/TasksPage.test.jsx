// Tasks: opens on my open tasks, with status and assignee filters kept in the URL.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { asMember, makeMember, makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import { toastRegion } from '../../../tests/toast.js'
import TasksPage from './TasksPage.jsx'

const MANAGER = makeUser('manager')
const COLLEAGUE = makeMember('member', { name: 'Mia Member' })
const TASK = { _id: 't1', type: 'task', title: 'Call back', status: 'open', assigneeId: MANAGER.id }

/** Serves `tasks(query)` and records each list request's query. */
function serve(tasks = () => [TASK]) {
  const requests = []
  server.use(
    http.get(`${API}/org/members`, () => ok([asMember(MANAGER), COLLEAGUE])),
    http.get(`${API}/activities`, ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams)
      requests.push(query)
      const { items, total } = paged(tasks(query), query)
      return ok(items, { page: Number(query.page), limit: 20, total, hasMore: Number(query.page) * 20 < total })
    }),
  )
  return requests
}
const paged = (rows, { page }) => ({ items: rows.slice((page - 1) * 20, page * 20), total: rows.length })

function Where() {
  return <output data-testid="where">{useLocation().search}</output>
}
const open = (route = '/tasks') => {
  const user = userEvent.setup()
  renderWithProviders(
    <>
      <TasksPage />
      <Where />
    </>,
    { session: MANAGER, route },
  )
  return user
}
const BASE = { type: 'task', page: '1', limit: '20' }
const last = (requests) => requests.at(-1)

describe('the task list', () => {
  it('asks for my open tasks by default', async () => {
    const requests = serve()
    open()
    await screen.findByText('Call back')
    expect(requests[0]).toEqual({ ...BASE, status: 'open', assigneeId: MANAGER.id })
  })

  it('filters by status', async () => {
    const requests = serve()
    const user = open()
    await screen.findByText('Call back')
    const status = screen.getByRole('combobox', { name: 'Status' })
    await user.selectOptions(status, 'done')
    await waitFor(() => expect(last(requests)).toEqual({ ...BASE, status: 'done', assigneeId: MANAGER.id }))
    expect(screen.getByTestId('where')).toHaveTextContent('?status=done')
    await user.selectOptions(status, 'all')
    await waitFor(() => expect(last(requests)).toEqual({ ...BASE, assigneeId: MANAGER.id }))
  })

  it("shows everyone's tasks in one click, and mine again in one click", async () => {
    const requests = serve()
    const user = open()
    await screen.findByText('Call back')
    await user.click(screen.getByRole('button', { name: 'Everyone' }))
    await waitFor(() => expect(last(requests)).toEqual({ ...BASE, status: 'open' }))
    expect(screen.getByTestId('where')).toHaveTextContent('?assignee=all')
    expect(screen.getByRole('button', { name: 'Everyone' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'My tasks' }))
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^$/))
    expect(screen.getByRole('button', { name: 'My tasks' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('filters by one colleague', async () => {
    const requests = serve()
    const user = open()
    await screen.findByRole('option', { name: 'Mia Member' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Assignee' }), 'Mia Member')
    await waitFor(() => expect(last(requests)).toEqual({ ...BASE, status: 'open', assigneeId: COLLEAGUE._id }))
    expect(screen.getByTestId('where')).toHaveTextContent(`?assignee=${COLLEAGUE._id}`)
  })

  it('reads the filters from the URL', async () => {
    const requests = serve()
    open('/tasks?status=done&assignee=all')
    await screen.findByText('Call back')
    expect(requests[0]).toEqual({ ...BASE, status: 'done' })
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('done')
  })

  it('ignores a value the API would refuse', async () => {
    const requests = serve()
    open('/tasks?status=nope&assignee=someone')
    await screen.findByText('Call back')
    expect(requests[0]).toEqual({ ...BASE, status: 'open', assigneeId: MANAGER.id })
  })

  it('goes back a page when the last task on it is finished', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...TASK, _id: `t${i}`, title: `Task ${i}` }))
    serve(() => rows)
    server.use(
      http.patch(`${API}/activities/:id/toggle-status`, () => {
        rows.pop()
        return ok(TASK)
      }),
    )
    const user = open()
    await screen.findByText('Task 0')
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Task 20')
    await user.click(screen.getByRole('button', { name: 'Mark as done' }))
    expect(await screen.findByText('Task 0')).toBeInTheDocument()
  })
})

describe('a save conflict over the assignee', () => {
  it('shows "Assignee" and names on both sides', async () => {
    serve()
    server.use(
      http.patch(`${API}/activities/:id`, () => fail(409, 'STALE_SAVE', 'Someone else saved this first.')),
      http.get(`${API}/activities/:id`, () => ok({ ...TASK, assigneeId: '60a0000000000000000000ff' })),
    )
    const user = open()
    await user.click(await screen.findByRole('cell', { name: 'Call back' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit task' }))
    await user.click(dialog.getByRole('combobox', { name: 'Assignee' }))
    await user.click(await screen.findByRole('option', { name: 'Mia Member' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    const row = await dialog.findByRole('row', { name: /^Assignee/ })
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Assignee', 'Mia Member', 'Unknown member'])
  })
})

describe('a saved task that the filters hide', () => {
  /** Saves answer with the whole record, as the API does. */
  function serveSaves() {
    const requests = serve()
    server.use(
      http.post(`${API}/activities`, async ({ request }) =>
        ok({ _id: 't2', status: 'open', assigneeId: MANAGER.id, ...(await request.json()) }),
      ),
      http.patch(`${API}/activities/:id`, async ({ request }) => ok({ ...TASK, ...(await request.json()) })),
    )
    return requests
  }
  const save = async (user, { title, assignee, button }) => {
    const dialog = within(await screen.findByRole('dialog'))
    if (title) await user.type(dialog.getByLabelText('Title'), title)
    if (assignee) {
      await user.click(dialog.getByRole('combobox', { name: 'Assignee' }))
      await user.click(await screen.findByRole('option', { name: assignee }))
    }
    await user.click(dialog.getByRole('button', { name: button }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  const showAll = async () => (await toastRegion()).getByRole('button', { name: 'Show everyone’s tasks' })

  it('says who it was saved for after a create, and shows it in one click', async () => {
    const requests = serveSaves()
    const user = open()
    await screen.findByText('Call back')
    await user.click(screen.getByRole('button', { name: 'New task' }))
    await save(user, { title: 'Send quote', assignee: 'Mia Member', button: 'Create' })
    expect((await toastRegion()).getByText('Task saved for Mia Member')).toBeInTheDocument()
    await user.click(await showAll())
    await waitFor(() => expect(last(requests)).toEqual({ ...BASE, status: 'open' }))
    expect(screen.getByTestId('where')).toHaveTextContent('?assignee=all')
  })

  it('does the same after an edit', async () => {
    serveSaves()
    const user = open()
    await user.click(await screen.findByRole('cell', { name: 'Call back' }))
    await save(user, { assignee: 'Mia Member', button: 'Save' })
    expect((await toastRegion()).getByText('Task saved for Mia Member')).toBeInTheDocument()
    await user.click(await showAll())
    expect(screen.getByTestId('where')).toHaveTextContent('?assignee=all')
  })

  it('also lifts the status filter when that is what hides it', async () => {
    const requests = serveSaves()
    const user = open('/tasks?status=done')
    await screen.findByText('Call back')
    await user.click(screen.getByRole('button', { name: 'New task' }))
    await save(user, { title: 'Send quote', button: 'Create' })
    expect((await toastRegion()).getByText('Task saved for you')).toBeInTheDocument()
    await user.click(await showAll())
    await waitFor(() => expect(last(requests)).toEqual(BASE))
  })

  it('says nothing when the saved task is still in the list', async () => {
    serveSaves()
    const user = open()
    await screen.findByText('Call back')
    await user.click(screen.getByRole('button', { name: 'New task' }))
    await save(user, { title: 'Send quote', button: 'Create' })
    expect(screen.queryByText(/^Task saved/)).toBeNull()
  })
})
