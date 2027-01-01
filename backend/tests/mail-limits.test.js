// No address, IP or organisation can cause unlimited mail, and a limit says nothing about who has an account (NX-06).
import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { mailLimits } from '../src/config/limits.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import Organization from '../src/models/Organization.js'
import { resetEmailTransport } from '../src/services/emailService.js'
import { createUserWithPassword } from './factories.js'
import { bearer, seedOrg } from './helpers.js'
import { spawnServer } from './serverProcess.js'

/** Recipients and subjects of every mail the SMTP sink accepted. */
let inbox = []
let sink
let port
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})

beforeAll(async () => {
  sink = new SMTPServer({
    // A reverse lookup of 127.0.0.1 can take seconds, and every mail would wait for it.
    disableReverseLookup: true,
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    onData(stream, session, done) {
      let raw = ''
      stream.on('data', (chunk) => (raw += chunk))
      stream.on('end', () => {
        inbox.push({ to: session.envelope.rcptTo[0].address, subject: /^Subject: (.*)$/m.exec(raw)?.[1] })
        done()
      })
    },
  })
  await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve))
  port = sink.server.address().port
  await LoginAttempt.syncIndexes()
})
afterAll(async () => {
  consoleLog.mockRestore()
  resetEmailTransport()
  await new Promise((resolve) => sink.close(resolve))
})

const originalEnv = { emailEnabled: env.emailEnabled }
const originalLimits = { ...mailLimits }
const REAL = {
  resetPerAddressHour: 3,
  resetPerIpHour: 20,
  signupPerAddressDay: 3,
  signupPerIpHour: 20,
  invitePerOrgDay: 20,
  invitePerAddressDay: 3,
}
beforeEach(async () => {
  await LoginAttempt.deleteMany({})
  inbox = []
  env.emailEnabled = true
  Object.assign(mailLimits, REAL)
  vi.stubEnv('EMAIL_TRANSPORT', 'smtp')
  vi.stubEnv('SMTP_HOST', '127.0.0.1')
  vi.stubEnv('SMTP_PORT', String(port))
  vi.stubEnv('APP_URL', 'https://crm.example.test/')
  resetEmailTransport()
})
afterEach(() => {
  Object.assign(env, originalEnv)
  Object.assign(mailLimits, originalLimits)
  vi.unstubAllEnvs()
})

let n = 0
const address = () => `person.${++n}.${Date.now()}@limits.test`
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
const forgot = (email) => request(app).post('/api/v1/auth/forgot-password').send({ email })
const signUp = (email) =>
  request(app)
    .post('/api/v1/auth/register-org')
    .send({ orgName: 'Limit Co', name: 'Lee', email, password: 'password123' })

function expect429(res) {
  expect(res.status, JSON.stringify(res.body)).toBe(429)
  expect(res.body.error.code).toBe('RATE_LIMITED')
  expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
}

async function account() {
  const { org } = await seedOrg('Known')
  const email = address()
  await createUserWithPassword(org, { email })
  return email
}

