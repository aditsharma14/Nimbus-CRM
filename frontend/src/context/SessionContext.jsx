// @ts-check
// Auth + active org + role + permission-check state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { api, refreshSession, setAccessToken, setOnUnauthorized } from '../api/client.js'
import { finishSignOut, isSignOutPending, setSignOutPending, signingInWith } from '../api/signOut.js'
import { hasPermission } from '../lib/constants.js'
import { queryClient } from '../lib/queryClient.js'
import { SessionContext } from './sessionContextObject.js'

const sendLogout = () => api.post('/auth/logout', undefined, { timeout: 10_000 })
const RETRY_SIGN_OUT_MS = 15_000

/**
 * @param {{ children: import('react').ReactNode }} props
 * @returns {import('react').JSX.Element}
 */
export function SessionProvider({ children }) {
  const [user, setUser] = useState(/** @type {import('./sessionContextObject.js').SessionUser | null} */ (null))
  // A sign-out still waiting for the server: there is no session to restore, and the screen says so.
  const [isSignOutUnconfirmed, setSignOutUnconfirmed] = useState(isSignOutPending)
  const [isBootstrapping, setIsBootstrapping] = useState(() => !isSignOutPending())
  const applySession = useCallback(
    (
      /** @type {{ accessToken: string, user: import('./sessionContextObject.js').SessionUser }} */ {
        accessToken,
        user: nextUser,
      },
    ) => {
      setAccessToken(accessToken)
      setUser(nextUser)
    },
    [],
  )

  const clearSession = useCallback(() => {
    setAccessToken(null)
    setUser(null)
    queryClient.clear()
  }, [])

  // Silent bootstrap: an httpOnly refresh cookie from a previous visit, if
  // still valid, re-establishes the session without a login screen flash.
  //
  // hasBootstrapped survives React StrictMode's dev-only double-invoke of
  // this effect (mount → cleanup → mount again) because refs persist across
  // that simulated remount. Without it, both invocations would fire their
  // own POST /auth/refresh with the same cookie — refresh tokens rotate on
  // use, so only one of those two calls can succeed, and it's not
  // guaranteed to be the one whose closure is still "current" by the time
  // it resolves. That's a real race, not just a dev-mode oddity (the same
  // thing can happen for real with two browser tabs loading at once), which
  // is why authService.refresh() is also written to fail that second call
  // cleanly instead of crashing — but the best fix is not sending it twice.
  // No `cancelled`-flag cleanup on purpose: SessionProvider wraps the whole
  // app and never unmounts while the page is open. A cancelled flag would be
  // left true by StrictMode's first invocation, so setIsBootstrapping(false)
  // would never run and the app would stay on its spinner.
  const hasBootstrapped = useRef(false)
  useEffect(() => {
    if (hasBootstrapped.current) return
    hasBootstrapped.current = true
    // Signed out, but the server has not heard: nothing to restore, and a page load is a good moment to tell it.
    if (isSignOutPending()) {
      finishSignOut(sendLogout).then((done) => done && setSignOutUnconfirmed(false))
      return
    }

    // Only a 401 means "no session": a busy or unreachable server is asked again (the banner says so) until it answers.
    refreshSession(true)
      .then(applySession, () => {})
      .finally(() => setIsBootstrapping(false))
  }, [applySession])

  useEffect(() => {
    setOnUnauthorized(clearSession)
  }, [clearSession])

  // A server that was down sends no 'online' event, so it is also asked again on a timer.
  useEffect(() => {
    if (!isSignOutUnconfirmed) return undefined
    const retry = () => finishSignOut(sendLogout).then((done) => done && setSignOutUnconfirmed(false))
    window.addEventListener('online', retry)
    const timer = setInterval(retry, RETRY_SIGN_OUT_MS)
    return () => {
      window.removeEventListener('online', retry)
      clearInterval(timer)
    }
  }, [isSignOutUnconfirmed])

  const signIn = useCallback(
    async (/** @type {string} */ path, /** @type {unknown} */ payload) => {
      const { data } = await signingInWith(() => api.post(path, payload))
      if (data.data?.accessToken) {
        setSignOutUnconfirmed(false)
        applySession(data.data)
      }
      return data.data
    },
    [applySession],
  )

  const login = useCallback(
    async (/** @type {{ email: string, password: string }} */ credentials) => {
      await signIn('/auth/login', credentials)
    },
    [signIn],
  )

  const registerOrg = useCallback(
    async (/** @type {Record<string, unknown>} */ payload) => {
      // With email on there is no session yet: the owner confirms the address first (a 202).
      const result = await signIn('/auth/register-org', payload)
      return { verificationRequired: Boolean(result?.verificationRequired) }
    },
    [signIn],
  )

  const acceptInvite = useCallback(
    async (/** @type {Record<string, unknown>} */ payload) => {
      await signIn('/auth/accept-invite', payload)
    },
    [signIn],
  )

  const logout = useCallback(async () => {
    setSignOutPending(true) // before the request: a reload while it is in flight must not restore the session
    const done = await finishSignOut(sendLogout)
    setSignOutUnconfirmed(!done)
    clearSession()
  }, [clearSession])

  const can = useCallback(
    (/** @type {string} */ resource, /** @type {string} */ action) =>
      user ? hasPermission(user.role, resource, action) : false,
    [user],
  )

  // Settings' Profile tab calls this after a successful PATCH /org/me so the
  // header avatar/name update immediately, instead of waiting for the next
  // login or silent refresh to pick up the change.
  const updateLocalUser = useCallback(
    (/** @type {Partial<import('./sessionContextObject.js').SessionUser>} */ patch) =>
      setUser((prev) => (prev ? { ...prev, ...patch } : prev)),
    [],
  )

  const value = useMemo(
    () => ({
      user,
      role: user?.role ?? null,
      org: user?.org ?? null,
      isAuthenticated: Boolean(user),
      isBootstrapping,
      login,
      registerOrg,
      acceptInvite,
      logout,
      can,
      updateLocalUser,
    }),
    [user, isBootstrapping, login, registerOrg, acceptInvite, logout, can, updateLocalUser],
  )

  return (
    <SessionContext.Provider value={value}>
      {children}
      {isSignOutUnconfirmed && (
        <p
          role="status"
          className="fixed inset-x-3 bottom-3 z-toast rounded-md border border-border bg-surface p-3 text-center text-sm shadow-soft"
        >
          You are signed out on this screen, but the server has not confirmed it yet. We will finish when the connection
          returns.
        </p>
      )}
    </SessionContext.Provider>
  )
}
