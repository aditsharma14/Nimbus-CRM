// The login throttle below the API: the constants, what the account hash ignores, the one retry of a lost insert race, the
// exact refusal, and the metric. Written for the stage 7 mutation survivors of loginThrottleService.js (sessions).
import { afterEach, describe, expect, it, vi } from 'vitest'

import LoginAttempt from '../src/models/LoginAttempt.js'
import {
  accountHash,
  clearAccountThrottle,
  countAttempt,
  LOGIN_LIMITS,
  LOGIN_WINDOW_MS,
  reserveLoginAttempt,
} from '../src/services/loginThrottleService.js'
import { loginThrottled } from '../src/telemetry/metrics.js'

afterEach(() => vi.restoreAllMocks())
const uniq = () => `unit-${Date.now()}-${Math.random().toString(16).slice(2)}`

describe('the limits', () => {
  it('are 5 per (account, IP), 20 per account, 50 per IP, in a 15 minute window', () => {
    expect(LOGIN_LIMITS).toEqual({ accountIp: 5, account: 20, ip: 50 })
    expect(LOGIN_WINDOW_MS).toBe(15 * 60 * 1000)
  })
})

describe('accountHash', () => {
  it('is 32 hex characters, the same for any case and surrounding spaces, and differs per address', () => {
    const h = accountHash('Ana@Example.com')
    expect(h).toMatch(/^[0-9a-f]{32}$/)
    expect(accountHash('  ana@example.com  ')).toBe(h)
    expect(accountHash('ANA@EXAMPLE.COM')).toBe(h)
    expect(accountHash('bob@example.com')).not.toBe(h)
  })
})

describe('countAttempt', () => {
  it('counts 1, 2, 3 on one key and starts a window of 15 minutes', async () => {
    const key = uniq()
    const first = await countAttempt(key)
    expect(first.count).toBe(1)
    expect(first.expiresAt.getTime() - Date.now()).toBeGreaterThan(LOGIN_WINDOW_MS - 5000)
    expect(first.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(LOGIN_WINDOW_MS + 5000)
    expect((await countAttempt(key)).count).toBe(2)
    expect((await countAttempt(key)).count).toBe(3)
  })

  it('retries once when two first attempts collide on the unique key', async () => {
    const key = uniq()
    const real = LoginAttempt.collection.findOneAndUpdate.bind(LoginAttempt.collection)
    const spy = vi
      .spyOn(LoginAttempt.collection, 'findOneAndUpdate')
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }))
      .mockImplementation(real)
    expect((await countAttempt(key)).count).toBe(1)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('gives up on a second collision, and does not retry any other error', async () => {
    const dup = Object.assign(new Error('dup'), { code: 11000 })
    const twice = vi.spyOn(LoginAttempt.collection, 'findOneAndUpdate').mockRejectedValue(dup)
    await expect(countAttempt(uniq())).rejects.toBe(dup)
    expect(twice).toHaveBeenCalledTimes(2)
    twice.mockReset()
    const other = new Error('network')
    twice.mockRejectedValue(other)
    await expect(countAttempt(uniq())).rejects.toBe(other)
    expect(twice).toHaveBeenCalledTimes(1)
    twice.mockReset()
    const coded = Object.assign(new Error('other code'), { code: 50 })
    twice.mockRejectedValue(coded)
    await expect(countAttempt(uniq())).rejects.toBe(coded)
    expect(twice).toHaveBeenCalledTimes(1)
  })
})

describe('reserveLoginAttempt', () => {
  it('lets the 5th attempt through, refuses the 6th with the exact words and a wait, and counts the metric', async () => {
    const subject = { email: `${uniq()}@example.com`, ip: '203.0.113.77' }
    const inc = vi.spyOn(loginThrottled, 'inc')
    for (let i = 0; i < 5; i += 1) await reserveLoginAttempt(subject)
    expect(inc).not.toHaveBeenCalled()
    const err = await reserveLoginAttempt(subject).catch((e) => e)
    expect(err).toMatchObject({
      status: 429,
      code: 'LOGIN_RATE_LIMITED',
      message: 'Too many failed sign-in attempts. Please wait and try again.',
    })
    expect(err.retryAfterSeconds).toBeGreaterThan(800)
    expect(inc).toHaveBeenCalledTimes(1)
  })
})