describe('password reset', () => {
  it('3 an hour for an address, answered alike whether or not it has an account', async () => {
    const known = await account()
    const unknown = address()
    for (const email of [known, unknown]) {
      for (let i = 0; i < 3; i += 1) expect((await forgot(email)).status).toBe(200)
      expect429(await forgot(email))
    }
    await expect.poll(() => inbox.length).toBe(3)
    await settle()
    expect(inbox.map((m) => m.to)).toEqual([known, known, known])
  })

  it('20 an hour for an IP, and a refused IP uses up nobody’s allowance', async () => {
    for (let i = 0; i < 20; i += 1) expect((await forgot(address())).status).toBe(200)
    const victim = address()
    expect429(await forgot(victim))
    expect(await LoginAttempt.countDocuments({ key: /^mail-reset-account:/ })).toBe(20)
  })

  it('two API processes share one count', async () => {
    const servers = await Promise.all([1, 2].map(() => spawnServer({ MAIL_RESET_PER_ADDRESS_HOUR: '3' })))
    try {
      const email = address()
      const statuses = []
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${servers[i % 2].url}/api/v1/auth/forgot-password`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        })
        statuses.push(res.status)
      }
      expect(statuses).toEqual([200, 200, 200, 429])
    } finally {
      for (const server of servers) server.child.kill('SIGKILL')
      await Promise.all(servers.map((server) => server.exited))
    }
  }, 60_000)
})

describe('sign-up', () => {
  it('an address with an account is mailed at most 3 times a day, and every answer is the same', async () => {
    const known = await account()
    for (let i = 0; i < 6; i += 1) {
      const res = await signUp(known)
      expect([res.status, res.body.data]).toEqual([202, { verificationRequired: true }])
    }
    await settle()
    expect(inbox).toHaveLength(3)
  })

  it('registering a pending address again and again mails it at most 3 times a day', async () => {
    const email = address()
    for (let i = 0; i < 6; i += 1) expect((await signUp(email)).status).toBe(202)
    await settle()
    expect(inbox).toHaveLength(3)
  })

  it('20 an hour from one IP, then 429 for a new and a known address alike', async () => {
    Object.assign(mailLimits, { signupPerIpHour: 2 })
    const known = await account()
    for (let i = 0; i < 2; i += 1) expect((await signUp(address())).status).toBe(202)
    expect429(await signUp(address()))
    expect429(await signUp(known))
  })
})

describe('invites', () => {
  const invite = (ctx, email, extra = {}, role = 'owner') =>
    request(app)
      .post('/api/v1/org/members/invite')
      .set(bearer(ctx.tokens[role]))
      .send({ email, role: 'member', ...extra })

  it('one open invite for an address; a resend replaces it', async () => {
    const ctx = await seedOrg('Invites')
    const email = address()
    expect((await invite(ctx, email)).status).toBe(201)
    const again = await invite(ctx, email)
    expect([again.status, again.body.error.code]).toEqual([409, 'INVITE_PENDING'])
    expect((await invite(ctx, email, { resend: true })).status).toBe(201)
    const org = await Organization.findById(ctx.org._id).select('+inviteTokens')
    expect(org.inviteTokens.filter((t) => t.email === email)).toHaveLength(1)
    expect(inbox.filter((m) => m.to === email)).toHaveLength(2)
  })

  it('two invites of one address at once leave one open invite', async () => {
    const ctx = await seedOrg('Race')
    const email = address()
    const statuses = (await Promise.all([invite(ctx, email), invite(ctx, email)])).map((r) => r.status)
    expect(statuses.sort()).toEqual([201, 409])
  })

  it('20 a day for an organisation, counted across its users', async () => {
    const ctx = await seedOrg('Org cap')
    for (let i = 0; i < 20; i += 1) {
      expect((await invite(ctx, address(), {}, i % 2 ? 'admin' : 'owner')).status).toBe(201)
    }
    expect429(await invite(ctx, address()))
    expect429(await invite(ctx, address(), {}, 'admin'))
    expect(inbox).toHaveLength(20)
  })

  it('3 a day for an address across organisations, and the same answer if it has an account', async () => {
    const orgs = []
    for (let i = 1; i <= 4; i += 1) orgs.push(await seedOrg(`Flood ${i}`))
    const email = address()
    for (const ctx of orgs.slice(0, 3)) expect((await invite(ctx, email)).status).toBe(201)
    expect429(await invite(orgs[3], email))

    const known = await account()
    for (const ctx of orgs.slice(0, 3)) expect((await invite(ctx, known)).status).toBe(400)
    expect429(await invite(orgs[3], known))
  })

  it('the subject carries no organisation name, which anyone can choose', async () => {
    const ctx = await seedOrg('Your account is locked, call 1800-000-000')
    await invite(ctx, address())
    await expect.poll(() => inbox.length).toBe(1)
    expect(inbox[0].subject).toBe('You are invited to Nimbus CRM')
  })
})
