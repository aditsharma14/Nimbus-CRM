// @ts-check
// Limits on what one user, address, IP or organisation can cause: mail (ADR 0047) and waiting uploads, and how long a
// stopping process waits. Each is a whole number that can be changed in the environment.

/**
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 * @throws {Error} At boot, for anything but a whole number from 1 to 1,000,000.
 */
function count(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000)
    throw new Error(`${name} must be a whole number from 1 to 1000000.`)
  return n
}

// How long a stopping API waits for requests in flight (NX-05); compose's stop_grace_period for `api` must stay above it.
export const shutdownDeadlineMs = count('SHUTDOWN_DEADLINE_MS', 10_000)

export const mailLimits = {
  resetPerAddressHour: count('MAIL_RESET_PER_ADDRESS_HOUR', 3),
  resetPerIpHour: count('MAIL_RESET_PER_IP_HOUR', 20),
  signupPerAddressDay: count('MAIL_SIGNUP_PER_ADDRESS_DAY', 3),
  signupPerIpHour: count('MAIL_SIGNUP_PER_IP_HOUR', 20),
  invitePerOrgDay: count('MAIL_INVITE_PER_ORG_DAY', 20),
  invitePerAddressDay: count('MAIL_INVITE_PER_ADDRESS_DAY', 3),
}

export const uploadLimits = {
  waitingPerUser: count('UPLOADS_WAITING_PER_USER', 3),
  waitingPerOrg: count('UPLOADS_WAITING_PER_ORG', 20),
  waitingMinutes: count('UPLOAD_WAITING_MINUTES', 60),
}

// How many webhooks one worker sends at once, and how many of those may be one organisation's (NX-08).
export const webhookLimits = {
  concurrency: count('WEBHOOK_CONCURRENCY', 8),
  perOrg: count('WEBHOOK_ORG_CONCURRENCY', 2),
}
