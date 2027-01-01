# ADR 0048: "Going quiet" is worked out when it is read, from notes and completed activities

**Status:** Accepted · **Date:** 2027-01-02

## Context

The dashboard listed open deals as "going quiet" by the deal's own `updatedAt`, so a deal with a note from this morning
still showed. Notes and activities are separate collections, and their routes offer no "latest per deal".

## Decision

- **`GET /deals/quiet`** (`backend/src/services/quietDealsService.js::quietDeals`): open deals with nothing for 14 days,
  longest quiet first, 20 rows and the total. "Something" is an edit of the deal, a note on it, or a completed activity
  linked to it. A call or meeting counts at its start; a task at `Activity.completedAt`, set when it is marked done and
  cleared when reopened, so editing an old done task is not activity. Nothing dated ahead or still open counts.
- **Three reads, whatever the number of deals:** up to 500 open deals not edited since the cutoff, then one aggregation
  over all their notes and one over all their activities.
- **Scoped as the deals list is:** the caller's `orgId` on every read, and the deals read policy. The dashboard asks for
  `ownerId` = the caller.
- **Indexes:** `{orgId, status, updatedAt}` and `{orgId, ownerId, status, updatedAt}` on deals; the notes and activities
  reads use the indexes their lists already have.

## Alternatives rejected

- **A stored `lastActivityAt` on the deal.** One cheaper read, but every note and activity write would have to maintain
  it in its transaction, existing data would need a backfill, and a meeting becomes "past" with no write at all.
- **The client fetching notes per deal.** One request a deal.

## Consequences

Past 500 candidates the answer says `truncated`. A past meeting nobody marked done does not count. Activity on the
deal's contact or company does not count. An existing database needs `node scripts/sync-indexes.js --apply` and
`node scripts/backfill-activity-completed-at.js --apply`; until the backfill an old done task counts from its creation.

## Proof

`backend/tests/deals-quiet.test.js::"is when it was marked done: editing it later does not make the deal look active"`,
`backend/tests/deals-quiet.test.js::"what has not happened does not count: planned, open, or marked done for a date still ahead"`,
`backend/tests/deals-quiet.test.js::"another org's deals never show, and its notes and calls never count for ours"`,
`backend/tests/deals-quiet.test.js::"sends the same three reads for 2 deals as for 60"`,
`backend/tests/deals-quiet.test.js::"each read is answered from an index"`.
