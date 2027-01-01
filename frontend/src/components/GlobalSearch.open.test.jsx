// Choosing a search result shows that record, not just its list (NX-03).
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, server } from '../../tests/server.js'
import GlobalSearch from './GlobalSearch.jsx'

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{`${pathname}${search}`}</p>
}

describe('GlobalSearch results', () => {
  it.each([
    ['leads', { _id: 'l1', name: 'Zenith Lead' }, 'Zenith Lead', '/leads/l1'],
    ['contacts', { _id: 'c1', name: 'Zenith Person' }, 'Zenith Person', '/contacts?open=c1'],
    ['companies', { _id: 'o1', name: 'Zenith Traders' }, 'Zenith Traders', '/companies?open=o1'],
    ['deals', { _id: 'd1', title: 'Zenith Renewal' }, 'Zenith Renewal', '/deals?open=d1'],
  ])('%s: choosing one goes to that record', async (group, item, text, address) => {
    server.use(
      http.get(`${API}/search`, () => ok({ leads: [], contacts: [], companies: [], deals: [], [group]: [item] })),
    )
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <GlobalSearch isOpen onClose={() => {}} />
        <Where />
      </>,
      { session: makeUser('member') },
    )

    await user.type(await screen.findByPlaceholderText('Search leads, contacts, companies, deals…'), 'zen')
    await user.click(await screen.findByRole('button', { name: text }))

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(address))
    expect(screen.getByTestId('where').textContent).toBe(address)
  })
})
