# ADR 0045: An invite confirms an address only when the link was mailed to it

**Status:** Accepted · **Date:** 2026-12-27 · Amends [ADR 0044](0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md)

## Context

`acceptInvite` created every invited account with `isEmailVerified: true`. With email on and the mail sent, that is right: the link reached the
mailbox, so whoever holds it controls the address. With email off, or when the send failed and the admin copied the link by hand, the link
never went to the address: the admin held it, and anyone the admin gave it to became the "confirmed" owner of an address nobody proved. When
email was switched on later, those accounts signed in without ever having confirmed their mailbox (audit finding CRM-3).

## Decision

- An invite records whether its link was mailed: `Organization.inviteTokens[].emailed` (`backend/src/models/Organization.js`), false when created and set to true by
  `backend/src/services/orgAdminService.js::inviteMember` only after `sendInvite` returned true. A failed send, or email off, leaves it false and
  the admin gets the link as before. If the flag write itself fails the invite stays "not emailed": the safe side.
- `backend/src/services/authRecoveryService.js::acceptInvite` confirms the address only for an emailed invite. For any other it creates the account
  with `isEmailVerified: false` and `emailVerificationSentAt` at the epoch ("asked to confirm, never mailed").
- That epoch time is what keeps such an account usable: `backend/scripts/backfill-email-verified.js` only touches accounts **without** a link time, so it
  does not confirm them; `backend/src/services/authEmailService.js::resendVerification` only reaches accounts **with** one, so the person can ask for a
  link at any time and confirm with it and the password they chose (ADR 0044).
- With email off nothing is refused (verification is not required), so the person signs in as before. When email is switched on they are refused like any
  unconfirmed address ("ask for a new link"), ask, and confirm: they are not locked out.

## Alternatives rejected

- **Confirm when the invited person chooses the password.** The password proves nothing about the mailbox.
- **Send a verification mail on accept.** When the invite send failed the mail server is probably the reason; and with email off there is no mail. The sign-in page already offers the resend.
- **A new `User` field for "unconfirmed by invite".** The epoch link time already separates "never mailed" from "legacy" for both the backfill and the resend, without a second flag to keep in step.

## Consequences

- Invites accepted **before** this change cannot be told apart and stay confirmed ([known issues](../known-issues.md)).
- With email on and the mail server down, an invited person accepts, then must wait for the mail server to ask for the confirmation link.

## Proof

- `backend/tests/email-verification.test.js::"the invite that was mailed is stored as mailed; one whose mail failed is not"` (fails before: no `emailed` field)
- `backend/tests/email-verification.test.js::"does not confirm the address; the person signs in only after confirming with a link, and is not locked out"`
- `backend/tests/email-verification.test.js::"and the backfill before switching email on leaves it unconfirmed"`
- `backend/tests/auth-recovery-details.test.js::"an invite whose link nobody mailed (the admin copied it) works, but the address stays unconfirmed (CRM-3, ADR 0045)"`
- `backend/tests/auth-recovery-details.test.js::"an invite that is still good a moment before it expires works, and the account is confirmed with the invited role (the link was mailed)"`
