// With email on, a sign-up answers a confirmed address, a new one, a pending one and an old unconfirmed account in the same
// time, and a slow mail server does not show through (ADR 0044). Mail goes to a local SMTP sink; medians over ROUNDS each.
import { appendFileSync } from 'node:fs'

import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import User from '../src/models/User.js'
import { resetEmailTransport } from '../src/services/emailService.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const ROUNDS = Number(process.env.TIMING_ROUNDS ?? 30)
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]
let sink
let port
let mailDelayMs = 0

beforeAll(async () => {
  sink = new SMTPServer({
    // A reverse lookup of 127.0.0.1 can take seconds, and every mail would wait for it.
    disableReverseLookup: true,
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    onData(stream, _session, done) {
      stream.resume()
      stream.on('end', () => setTimeout(done, mailDelayMs))
    },
  })
  await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve))
  port = sink.server.address().port
})
afterAll(async () => {
  resetEmailTransport()
  await new Promise((resolve) => sink.close(resolve))
})
const original = { emailEnabled: env.emailEnabled }
beforeEach(() => {
  mailDelayMs = 0
  env.emailEnabled = true
  // The console transport costs nothing, so the first test measures the work and not the mail.
  vi.stubEnv('EMAIL_TRANSPORT', 'console')
  vi.stubEnv('APP_URL', 'https://crm.example.test')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  resetEmailTransport()
})
afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

let n = 0
const fresh = () => `timing.${++n}.${Date.now()}@register.test`
const register = (email) =>
  request(app)
    .post('/api/v1/auth/register-org')
    .send({ orgName: 'Timing Co', name: 'Someone', email, password: 'a-password-1' })

describe('register-org timing (ADR 0044)', () => {
  it('a confirmed, a new, a pending and an old unconfirmed address take the same time, within 10% at the median', async () => {
    const ctx = await seedOrg('Reg Timing')
    const { email: confirmed } = await createUserWithPassword(ctx.org)
    await User.updateOne({ email: confirmed }, { isEmailVerified: true })
    const pending = fresh()
    expect((await register(pending)).status).toBe(202)
    const old = (await createUserWithPassword(ctx.org, { email: fresh() })).email
    await User.updateOne({ email: old }, { isEmailVerified: false }) // no emailVerificationSentAt: from before email existed
    const cases = { confirmed: [], fresh: [], pending: [], old: [] }
    for (let i = 0; i < ROUNDS; i++) {
      for (const [name, email] of [
        ['confirmed', confirmed],
        ['fresh', fresh()],
        ['pending', pending],
        ['old', old],
      ]) {
        const t = performance.now()
        const res = await register(email)
        cases[name].push(performance.now() - t)
        expect(res.status, name).toBe(202)
      }
    }
    const medians = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, pct(v, 0.5)]))
    const line = Object.entries(cases)
      .map(([k, v]) => `${k} p50=${pct(v, 0.5).toFixed(1)} p95=${pct(v, 0.95).toFixed(1)}`)
      .join(' | ')
    if (process.env.MEASURE_FILE) appendFileSync(process.env.MEASURE_FILE, line + '\n')
    const all = Object.values(medians)
    expect((Math.max(...all) - Math.min(...all)) / Math.max(...all), line).toBeLessThan(0.1)
  }, 300_000)

  it('a slow mail server does not show through: the answer comes within the floor, mail still on its way', async () => {
    mailDelayMs = 3000
    vi.stubEnv('EMAIL_TRANSPORT', 'smtp')
    vi.stubEnv('SMTP_HOST', '127.0.0.1')
    vi.stubEnv('SMTP_PORT', String(port))
    const t = performance.now()
    const res = await register(fresh())
    const took = performance.now() - t
    expect(res.status).toBe(202)
    expect(took).toBeLessThan(1500)
  }, 20_000)
})
