// A real API process is told to stop (a deploy) while requests are in flight: they are answered, nothing new is taken,
// and a request that will not end cannot hold the process past the deadline (NX-05).
import http from 'node:http'
import net from 'node:net'

import { describe, expect, it } from 'vitest'

import RateLimitCounter from '../../src/models/RateLimitCounter.js'
import { spawnServer } from '../serverProcess.js'

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const BODY = JSON.stringify({ email: 'nobody@shutdown.test', password: 'not-a-password-1' })

/**
 * A login whose body is still arriving: the server has the headers and is waiting, so the request is in flight.
 * @param {string} url
 */
function heldRequest(url) {
  const req = http.request(`${url}/api/v1/auth/login`, {
    method: 'POST',
    agent: false,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(BODY) },
  })
  const answer = new Promise((resolve) => {
    req.on('response', (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
      res.on('error', (err) => resolve(err.code ?? err.message))
    })
    req.on('error', (err) => resolve(err.code ?? err.message))
  })
  req.write(BODY.slice(0, 10))
  return { answer, finish: () => req.end(BODY.slice(10)) }
}

/** @returns {Promise<'accepted' | 'refused'>} */
const connect = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    socket.on('connect', () => {
      socket.destroy()
      resolve('accepted')
    })
    socket.on('error', () => resolve('refused'))
  })

describe('stopping the API', () => {
  it('answers the requests in flight, refuses new connections and exits 0', async () => {
    const server = await spawnServer()
    try {
      const held = [heldRequest(server.url), heldRequest(server.url), heldRequest(server.url)]
      await pause(300)
      server.stop()
      await pause(500)
      expect(await connect(server.port)).toBe('refused')
      for (const h of held) h.finish()
      expect(await Promise.all(held.map((h) => h.answer))).toEqual([401, 401, 401])
      // Well inside the deadline: it leaves as soon as the last answer is out.
      const answered = Date.now()
      expect(await server.exited).toBe(0)
      expect(Date.now() - answered).toBeLessThan(5000)
    } finally {
      server.child.kill('SIGKILL')
    }
  }, 60_000)

  it('cuts a request that outlives the deadline and still exits 0', async () => {
    const server = await spawnServer({ SHUTDOWN_DEADLINE_MS: '1500' })
    try {
      const stuck = heldRequest(server.url)
      await pause(300)
      const told = Date.now()
      server.stop()
      expect(await server.exited).toBe(0)
      const took = Date.now() - told
      expect(took).toBeGreaterThanOrEqual(1400)
      expect(took).toBeLessThan(6000)
      expect(await stuck.answer).toBe('ECONNRESET')
    } finally {
      server.child.kill('SIGKILL')
    }
  }, 60_000)

  it('sends the rate-limit counts it still holds before it leaves', async () => {
    await RateLimitCounter.deleteMany({})
    const server = await spawnServer()
    try {
      await fetch(`${server.url}/api/v1/config`)
      server.stop()
      expect(await server.exited).toBe(0)
      const counted = await RateLimitCounter.find({}).lean()
      expect(counted.reduce((sum, c) => sum + c.count, 0)).toBe(1)
    } finally {
      server.child.kill('SIGKILL')
    }
  }, 60_000)
})
