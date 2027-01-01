# ADR 0047: Every mail and every waiting upload has a limit

**Status:** Accepted · **Date:** 2026-12-31 · Amends [ADR 0035](0035-email-through-a-port-with-verification-reset-and-invite-links.md)

## Context

Only verify and resend were limited. Sixty reset requests put sixty mails in one inbox, a self-registered organisation invited
sixty strangers with its own name as the subject line, and one member kept forty unapplied uploads of up to 5 MB each.

## Decision

- **Limits, counted in MongoDB with the login throttle's counters** (`backend/src/services/mailThrottleService.js::reserveReset`,
  `::takeSignupMail`, `::reserveInvite`; numbers in `backend/src/config/limits.js`, each set by an environment variable):
  password reset 3 an hour for an address and 20 an hour for an IP; sign-up mail 3 a day for an address and 20 sign-ups an
  hour for an IP; invites 20 a day for an organisation and 3 a day for an address across all organisations.
- **The answer does not depend on the address.** A reset or an invite is counted before anything is looked up. A sign-up
  over its address's allowance answers as usual and sends nothing; only the IP limit is a 429.
- **One open invite for an address** in an organisation (`409 INVITE_PENDING`); `resend: true` replaces it.
- **The invite's subject names no organisation.**
- **Waiting uploads:** 3 for a user and 20 for an organisation, the newest replacing the oldest, and an unapplied one
  expires after an hour (`backend/src/services/uploadLimits.js::makeRoom`).

## Alternatives rejected

- **A CAPTCHA.** A third party, and it does nothing about invites from a signed-in organisation.
- **A 429 for a sign-up over its address's allowance.** It would be the one answer that differs by what was asked before,
  and locks an owner out of signing up because of someone else's requests.
- **A lower upload size limit.** It hurts real imports.

## Consequences

The mail limits apply only while mail is being sent (`EMAIL_ENABLED=true`; the sign-up ones only with verification on).
Someone can use up an address's three reset mails for an hour. An office behind one address shares the IP numbers. The
organisation's name is still in the invite's body. Waiting uploads of one organisation hold at most 100 MB.

## Proof

`backend/tests/mail-limits.test.js::"3 an hour for an address, answered alike whether or not it has an account"`,
`backend/tests/mail-limits.test.js::"two API processes share one count"`,
`backend/tests/upload-limits.test.js::"keeps 3 waiting uploads for a user, the newest replacing the oldest"`.
