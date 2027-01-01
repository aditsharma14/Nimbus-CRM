// The sign-up below the route, with email on and off: when it asks the database for a transaction, what it does when the
// mail or the write fails, and that it waits for its floor. Written for the survivors the weekly run 52010984349 left in
// authService.js after the timing change (ADR 0044).
import mongoose from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import { logger } from '../src/config/logger.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { REGISTER_ANSWER_FLOOR_MS, registerOrg } from '../src/services/authService.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const was = { emailEnabled: env.emailEnabled }
let n = 0
const input = () => ({
  orgName: 'Details Co',
  name: 'Dee',
  email: `details.${++n}.${Date.now()}@register.test`,
  password: 'a-password-1',
})

beforeEach(() => {
  vi.stubEnv('EMAIL_TRANSPORT', 'console')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  Object.assign(env, was)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('with email on', () => {
  beforeEach(() => {
    env.emailEnabled = true
  })

  it('answers no sooner than the floor, even when everything else is fast', async () => {
    const t = performance.now()
    await registerOrg(input())
    expect(performance.now() - t).toBeGreaterThanOrEqual(REGISTER_ANSWER_FLOOR_MS - 15)
  })

  it('an old unconfirmed account (never mailed) is answered as a known address without opening a transaction', async () => {
    const { org } = await seedOrg('Old unconfirmed')
    const { email } = await createUserWithPassword(org, { role: 'owner' })
    await User.updateOne({ email }, { isEmailVerified: false })
    const tx = vi.spyOn(Organization.db, 'transaction')
    const answer = await registerOrg({ ...input(), email })
    expect(answer).toEqual({ verificationRequired: true })
    expect(tx).not.toHaveBeenCalled()
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('a failure that is not a duplicate address is an error, not an answer', async () => {
    vi.spyOn(Organization, 'create').mockRejectedValueOnce(new Error('boom'))
    await expect(registerOrg(input())).rejects.toThrow('boom')
  })

  it('a failure with nothing in it comes out as it went in, not as a different error', async () => {
    vi.spyOn(Organization, 'create').mockRejectedValueOnce(undefined)
    const outcome = await registerOrg(input()).then(
      () => 'answered',
      (reason) => reason,
    )
    expect(outcome).toBeUndefined()
  })

  it('a verification mail that cannot be prepared is logged by name, and the sign-up still answers', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    vi.spyOn(User, 'updateOne').mockRejectedValueOnce(
      Object.assign(new Error('db down'), { name: 'MongoNetworkError' }),
    )
    const answer = await registerOrg(input())
    expect(answer).toEqual({ verificationRequired: true })
    expect(error).toHaveBeenCalledWith({ err: { name: 'MongoNetworkError' } }, 'verification mail failed')
  })

  it('a mail failure with no error object is logged too, and does not break the answer', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    vi.spyOn(User, 'updateOne').mockImplementationOnce(() => Promise.reject(undefined))
    expect(await registerOrg(input())).toEqual({ verificationRequired: true })
    expect(error).toHaveBeenCalledWith({ err: {} }, 'verification mail failed')
  })
})

describe('with email off', () => {
  beforeEach(() => {
    env.emailEnabled = false
  })

  it('a pending-looking account is still a taken address: EMAIL_TAKEN, nothing replaced', async () => {
    const { org } = await seedOrg('Pending shaped')
    await Organization.updateOne({ _id: org._id }, { ownerId: new mongoose.Types.ObjectId() })
    const { email } = await createUserWithPassword(org, { role: 'owner' })
    await User.updateOne({ email }, { isEmailVerified: false, emailVerificationSentAt: new Date() })
    await expect(registerOrg({ ...input(), email })).rejects.toMatchObject({ code: 'EMAIL_TAKEN' })
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('a failure while creating is that failure, not "the address is taken"', async () => {
    vi.spyOn(Organization, 'create').mockRejectedValueOnce(new Error('boom'))
    await expect(registerOrg(input())).rejects.toThrow('boom')
  })
})