describe('clearAccountThrottle', () => {
  it("removes this account's own counters and not one other counter, whichever was written first", async () => {
    const email = `${uniq()}@throttle.test`
    const hash = accountHash(email)
    const soon = new Date(Date.now() + 60_000)
    // The bystanders are made first, so a delete with no filter at all would take one of them.
    const keep = [`ip:${uniq()}`, `account:${uniq()}`, `account-ip:${uniq()}:1.2.3.4`]
    for (const key of keep) await LoginAttempt.create({ key, count: 3, expiresAt: soon })
    const mine = [`account:${hash}`, `account-ip:${hash}:1.2.3.4`, `account-ip:${hash}:5.6.7.8`]
    for (const key of mine) await LoginAttempt.create({ key, count: 2, expiresAt: soon })
    await clearAccountThrottle(email)
    expect(await LoginAttempt.countDocuments({ key: { $in: mine } })).toBe(0)
    expect(await LoginAttempt.countDocuments({ key: { $in: keep } })).toBe(keep.length)
  })
})

describe('recordLoginSuccess: a success gives back one attempt on this account and this IP, and nothing anywhere else', () => {
  it('only the two counters of this person drop by one, this (account, IP) row goes, and every bystander row is untouched', async () => {
    const { recordLoginSuccess } = await import('../src/services/loginThrottleService.js')
    const tag = uniq()
    const email = `${tag}@success.test`
    const hash = accountHash(email)
    const bystanders = [
      { key: `account:${accountHash(`other-${tag}@success.test`)}`, count: 4 },
      { key: `ip:9.9.9.${Math.floor(Math.random() * 200)}-${tag}`, count: 7 },
      { key: `account-ip:${hash}:8.8.8.8`, count: 3 },
    ]
    // Rows made BEFORE the target ones, so an update with no filter would hit them first.
    await LoginAttempt.insertMany(bystanders.map((b) => ({ ...b, expiresAt: new Date(Date.now() + 600_000) })))
    const expiresAt = new Date(Date.now() + 600_000)
    await LoginAttempt.insertMany([
      { key: `account-ip:${hash}:1.2.3.4`, count: 2, expiresAt },
      { key: `account:${hash}`, count: 6, expiresAt },
      { key: `ip:1.2.3.4`, count: 9, expiresAt },
    ])
    const ipBefore = (await LoginAttempt.findOne({ key: 'ip:1.2.3.4' }).lean()).count
    await recordLoginSuccess({ email: `  ${email.toUpperCase()} `, ip: '1.2.3.4' })
    expect(await LoginAttempt.findOne({ key: `account-ip:${hash}:1.2.3.4` })).toBeNull()
    expect((await LoginAttempt.findOne({ key: `account:${hash}` }).lean()).count).toBe(5)
    expect((await LoginAttempt.findOne({ key: 'ip:1.2.3.4' }).lean()).count).toBe(ipBefore - 1)
    for (const b of bystanders) expect((await LoginAttempt.findOne({ key: b.key }).lean()).count, b.key).toBe(b.count)
    await LoginAttempt.deleteMany({ key: { $in: ['ip:1.2.3.4', ...bystanders.map((b) => b.key)] } })
  })

  it('a counter already at 0 is never pushed below 0', async () => {
    const { recordLoginSuccess } = await import('../src/services/loginThrottleService.js')
    const email = `${uniq()}@zero.test`
    const hash = accountHash(email)
    const expiresAt = new Date(Date.now() + 600_000)
    await LoginAttempt.insertMany([
      { key: `account:${hash}`, count: 0, expiresAt },
      { key: 'ip:5.6.7.8', count: 0, expiresAt },
    ])
    await recordLoginSuccess({ email, ip: '5.6.7.8' })
    expect((await LoginAttempt.findOne({ key: `account:${hash}` }).lean()).count).toBe(0)
    expect((await LoginAttempt.findOne({ key: 'ip:5.6.7.8' }).lean()).count).toBe(0)
    await LoginAttempt.deleteMany({ key: 'ip:5.6.7.8' })
  })
})

describe('accountHash is the first 32 hex characters of an HMAC-SHA256 of the lowercase address under the server key', () => {
  it('matches an independent computation', async () => {
    const crypto = await import('node:crypto')
    const { env } = await import('../src/config/index.js')
    const want = crypto.createHmac('sha256', env.loginThrottleKey).update('mixed@case.test').digest('hex').slice(0, 32)
    expect(accountHash('  Mixed@Case.TEST ')).toBe(want)
  })
})
