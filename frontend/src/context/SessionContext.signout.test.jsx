// Signing out while the server cannot be reached: no reload restores the session, and the server is told later (NX-13).
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, fail, ok, server } from '../../tests/server.js'
import { useSession } from './useSession.js'

function mount(options) {
  const ref = { current: null }
  function Probe() {
    const session = useSession()
    ref.current = session
    if (session.isBootstrapping) return <p>booting</p>
    return <p>{session.user ? `signed in as ${session.user.name}` : 'guest'}</p>
  }
  return { ...renderWithProviders(<Probe />, options), session: () => ref.current }
}

/** POST /auth/logout: unreachable until `reachable` is set; counts what arrives. */
function logoutServer() {
  const state = { reachable: false, attempts: 0, revoked: 0 }
  server.use(
    http.post(`${API}/auth/logout`, () => {
      state.attempts += 1
      if (!state.reachable) return HttpResponse.error()
      state.revoked += 1
      return ok(null)
    }),
  )
  return state
}

const NOTICE = /server has not confirmed it yet/
afterEach(() => localStorage.clear())

describe('a sign-out that does not reach the server', () => {
  it('says so, and a reload stays signed out without asking for a new token', async () => {
    const owner = makeUser('owner')
    logoutServer()
    const first = mount({ session: owner })
    await screen.findByText('signed in as The owner')
    await act(() => first.session().logout())
    expect(screen.getByText('guest')).toBeInTheDocument()
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    first.unmount()

    const reload = mount({ session: owner })
    expect(await screen.findByText('guest')).toBeInTheDocument()
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    expect(reload.refreshCalls.count).toBe(0)
  })

  it('is finished when the connection returns', async () => {
    const state = logoutServer()
    const view = mount({ session: makeUser('owner') })
    await screen.findByText('signed in as The owner')
    await act(() => view.session().logout())

    state.reachable = true
    act(() => window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull())
    expect(state.revoked).toBe(1)
    expect(screen.getByText('guest')).toBeInTheDocument()
  })

  it('a new sign-in clears the mark; a failed one does not', async () => {
    const owner = makeUser('owner')
    const state = logoutServer()
    const view = mount({ session: owner })
    await screen.findByText('signed in as The owner')
    await act(() => view.session().logout())

    server.use(http.post(`${API}/auth/login`, () => fail(401, 'INVALID_CREDENTIALS', 'No.')))
    await act(() =>
      view
        .session()
        .login({ email: 'a@b.test', password: 'x' })
        .catch(() => {}),
    )
    expect(screen.getByText(NOTICE)).toBeInTheDocument()

    server.use(http.post(`${API}/auth/login`, () => ok({ accessToken: 't', user: owner })))
    await act(() => view.session().login({ email: 'a@b.test', password: 'x' }))
    expect(screen.queryByText(NOTICE)).toBeNull()
    const attempts = state.attempts
    act(() => window.dispatchEvent(new Event('online')))
    expect(state.attempts).toBe(attempts) // nothing left that would end the new session
  })

  it('a sign-out the server confirms leaves no mark and no notice', async () => {
    const state = logoutServer()
    state.reachable = true
    const view = mount({ session: makeUser('owner') })
    await screen.findByText('signed in as The owner')
    await act(() => view.session().logout())
    expect(screen.getByText('guest')).toBeInTheDocument()
    expect(screen.queryByText(NOTICE)).toBeNull()
    expect(localStorage.length).toBe(0)
  })
})
