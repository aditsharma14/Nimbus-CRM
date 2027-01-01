# ADR 0046: The search index guards versions in Qdrant, not in a process lock

**Status:** Accepted · **Date:** 2026-12-27 · Amends [ADR 0016](0016-qdrant-search-index-with-mandatory-org-filter.md)

## Context

`Store.upsert_record` read the stored versions, then wrote, under an `asyncio.Lock` per record. The lock covers one process. With two AI processes
an older job could pass the check, a newer one write and finish, and the older then overwrite its text; or a delete could remove a record and a slow older
write put its text back (audit finding CRM-8). The lock table was a dict that gained an entry for every record ever written and never lost one.

## Decision

All in `AI/app/rag/store.py`:

- **A head point per record** (the point formerly used only as a tombstone, chunk index -1, marked `head`) holds the newest version, or the delete.
  Searches and counts exclude it.
- **`upsert_record`:** (1) the same in-process check as before; (2) a conditional upsert (`update_filter`) moves the head to this version only if the stored
  head is a live one at an older or equal version, or a tombstone of an older delete; (3) the head is **read back**, because Qdrant inserts a point that does not
  exist yet even when the filter would fail (shown against the pinned server, `AI/tests/test_rag_store_race.py`), and a missing head is not a win; a writer
  that does not hold it returns False; (4) the chunks are written with `update_filter` on their own version, so an older write never overwrites a newer
  point, and the tail clean-up deletes only points of this version or older; (5) the head is read again, and if a newer write or a delete took it meanwhile,
  the writer removes the chunks of exactly its own version.
- **`delete_record`** writes the tombstone head first, then removes the chunks: an index that is mid-write finds the tombstone at step (5) and
  takes its chunks back, and one that finished earlier is covered by the deletion that follows.
- **A delete removes the chunks whatever their version**, so callers must stamp it with the current time, as `backend/src/services/ragIndexService.js` does (`Date.now()`).
- **The lock table is a fixed set of 64 locks** chosen by a stable hash of the record, so memory does not grow with the records written.

## Alternatives rejected

- **A distributed lock (Redis, a Mongo lease).** A new dependency and a failure mode for something Qdrant can order itself.
- **A version in the point id** (one set of points per version, a pointer to the newest). Needs a garbage collection of old versions, and search would have to join.
- **Trusting the conditional upsert's result.** It reports success for an insert over a failing filter; only the read-back tells who holds the head.
- **A bounded LRU of locks.** Evicting a lock that is held, or that another task is waiting on, loses mutual exclusion; fixed stripes cannot.

## Consequences

- Each index costs three more round trips to Qdrant (two head reads, one conditional write). Index jobs are asynchronous, so this is paid by the worker, not a request.
- Two records can share a lock and wait for each other briefly.
- A collection written by the old code has tombstone points without `head`; they still work (search excludes by `tombstone`, and the first new write or delete of a record replaces its point). A record indexed by the old code has no head: the first write is guarded by the in-process scan of its stored chunk versions, as before.
- The cross-process tests need a real Qdrant: CI gives the `ai` job a service container of the pinned image; locally they run when `QDRANT_TEST_URL` is set and are not generated otherwise.

## Proof

- `AI/tests/test_rag_store_race.py::"test_a_slow_older_write_in_another_process_never_replaces_or_adds_to_a_newer_one"` (the three cross-process tests and the lock test failed on the old store: 4 failed, 3 passed)
- `AI/tests/test_rag_store_race.py::"test_a_slow_write_in_another_process_never_brings_back_a_deleted_record"`
- `AI/tests/test_rag_store_race.py::"test_a_delete_that_lands_after_the_chunks_were_written_still_removes_them"`
- `AI/tests/test_rag_store_race.py::"test_a_conditional_upsert_inserts_a_missing_point_even_when_its_filter_fails"`
- `AI/tests/test_rag_store_race.py::"test_the_lock_table_is_bounded_and_one_record_always_takes_the_same_lock"`
- `AI/tests/test_rag.py::"test_an_older_version_never_replaces_a_newer_one"`
