// @ts-check
// Stopping an HTTP server without dropping the requests it is working on (NX-05).

/** How often a connection that has just finished its last request is looked for and closed. */
const SWEEP_MS = 50

/**
 * Stops accepting, closes each connection as it falls idle, and resolves when none is left. At the deadline whatever is
 * still open (a chat stream, an upload that stalled) is cut: the deadline is absolute. Never rejects.
 * @param {import('node:http').Server} server
 * @param {number} deadlineMs
 * @returns {Promise<{ cut: boolean }>} Whether the deadline had to cut connections.
 */
export function drainServer(server, deadlineMs) {
  return new Promise((resolve) => {
    let cut = false
    const sweep = setInterval(() => server.closeIdleConnections(), SWEEP_MS)
    const deadline = setTimeout(() => {
      cut = true
      server.closeAllConnections()
    }, deadlineMs)
    server.close(() => {
      clearInterval(sweep)
      clearTimeout(deadline)
      resolve({ cut })
    })
    server.closeIdleConnections()
  })
}
