// @ts-check
// Credential checks and refresh-token rotation: register, login, refresh, logout. Sessions and families are authSession;
// invites and password reset are authRecoveryService.
import bcrypt from 'bcrypt'

import { logger } from '../config/logger.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { badRequest, unauthorized } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { sendAccountExists, sendVerification } from './authEmailService.js'
import { expiredEntries, familyOf, isExpired, issueSession, REFRESH_REUSE_GRACE_MS } from './authSession.js'
import { verificationRequired } from './emailService.js'
import { recordLoginSuccess, reserveLoginAttempt } from './loginThrottleService.js'
import { takeSignupMail } from './mailThrottleService.js'
import { discardPending, findPending } from './pendingRegistration.js'

export { acceptInvite, forgotPassword, resetPassword } from './authRecoveryService.js'
export { MAX_REFRESH_FAMILIES, REFRESH_REUSE_GRACE_MS } from './authSession.js'

/** @typedef {import('./authSession.js').Session} Session */
/** @typedef {import('./authSession.js').UserDoc} UserDoc */
/** @typedef {import('./authSession.js').OrgDoc} OrgDoc */
/** @typedef {import('./authSession.js').SecurityLog} SecurityLog */

/**
 * @param {import('../schemas/auth.js').RegisterOrgInput} input
 * @returns {Promise<Session | { verificationRequired: true }>} With email on, no session: the owner confirms the address first.
 * @throws {import('../utils/http.js').AppError} 400 EMAIL_TAKEN
 */
export async function registerOrg(input) {
  if (!verificationRequired()) return (await registerNow(input, false)).answer
  // Four cases do four amounts of work (a known address, a new one, a pending one, an old unconfirmed one) and the mail
  // is slower than all of them. The answer waits for the floor, which is above the slowest case, and for the mail no
  // longer than that, so neither the work nor a slow mail server shows through its time (ADR 0044).
  const floor = new Promise((resolve) => setTimeout(resolve, REGISTER_ANSWER_FLOOR_MS))
  // Counted for every address before anything is looked up, so it costs every case alike.
  const mayMail = await takeSignupMail(input.email)
  const { answer, mail } = await registerNow(input, true, mayMail)
  await Promise.all([floor, mail ? Promise.race([mail, floor]) : undefined])
  return answer
}

/** The least time a sign-up with email on takes to answer: above its slowest case (about 180 ms at p95 on the bench machine). */
export const REGISTER_ANSWER_FLOOR_MS = 450

/**
 * @param {import('../schemas/auth.js').RegisterOrgInput} input
 * @param {boolean} mustVerify
 * @param {boolean} [mayMail] False once this address has had its sign-up mails for the day.
 * @returns {Promise<{ answer: Session | { verificationRequired: true }, mail?: Promise<unknown> }>} The mail is being sent, not waited for.
 */
async function registerNow({ orgName, name, email, password }, mustVerify, mayMail = true) {
  const existing = await User.findOne({ email })
  // With verification on, an address nobody confirmed is not a claim on it: the registration below replaces it (ADR 0044).
  // One that is not a pending registration (an account from before email existed) is answered as a known address at once,
  // without the transaction that would only fail on the duplicate.
  if (existing && !(mustVerify && !existing.isEmailVerified && (await findPending(email))))
    return knownAddress(email, password, mustVerify, mayMail)

  // The org, its owner, the org's ownerId and the first session commit together, so a failure
  // partway never leaves an org without an owner.
  const created = await Organization.db
    .transaction(async (session) => {
      if (existing) await discardPending(email, session)
      // Array form: it's the only way Model.create takes a session.
      // Boundary casts: create([one doc]) resolves to exactly that one document, but tsc only sees the
      // array overload's loosely typed, possibly-undefined element (as in crudService.create).
      const org = /** @type {OrgDoc} */ (
        (
          await Organization.create(
            [{ name: orgName, stageTotalsReady: true, dealMoneyReady: true, searchReady: true }],
            { session },
          )
        )[0]
      )
      const user = /** @type {UserDoc} */ (
        (
          await User.create(
            [
              {
                orgId: org._id,
                name,
                email,
                password,
                role: 'owner',
                isEmailVerified: !mustVerify,
                // The mark of a pending registration (pendingRegistration.js), written with the user so no gap exists.
                ...(mustVerify && { emailVerificationSentAt: new Date() }),
              },
            ],
            { session },
          )
        )[0]
      )
      org.ownerId = user._id
      await org.save({ session })
      return { id: user._id, session: mustVerify ? null : await issueSession(user, { session }) }
    })
    // Two registrations of one new address at once: the loser answers as a known address does.
    .catch((err) => {
      if (mustVerify && /** @type {{ code?: number }} */ (err)?.code === 11000) return null
      throw err
    })
  if (!created) return knownAddress(email, password, mustVerify, mayMail)
  if (!created.session) {
    const mail = mayMail
      ? sendVerification({ _id: created.id, email, name }).catch((err) =>
          logger.error({ err: { name: err?.name } }, 'verification mail failed'),
        )
      : undefined
    return { answer: { verificationRequired: true }, mail }
  }
  return { answer: created.session }
}

/**
 * The address already has an account. With verification on, the answer is the one a new address gets and the owner is
 * told by mail (a bcrypt compare keeps the time alike); otherwise there is no channel to tell them, so it is refused.
 * @param {string} email
 * @param {string} password
 * @param {boolean} mustVerify
 * @param {boolean} mayMail
 * @returns {Promise<{ answer: { verificationRequired: true }, mail?: Promise<unknown> }>}
 * @throws {import('../utils/http.js').AppError} 400 EMAIL_TAKEN when verification is off
 */
