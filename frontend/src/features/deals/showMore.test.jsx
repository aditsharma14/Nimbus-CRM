// The board's "Show more" across reloads and owner filters: the cursor belongs to the cards it follows.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../../tests/server.js'
import { queryClient } from '../../lib/queryClient.js'
import PipelinePage from './PipelinePage.jsx'

const wide = () => {
  window.matchMedia = (query) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })
}
afterEach(() => {
  delete window.matchMedia
})

const ASHA = '60a000000000000000000001'
const DEALS = Array.from({ length: 70 }, (_, i) => ({
  _id: `d${i + 1}`,
  title: `Card ${i + 1}`,
  value: 1,
  currency: 'USD',
  stageKey: 'new',
  status: 'open',
  ownerId: ASHA,
}))

/**
 * One stage of 70 deals. As the API: the board holds the newest cards (2 here), the list pages by a cursor, and a cursor
 * from another owner filter is a 400. `hold` delays list answers until released.
 */
function serve() {
  const state = { hold: null }
  server.use(
    http.get(`${API}/deals/board`, () =>
      ok({
        stages: [{ key: 'new', label: 'New', order: 0, closes: null, count: 70, totals: [], deals: DEALS.slice(0, 2) }],
        orphans: { count: 0, totals: [], deals: [] },
      }),
    ),
    http.get(`${API}/deals`, async ({ request }) => {
      const q = new URL(request.url).searchParams
      if (!q.has('stageKey')) return page([])
      await state.hold
      const owner = q.get('ownerId') ?? 'all'
      const [from, offset] = (q.get('cursor') ?? `${owner}:0`).split(':')
      if (from !== owner) return fail(400, 'INVALID_CURSOR', 'This cursor is not valid for this list.')
      const end = Number(offset) + Number(q.get('limit'))
      return ok(DEALS.slice(Number(offset), end), { hasMore: true, nextCursor: `${owner}:${end}` })
    }),
    http.get(`${API}/org/members`, () => ok([{ _id: ASHA, name: 'Asha Owner', role: 'owner' }])),
    http.get(`${API}/org/pipeline-stages`, () => ok([{ key: 'new', label: 'New', order: 0, closes: null }])),
  )
  return state
}

const shown = () => within(screen.getByTestId('board')).queryAllByText(/^Card \d+$/).length
const showMore = (user) => user.click(screen.getByRole('button', { name: /^Show more/ }))
/** The cards are the newest `n`, none skipped. */
const expectFirst = async (n) => {
  await waitFor(() => expect(shown()).toBe(n))
  const titles = within(screen.getByTestId('board'))
    .getAllByText(/^Card \d+$/)
    .map((el) => el.textContent)
  expect(titles).toEqual(DEALS.slice(0, n).map((d) => d.title))
}
const open = async () => {
  wide()
  const user = userEvent.setup()
  renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
  await screen.findByTestId('board')
  return user
}
const reload = () => queryClient.invalidateQueries({ queryKey: ['deals', 'board'] })

describe('the board’s "Show more"', () => {
  it('skips no card after the board reloads', async () => {
    serve()
    const user = await open()
    await showMore(user)
    await expectFirst(22)
    await reload()
    await expectFirst(2)
    await showMore(user)
    await expectFirst(22)
  })

  it('skips no card when the board reloads while a page is on its way', async () => {
    const state = serve()
    const user = await open()
    await showMore(user)
    await expectFirst(22)
    let release
    state.hold = new Promise((resolve) => (release = resolve))
    await showMore(user) // cards 23 to 42
    await reload()
    await expectFirst(2)
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Show more/ })).toBeEnabled())
    await expectFirst(2) // the late page would have left a hole
    state.hold = null
    await showMore(user)
    await expectFirst(22)
  })

  it('does not fail after the owner filter changes', async () => {
    serve()
    const user = await open()
    const owner = () => screen.getByRole('combobox', { name: 'Owner' })
    await screen.findByRole('option', { name: 'Asha Owner' })
    await user.selectOptions(owner(), 'Asha Owner')
    await screen.findByTestId('board')
    await showMore(user)
    await expectFirst(22)
    await user.selectOptions(owner(), 'All owners') // cached: the board stays on screen
    await expectFirst(2)
    await showMore(user)
    await expectFirst(22)
    expect(screen.queryByText(/^Could not load more deals/)).toBeNull()
    await user.selectOptions(owner(), 'Asha Owner')
    await expectFirst(22) // each filter keeps its own place
    await showMore(user)
    await expectFirst(42)
  })
})
