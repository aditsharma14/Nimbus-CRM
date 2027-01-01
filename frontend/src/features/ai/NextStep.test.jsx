// The brief's next step in one click: finish the open task it is about, or save it as a task.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import { NextStep } from './NextStep.jsx'

const LEAD_ID = 'a'.repeat(24)
const TASK_ID = '2'.repeat(24)
const member = makeUser('member')
const task = { id: TASK_ID, kind: 'task', title: 'Send quote', status: 'open', assigneeId: member.id }
const nextAction = { action: 'Complete the open task: Send quote', dueDate: '2026-11-07' }
const cites = [{ claim: nextAction.action, sourceIds: [TASK_ID] }]

const show = (props) =>
  renderWithProviders(
    <NextStep leadId={LEAD_ID} nextAction={nextAction} citations={[]} history={[]} historyReady {...props} />,
    { session: member },
  )

describe('NextStep', () => {
  it('marks the cited open task done in one click, and creates nothing', async () => {
    let toggled = 0
    server.use(
      http.patch(`${API}/activities/${TASK_ID}`, async ({ request }) => {
        expect(await request.json()).toEqual({ status: 'done' })
        toggled += 1
        return ok({ _id: TASK_ID, status: 'done' })
      }),
    )
    const user = userEvent.setup()
    show({ citations: cites, history: [task] })
    await user.click(await screen.findByRole('button', { name: 'Mark "Send quote" done' }))
    await waitFor(() => expect(toggled).toBe(1))
    expect(screen.queryByRole('button', { name: 'Add as task' })).toBeNull()
  })

  it("offers no button for a task that is someone else's", async () => {
    show({ citations: cites, history: [{ ...task, assigneeId: 'f'.repeat(24) }] })
    expect(await screen.findByText(nextAction.action)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('saves a step with no task behind it as a task on this lead', async () => {
    const bodies = []
    server.use(
      http.post(`${API}/activities`, async ({ request }) => {
        bodies.push(await request.json())
        return ok({ _id: TASK_ID }, null, 201)
      }),
    )
    const user = userEvent.setup()
    show({ nextAction: { action: 'Call Ravi to agree on next steps', dueDate: '2026-11-07' } })
    await user.click(await screen.findByRole('button', { name: 'Add as task' }))
    expect(await screen.findByText('Task added')).toBeInTheDocument()
    expect(bodies).toEqual([
      {
        type: 'task',
        title: 'Call Ravi to agree on next steps',
        dueDate: '2026-11-07',
        linkedTo: { entityType: 'lead', entityId: LEAD_ID },
      },
    ])
  })

  it('a step that says to call has the number to tap', async () => {
    show({ nextAction: { action: 'Call Ravi', dueDate: '2026-11-07' }, phone: '+91 98300 55219' })
    expect(await screen.findByRole('link', { name: 'Call +91 98300 55219' })).toHaveAttribute(
      'href',
      'tel:+919830055219',
    )
  })

  const other = { ...task, id: '4'.repeat(24), title: 'Send quote to finance' }

  it('finishes the task the step names, not one whose title is inside it', async () => {
    const done = []
    server.use(
      http.patch(`${API}/activities/:id`, ({ params }) => {
        done.push(params.id)
        return ok({ _id: params.id, status: 'done' })
      }),
    )
    const user = userEvent.setup()
    // The brief even cites the shorter one: the name in the step decides.
    show({
      nextAction: { action: 'Complete the open task: Send quote to finance', dueDate: '2026-11-07' },
      citations: [{ claim: 'Complete the open task: Send quote to finance', sourceIds: [TASK_ID] }],
      history: [task, other],
    })
    await user.click(await screen.findByRole('button', { name: 'Mark "Send quote to finance" done' }))
    await waitFor(() => expect(done).toEqual([other.id]))
  })

  it('a step that only cites or mentions a task never offers to finish it', async () => {
    const action = 'Call Ravi before you send quote documents'
    show({
      nextAction: { action, dueDate: '2026-11-07' },
      citations: [{ claim: action, sourceIds: [TASK_ID] }],
      history: [task],
    })
    expect(await screen.findByRole('button', { name: 'Add as task' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Mark/ })).toBeNull()
  })

  it('two open tasks with the same name and nothing to tell them apart: no button to finish either', async () => {
    show({ history: [task, { ...task, id: '5'.repeat(24) }] })
    expect(await screen.findByText(/2 open tasks have this name/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('waits for the history before offering anything, so a task is not added twice', async () => {
    show({ historyReady: false })
    expect(await screen.findByRole('button', { name: 'Add as task' })).toBeDisabled()
  })

  it('a double tap adds one task', async () => {
    let posts = 0
    server.use(
      http.post(`${API}/activities`, async () => {
        posts += 1
        await delay(50)
        return ok({ _id: TASK_ID }, null, 201)
      }),
    )
    const user = userEvent.setup()
    show({ nextAction: { action: 'Send a brochure', dueDate: '2026-11-07' } })
    await user.dblClick(await screen.findByRole('button', { name: 'Add as task' }))
    expect(await screen.findByText('Task added')).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  it('after a failure it says so, and the retry carries the same Idempotency-Key', async () => {
    const keys = []
    server.use(
      http.post(`${API}/activities`, ({ request }) => {
        keys.push(request.headers.get('idempotency-key'))
        return keys.length === 1 ? fail(500, 'INTERNAL_ERROR', 'boom') : ok({ _id: TASK_ID }, null, 201)
      }),
    )
    const user = userEvent.setup()
    show({ nextAction: { action: 'Send a brochure', dueDate: '2026-11-07' } })
    await user.click(await screen.findByRole('button', { name: 'Add as task' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add as task' }))
    expect(await screen.findByText('Task added')).toBeInTheDocument()
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(keys[1]).toBe(keys[0])
  })

  it('a refused "Mark done" shows why and can be tried again', async () => {
    server.use(
      http.patch(`${API}/activities/${TASK_ID}`, () => fail(403, 'FORBIDDEN', 'You can only change records you own.')),
    )
    const user = userEvent.setup()
    show({ history: [task] })
    await user.click(await screen.findByRole('button', { name: 'Mark "Send quote" done' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You can only change records you own.')
    expect(screen.getByRole('button', { name: 'Mark "Send quote" done' })).toBeEnabled()
  })
})
