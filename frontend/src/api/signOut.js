// @ts-check
// A sign-out the server has not confirmed (NX-13). The refresh cookie is httpOnly, so only the server can end it: until it
// does, a mark in localStorage keeps every tab of this browser from restoring the session, and the request is retried.
const KEY = 'nimbus.signOutPending'
let inMemory = false // for a browser that refuses storage

/** @returns {boolean} */
export function isSignOutPending() {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return inMemory
  }
}

/** @param {boolean} pending */
export function setSignOutPending(pending) {
  inMemory = pending
  try {
    if (pending) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    // the in-memory mark stands in
  }
}

/** @type {Promise<boolean> | null} */
let attempt = null
let signingIn = 0

/**
 * Asks the server to end the session, while the mark is set and nobody is signing in. Callers at once share one request.
 * @param {() => Promise<unknown>} post Sends POST /auth/logout.
 * @returns {Promise<boolean>} Whether nothing is left pending.
 */
export function finishSignOut(post) {
  if (!isSignOutPending()) return Promise.resolve(true)
  if (signingIn) return Promise.resolve(false)
  attempt ??= post()
    .then(
      () => {
        setSignOutPending(false)
        return true
      },
      () => false,
    )
    .finally(() => {
      attempt = null
    })
  return attempt
}

/**
 * Runs a sign-in. A sign-out request still in flight ends first, and none starts meanwhile: its answer clears the cookie,
 * and would clear the new one. A sign-in that returns a session clears the mark.
 * @template {{ data: { data?: { accessToken?: string } } }} T
 * @param {() => Promise<T>} send
 * @returns {Promise<T>}
 */
export async function signingInWith(send) {
  signingIn += 1
  try {
    await attempt
    const response = await send()
    if (response.data.data?.accessToken) setSignOutPending(false)
    return response
  } finally {
    signingIn -= 1
  }
}