async function knownAddress(email, password, mustVerify, mayMail) {
  if (!mustVerify) throw badRequest('An account with this email already exists.', 'EMAIL_TAKEN')
  await bcrypt.compare(password, DUMMY_PASSWORD_HASH)
  return { answer: { verificationRequired: true }, mail: mayMail ? sendAccountExists(email) : undefined }
}

/**
 * A bcrypt hash of a random string nobody knows, at the cost User.js uses. login() compares against it when the email
 * is unknown, so that case costs a bcrypt compare too and response time doesn't reveal registered emails.
 */
export const DUMMY_PASSWORD_HASH = '$2b$10$Y/Ru9f0yBHplJ09AKv7rAuMyh3Cw.6kO7t6MV7xTxg5RXbF7ms5sC'

/**
 * @param {import('../schemas/auth.js').LoginInput} input
 * @param {{ ip: string }} client Where the request came from, for the throttle.
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 401 INVALID_CREDENTIALS, 429 LOGIN_RATE_LIMITED
 */
export async function login({ email, password }, { ip }) {
  // Counted before bcrypt runs, so a blocked request costs nothing and parallel guesses can't slip past a check.
  await reserveLoginAttempt({ email, ip })
  const user = await User.findOne({ email }).select('+password +refreshTokens')
  // Unknown email: still one bcrypt compare, so the response time is the same as for a wrong password.
  const ok = user ? await user.comparePassword(password) : (await bcrypt.compare(password, DUMMY_PASSWORD_HASH), false)
  // An address nobody confirmed is refused exactly like a wrong password, right password or not (ADR 0044): a different
  // answer would tell a stranger which addresses have an account, and a registration over a known address would reveal it.
  const confirmed = !verificationRequired() || Boolean(user?.isEmailVerified)
  if (!user || !ok || !confirmed) throw unauthorized(refusal(), 'INVALID_CREDENTIALS')
  await recordLoginSuccess({ email, ip })
  return issueSession(user)
}

/**
 * One message for every refusal. With verification on it also says what to do when the address was never confirmed.
 * @returns {string}
 */
const refusal = () =>
  verificationRequired()
    ? 'Invalid email or password, or the address is not confirmed yet. Use the link we mailed you, or ask for a new one.'
    : 'Invalid email or password.'

/**
 * Rotates a refresh token. A live token is marked rotated and replaced by the next one in its family. A rotated token
 * inside the grace window gets a sibling (two tabs); after it, the whole family is revoked and a security event logged.
 * @param {string | undefined} rawRefreshToken From the httpOnly cookie, if any.
 * @param {SecurityLog} log req.log
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 401
 */
export async function refresh(rawRefreshToken, log) {
  if (!rawRefreshToken) throw unauthorized('Missing refresh token.')
  const hash = hashToken(rawRefreshToken)
  const now = new Date()

  // Atomic: only the request that flips this live token to rotated wins it (see issueSession above for why it's not
  // save()). It returns the document as it was, which carries the entry's family. Live = not rotated and not expired.
  const winner = await User.findOneAndUpdate(
    { refreshTokens: { $elemMatch: { hash, rotatedAt: null, $nor: [expiredEntries(now)] } } },
    { $set: { 'refreshTokens.$.rotatedAt': now } },
  ).select('+refreshTokens')
  if (winner) {
    const entry = winner.refreshTokens.find((t) => t.hash === hash)
    const familyId = familyOf(entry ?? {}, hash)
    // A token from before families gets its family written; issueSession prunes the expired ones.
    if (!entry?.familyId) {
      await User.updateOne(
        { _id: winner._id, 'refreshTokens.hash': hash },
        { $set: { 'refreshTokens.$.familyId': familyId } },
      )
    }
    return issueSession(winner, { familyId })
  }

  const holder = await User.findOne({ 'refreshTokens.hash': hash }).select('+refreshTokens')
  const entry = holder?.refreshTokens.find((t) => t.hash === hash)
  // Unknown, revoked or expired: refused, and nothing else changes.
  if (!holder || !entry || isExpired(entry, now)) throw unauthorized('Invalid or expired refresh token.')

  // Not live and not expired, so rotated.
  const familyId = familyOf(entry, hash)
  if (now.getTime() - (entry.rotatedAt?.getTime() ?? 0) <= REFRESH_REUSE_GRACE_MS) {
    return issueSession(holder, { familyId })
  }

  const before = await User.findOneAndUpdate(
    { _id: holder._id },
    { $pull: { refreshTokens: { $or: [{ familyId }, { hash }] } } },
  ).select('+refreshTokens')
  log.warn(
    {
      event: 'refresh_token_reuse',
      userId: String(holder._id),
      orgId: String(holder.orgId),
      familyId,
      revoked: before?.refreshTokens.filter((t) => t.familyId === familyId || t.hash === hash).length ?? 0,
    },
    'refresh token reused after rotation: family revoked',
  )
  throw unauthorized('Invalid or expired refresh token.')
}

/**
 * Ends the session: revokes the token's whole family, rotated tokens included. Other devices keep theirs.
 * @param {string | undefined} rawRefreshToken From the httpOnly cookie, if any.
 * @returns {Promise<void>}
 */
export async function logout(rawRefreshToken) {
  if (!rawRefreshToken) return
  const hash = hashToken(rawRefreshToken)
  const holder = await User.findOne({ 'refreshTokens.hash': hash }).select('+refreshTokens')
  const entry = holder?.refreshTokens.find((t) => t.hash === hash)
  if (!holder || !entry) return
  await User.updateOne(
    { _id: holder._id },
    { $pull: { refreshTokens: { $or: [{ familyId: familyOf(entry, hash) }, { hash }] } } },
  )
}
