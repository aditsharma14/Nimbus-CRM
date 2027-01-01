// @ts-check
// Limits on what can cause mail or guess a mailed token (ADR 0035, 0047): resend, verify, password reset, sign-up and
// invites. They share the login throttle's MongoDB counters (so every replica agrees), each with its own fixed window. A
// request over a limit is a 429 for everyone alike, whether or not the address has an account, so the limit leaks nothing.
import { mailLimits } from '../config/limits.js'
import { AppError } from '../utils/http.js'
import { throttleIpKey } from '../utils/ipKey.js'
import { accountHash, countAttempt } from './loginThrottleService.js'

/** Requests allowed per 15-minute window. Resend: per address, and per IP across addresses. Verify: per IP only (no account is known until the token matches). */
export const MAIL_LIMITS = { resendAccount: 5, resendIp: 20, verifyIp: 30 }

/**
 * @param {Array<{ key: string, limit: number, windowMs?: number }>} counters
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED with Retry-After
 */
async function reserve(counters) {
  const results = await Promise.all(
    counters.map(async (c) => ({ limit: c.limit, ...(await countAttempt(c.key, c.windowMs)) })),
  )
  const now = Date.now()
  const waits = results.filter((r) => r.count > r.limit).map((r) => r.expiresAt.getTime() - now)
  if (waits.length === 0) return
  throw new AppError(
    429,
    'RATE_LIMITED',
    'Too many requests. Please wait and try again.',
    Math.max(1, Math.ceil(Math.max(...waits) / 1000)),
  )
}

/**
 * @param {{ email: string, ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export const reserveResend = ({ email, ip }) =>
  reserve([
    { key: `mail-resend-account:${accountHash(email)}`, limit: MAIL_LIMITS.resendAccount },
    { key: `mail-resend-ip:${throttleIpKey(ip)}`, limit: MAIL_LIMITS.resendIp },
  ])

/**
 * @param {{ ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export const reserveVerify = ({ ip }) =>
  reserve([{ key: `mail-verify-ip:${throttleIpKey(ip)}`, limit: MAIL_LIMITS.verifyIp }])

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

// The three below count one limit after the other, so a caller refused by the first uses up nothing of the second: an IP
// over its limit cannot spend other people's addresses.

/**
 * A password-reset request, counted the same whether or not the address has an account.
 * @param {{ email: string, ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export async function reserveReset({ email, ip }) {
  const { resetPerIpHour, resetPerAddressHour } = mailLimits
  await reserve([{ key: `mail-reset-ip:${throttleIpKey(ip)}`, limit: resetPerIpHour, windowMs: HOUR }])
  await reserve([{ key: `mail-reset-account:${accountHash(email)}`, limit: resetPerAddressHour, windowMs: HOUR }])
}

/**
 * A sign-up that can cause mail, from one IP.
 * @param {{ ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export const reserveSignup = ({ ip }) =>
  reserve([{ key: `mail-signup-ip:${throttleIpKey(ip)}`, limit: mailLimits.signupPerIpHour, windowMs: HOUR }])

/**
 * Whether a sign-up may still mail this address today. Not a 429: a sign-up answers the same either way, so the mail is
 * simply left out.
 * @param {string} email
 * @returns {Promise<boolean>}
 */
export async function takeSignupMail(email) {
  const { count } = await countAttempt(`mail-signup-account:${accountHash(email)}`, DAY)
  return count <= mailLimits.signupPerAddressDay
}

/**
 * An invite that goes by mail: a daily number for the organisation, and for the address across all organisations.
 * @param {{ orgId: string, email: string }} invite
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export async function reserveInvite({ orgId, email }) {
  const { invitePerOrgDay, invitePerAddressDay } = mailLimits
  await reserve([{ key: `mail-invite-org:${orgId}`, limit: invitePerOrgDay, windowMs: DAY }])
  await reserve([{ key: `mail-invite-account:${accountHash(email)}`, limit: invitePerAddressDay, windowMs: DAY }])
}
