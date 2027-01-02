# WORKLOG

Append-only log of work sessions on Nimbus CRM. Newest entry at the bottom.
Each entry: **date · goal · changed · verified · next**. Rules for working in this repo are in [CLAUDE.md](CLAUDE.md).
The last few sessions stay here; older ones move to [docs/history.md](docs/history.md) (N0 to the audit round 4 pass).

---

## 2026-12-22 · Audit round 5 (the last) and its fixes

**Goal:** commit the independent round 5 report, fix everything it found test first, bring the final docs up to date, and get CI,
Security and Pages green on the final commit. There is no round 6.

**Changed** (details: [round-5-fixes.md](docs/evidence/final/audit/round-5-fixes.md))
- N5-01 (S1): `backend/src/services/actorStanding.js::assertActorStillMay` is the first write of `backend/src/services/webhookService.js::create`, `::update` and
  `backend/src/services/orgAdminService.js::inviteMember`, so a removal or demotion that commits while such a request is in flight conflicts with it and
  wins (ADR 0037). `member-power-race.test.js`: 50 runs each against the removal and the demotion; it failed 17 of 50 on the old code.
- N5-08 (S2): the driver's pool errors are a 503 with `Retry-After` (`errorHandler.js`).
- N5-09, N5-05, N5-10: nginx's own refusals are the JSON envelope (including its internal 494 for an oversized header, which the first CI
  run of the change caught), `/ready` reaches the API, the shell has nosniff and a Referrer-Policy; the docker smoke checks all three.
- N5-04: the six tests that missed their budgets under load carry a longer one; testing.md says the suites assume an idle machine.
- N5-06 and the other S4 items: Qdrant's root user in the base file, the open port, export and version-gap items are in known-issues with
  reason, risk and workaround; the doc claims were corrected (CLAUDE.md, security.md, ci.md, DESIGN.md); the measured hung-MongoDB times
  are stated; one backend test count with its source (after.md, ci.md).
- Security: a new pip-audit finding on pillow 13.0.0 with no fixed version failed the Security run; ignored with its reason and a review
  date in `security.yml` (the AI service never decodes an image).

**Verified**
- Local: lint, typecheck, format:check, docs:check, size:check, any:check and the node CI scripts green; backend 118 files, 1935 passed,
  2 skipped; the four touched frontend files 115 passed (the whole suite, 80 files, 1091 passed, before the timeout-only changes; this
  machine then stalled and the full frontend run timed out, see testing.md).
- CI run 51007213284 on d2818dd: backend 118 files, 1936 passed, 1 skipped; `src/services` 99.56% lines, 89.53% branches (margin 0.91
  over the 98.65 gate); frontend 80 files; e2e 52 passed; all CI jobs green including `docker` with the nginx change.

**Honest limits:** the nginx change was not run locally (no Docker by rule); there is no audit of the round 5 fixes; Qdrant is still
root in the base compose file.
- The weekly mutation run after the fixes ([51010212514](https://github.com/aditsharma14/AI-CRM/actions/runs/51010212514)) passed its floors: 92.90 overall, leads 86.24, [table](docs/evidence/mutation/weekly-51010212514-all-targets.txt).
- The observability smoke failed once on the round 5 docs commit (it counted 5 of 400 sampled traces before they had all flushed); it now counts until the number stops changing, same bounds. CI, Security and Pages on 85da53d: success.

---

## 2026-12-25 · Plan 80, stage 1 so far: data that lies (D1, D3, D4, D5)

**Goal:** the first defects of [docs/quality/PLAN-80.md](docs/quality/PLAN-80.md).

**Changed:** a deal value is 0 to 10 billion with at most 2 decimals (D1); confirming an agent action is one transaction (D3, D4); a PATCH may carry `ifUpdatedAt` and the edit dialogs send only what changed (D5, [ADR 0038](docs/adr/0038-a-save-carries-the-updatedat-it-was-based-on-and-a-stale-one-is-refused.md)); remove, rotate secret, redeliver and purge of a webhook re-check the sender in their transaction.

**Verified:** every fix has a test that failed first. Backend in 4 shards, exit 0, 123 of 123 files ([evidence](docs/evidence/plan80/backend-shards-exit.txt)); frontend 82 files, 1106 tests on the second run (the first had two timeouts in the demo app test, recorded in [progress.md](docs/quality/progress.md)).

**Next:** push and read CI, then D2 (money as whole minor units).


---

## 2026-12-25 · Plan 80, D2: deal money as whole minor units

**Goal:** sums of deals exact to the unit ([ADR 0039](docs/adr/0039-deal-amounts-are-stored-and-summed-as-whole-minor-units.md)).

**Changed:** `Deal.valueMinor` (integer, hidden from the API) and integer counters; `migrate-deal-money.js` with dry run, apply, check and rollback. After review: a deal that cannot be stored counts as 0 in counters and groupings; `Organization.dealMoneyReady` makes new code read the decimals until an org is migrated; rollback touches only orgs holding new data and rebuilds decimal totals from the deals (safe 0, 1 or 2 times); apply repairs a `valueMinor` the previous code left stale and lists each repair.

**Verified:** `deal-money-legacy.test.js` (incl. 5 seeded apply/rollback/apply rounds with old and new code in between); reverting two of the fixes made 5 of its tests fail. Backend in 4 shards, exit 0 each (shard 1 needed two reruns after tests that predate the flag were corrected; 126 of 126 files; [exit codes](docs/evidence/plan80/backend-shards-d2-exit.txt)). One `ECONNRESET` in one run of the new file while another session's vitest ran on this machine; 3 later runs passed ([output kept](docs/evidence/plan80/d2-review-3.txt)). Real migration output: [d2-migration-demo.txt](docs/evidence/plan80/d2-migration-demo.txt).

**Limit:** a deal beyond 2^53 minor units (like 1e300) can never be stored: `--apply` and `--check` exit 1 until someone decides about it.

**Next:** push, read CI; then the 3,000-run deal-history test and the two-session browser test.

---

## 2026-12-25 · Plan 80, stage 2: a removed member's records, a deleted record's links (D6 to D11)

**Goal:** no record owned by nobody, no link to a deleted record ([ADR 0040](docs/adr/0040-a-removed-members-records-move-and-a-deleted-records-links-are-cleared.md)).

**Changed:** removing a member moves their records to a member the admin chooses (default: the remover), in one transaction with one audit entry; deleting a company, contact, deal or lead clears what pointed at it; a note keeps its author's name; screens say what will move or unlink; two backfill scripts. The review found saves that overlapped a delete or a removal passing it unseen, so saves now write the row they depend on (references, the owner's user row, the import batch's user row, the team's members).

**Verified:** each defect has a test that failed first ([D6](docs/evidence/plan80/d6-before.txt), [D7](docs/evidence/plan80/d7-before.txt), [overlap: 17 of 19 failed](docs/evidence/plan80/overlap-before.txt)). Backend 4 shards, frontend 1109 tests, e2e 54, lint, typecheck, format, docs, `any` and size checks. Lock cost: 20 parallel creates by one user p95 413 to 1,017 ms (none lost); at 100 about 3 s.

**Limit:** the `a lead is created` overlap row passes without its lock; only the random rounds guard it. The agent's confirm has no overlap test of its own.

**Next:** push, read CI; stage 3 (`credentialVersion`).

---

## 2026-12-25 · Plan 80, stage 3: a password change or reset ends every older session and link (D12 to D15)

**Goal:** after a password change nothing signed before it works, and a reset request does not say who has an account ([ADR 0041](docs/adr/0041-a-password-change-or-reset-ends-every-older-session-and-link.md)).

**Changed:** `User.tokenVersion`, the `tv` claim, `minVersion` on the revocation rows and one merged standing per user (removed is final, newest role, highest version); `credentialService.js` does a change or reset as one conditional update in one transaction (two changes at once: 200 and 409); the Profile screen signs this device out with a notice; a reset request answers in the same time for every address (60 ms floor).

**Verified:** `credential-version.test.js` failed first (7 of 10, [before](docs/evidence/plan80/d12-d14-before.txt)); the timing test failed first (7.9 vs 4.2 ms) and now shows 77.7 vs 77.6 ms over 200 requests each. Backend 4 shards exit 0, frontend 1111 tests, e2e 55 (a change-password flow added to `reset-password.spec.js`).

**Limit:** another replica keeps an old token for up to 5 seconds; a change signs every device out.

**Next:** push, read CI; stage 4 (forms, D16 to D20).

---

## 2026-12-26 · Plan 80, review of stage 3

**Changed:** a session is only started while the `tokenVersion` that was read is still current (sign-in, refresh, the grace-window sibling; 401 and nothing issued otherwise); a successful reset clears that account's own login counters and nobody else's ([ADR 0042](docs/adr/0042-a-successful-reset-clears-that-accounts-login-counters-and-nobody-elses.md)); the front end ends a session only on a 401 and otherwise shows "Reconnecting" and asks again; an overlap test for the agent's confirm.

**Verified:** each had a test that failed first (6 of 8, 2 of 4, 10 of 10). Backend 4 shards exit 0, frontend 1121, e2e 56 (a reconnect spec in a real browser).

**Limits:** the random 40-round session race passed before the fix too (the window is too narrow); the agent-overlap rows also pass with the note lock off, because the delete conflicts with the confirm through another write.

**Next:** stage 4 (D16 to D20).


---

## 2026-12-26 · Plan 80, stage 4: the forms say what the user typed and reach every field (D16 to D20)

**Goal:** a cleared field stays cleared, a manager can give a record to a colleague and set a company, contacts and currency from the UI, an event cannot end before it starts, and the email templates are used ([ADR 0043](docs/adr/0043-a-blank-clears-in-an-update-is-not-given-in-a-create-and-every-daily-field-has-a-control.md)).

**Changed:** first, CI on a997a21 was red (entry chunk gzip over its budget): the refresh retry loop and its banner load only when the server is out of reach, budget untouched. Then `clearable` in the update schemas and `$unset` in `crudService` update (a required field or an owner refuses a blank), `activitiesService.update` checks one-sided `endAt`/`startAt` against the stored record, one `OwnerField`/`RecordField`/`ContactsField` (on `Combobox`, server search) on the lead, deal, contact, company, task and event forms, owner columns in the lists, the demo answers the same, `Combobox` reopens on a click after a choice, "Email this lead" (`mailto:`). `''` in a create is still "not given" (CLAUDE.md §7.1 now says both). The redactor change and `scripts/redact-secrets.mjs` in the working tree were mine (the `?token=` rule, committed in bf48993); nothing else of it is left.

**Verified:** `clear-fields.test.js` failed first (31 of 56) and passes (56, then a 57th for the audit, outbox and queues); frontend tests for the forms, pickers, demo, parity, mailto; 4 backend shards exit 0, frontend 1161 tests and coverage gate, e2e 60 (clear a phone and reload, assign with the keyboard and see it as the colleague, a deal with a searched company at 360 px, axe on the open picker).

**Limits:** the visual baselines (Linux only) need `visual-baselines.yml` for the changed dialogs; email templates are on the recommended option and the owner may still choose to remove them ([OWNER-TASKS 12](docs/OWNER-TASKS.md)).

**Next:** push, read CI; stage 5 (walk it as users).

---

## 2026-12-26 · Plan 80, stage 5: walk it as users, and why CI failed

**Goal:** browser journeys for what stages 1 to 4 changed, and an explanation of every failed CI run.

**Changed:** one shared refresh retry loop and banner; a cleared field with a default goes back to it (ADR 0043); four journeys in `frontend/e2e/journeys.spec.js` (the control port got `/worker` and `/issue-invite`); an event's cleared end is now sent (found by the journey); the step-down test keeps the old primary out 60 s; the brief leak check looks for the whole phone number; the rate-limit overshoot test pins the clock mid-window; [ci-failures.md](docs/quality/ci-failures.md) and a workflow-to-spec map in [docs/testing.md](docs/testing.md).

**Verified:** each journey fails with its protection undone (scratch copy). Backend 4 shards exit 0, frontend coverage gate, e2e 64 passed, root checks. Evidence in docs/evidence/plan80/.

**Limits:** one unexplained journeys failure (1 in the first 10 runs; log lost); the board keyboard flake is open; the entry chunk is 3 bytes over its budget on this Windows build (CI passed); mutation floors wait for stage 7.

**Next:** stage 6.

---

## 2026-12-26 · Plan 80, stage 6: room in the entry chunk, flakes explained, files split

**Goal:** 500 bytes of room in the entry chunk, the two open flakes either explained or written down as not found, then the code-size cuts.

**Changed:** the search palette loads when first opened and the module-preload polyfill is off (entry 9723 to 7678 bytes gzip, budget untouched); a failing browser test keeps trace, screenshot, video and the server log; **a new deal opened before the stages loaded could not be saved and said nothing** (the journeys flake: fixed, with a unit test and a browser test that fail without the fix); the board's arrow keys keep the chosen column, so presses that arrive together are not lost; the worker journey checks the cause instead of sleeping; six frontend files split, `size:check` covers `frontend/src`, ESLint caps a function at 250 lines; `any` 32 to 30; WORKLOG and readme shorter.

**Verified:** journeys 200 of 200 and board 300 of 300 in 50 repeats with no retries; backend 4 shards, frontend 1167 tests with coverage gate, e2e 66, root checks. Evidence in docs/evidence/plan80/ (s6-*, x50*).

**Limits:** the board flake from CI is **not found**, not fixed (the lost-press weakness is real, but not shown to be the cause). Three demo files stay over 300 lines (one closure each) and the longest page components were not shortened. The unrelated CI-only 10-minute Playwright limit is unchanged, so a long repeat runs in chunks.

**Next:** stage 7.


---

## 2026-12-26 · Two email gaps with EMAIL_ENABLED=true (ADR 0044)

**Goal:** a link must not activate a password chosen by a stranger; a sign-in must not reveal whether an address has an account.

**Changed:** the verification link now also takes the registration password (5 wrong tries spend it); registering over an unconfirmed address replaces the pending registration, a confirmed one is never touched; a reset confirms the address; unknown, wrong and unconfirmed sign-ins are one 401; resend and forgot answer alike for every address (a timing bug in forgot fixed); `backfill-email-verified.js` for accounts from before email.

**Verified:** see progress.md (new tests failed before, 4 backend shards, frontend, e2e, root checks).

**Limits:** unconfirmed pending registrations are never expired; with email off `EMAIL_TAKEN` still shows a known address. **Next:** stage 7.

---

## 2026-12-26 · Stage 7: mutation floors for the files plan 80 changed

**Goal:** every file changed by prompts 01 to 04 and the email fixes gets a Stryker floor at its measured score; each survivor in tenancy, ownership, sessions, money and member removal is killed by a test or explained.

**Changed:** 13 new backend test files (money, stage-totals-read, deals-details, leavers-unit, revocation-unit, login-throttle-unit, credential-unit, auth-session-unit, auth-service-unit, auth-email-unit, agent-confirm-unit, org-admin-unit, crud-details); `mutation-targets.json`, `npm run mutation:file`, `stryker.files.config.mjs`, a weekly matrix job; 20 new floors, one raised; `utils/money.js` lost a redundant type check.

**Verified:** see progress.md (4 backend shards, lint, typecheck, format, docs, any, size, the floors tests, one per-file run through the new script).

**Limits:** the weekly matrix has not run in CI; scores are local and CI scores have differed by up to 3 points before. Webhook files and agent tools are not covered. **Next:** read the first weekly run.

---

## 2026-12-27 · The last round: sign-up timing, three CRM findings, the first weekly mutation run

**Goal:** make the four sign-up cases alike in time (ADR 0044), fix CRM-1, CRM-2 and CRM-7 test first, run the weekly workflow once and read every file.

**Changed:** `authService.js` answers after `REGISTER_ANSWER_FLOOR_MS` (450 ms) and waits for mail no longer than that; an old unconfirmed account skips the failing transaction. `backend/src/services/webhookRelayService.js::claimNext` pages through the due deliveries. `failAbandoned` in `backend/src/services/ragIndexClaim.js` (the claim moved out of `ragIndexService.js` for size; removed again by NX-07). `backend/src/services/webhookService.js::create` counts inside its transaction after a write to the organisation (`Organization.webhookCreateSeq`). `mutation-targets.json` lost 19 empty entries. After the first weekly run, tests for the three files under their floor.

**Verified:** each item's failing and passing output is in `docs/evidence/plan80/final/`; backend 4 shards exit 0 before the push; lint, typecheck, format:check, docs:check, any:check, size:check exit 0. Weekly run 52010984349: [progress.md](docs/quality/progress.md#last-round-after-stage-7).

**Next:** none planned; the round is the last.

---

## 2026-12-27 · The relay claim's cost, four webhook and index files into the mutation matrix, two doc items

**Goal:** `claimNext` ran one query per due delivery and started over on every claim (about 0.5 s at 500 held, 3 s at 2,000); cover the webhook and index claim files with mutation floors; note the sign-up floor under 40 parallel sign-ups; fix four file names.

**Changed:** `backend/src/services/webhookClaimService.js::claimNext` (moved out of `webhookRelayService.js`): the held check is one query per page of 200 (the id sets, a covered scan of the ordering index); after three pages with nothing free one aggregation finds the oldest head of a record. Measured with the production indexes: 25 held 29 queries and 45 ms before, 4 and 19 ms after; 500 held 523 and 595 ms (an earlier run 920 ms), 8 and 39 ms; 2,000 held 2083 and 1.98 s (an earlier run 3.4 s), 9 and 68 ms ([before](docs/evidence/plan80/final/relay/claim-cost-before.txt), [after](docs/evidence/plan80/final/relay/claim-cost-after.txt)). `webhook-claim-cost.test.js` counts queries, not time. Four files added to `mutation-targets.json` with `measure_first` (no floor until CI measures them). ADR 0044 states the sign-up floor under 40 parallel sign-ups; four evidence files lost U+F03A from their names.

**Verified:** backend 4 shards exit 0 (741, 468, 654, 535 tests); lint, typecheck, format:check, docs:check, any:check, size:check exit 0.

**Next:** the weekly run's scores for the four new files become their floors.

**Weekly run 52091818158** (on 1dff114): 22 of 26 file jobs green and the default job green; red: `loginThrottleService.js` 93.48 (floor 94.5), `activitiesService.js` 90.32 (91.1), `dealsService.js` 95.00 (96.2), `credentialService.js` (a timing assertion failed its initial run). New floors from CI: `webhookClaimService.js` 74.0, `webhookRelayService.js` 70.4, `webhookService.js` 64.8, `ragIndexClaim.js` 81.6. Tests without timing for the first two, a median in the timing assertion; the `dealsService.js` floor needs the owner's decision ([testing.md](docs/testing.md)). Commit 1cde7d0, CI green.


---

## 2026-12-27 · Closing round: a weekly run that does not depend on luck, CRM-3, CRM-8

**Goal:** make the weekly mutation run reliable; fix CRM-3 (invite confirms an address only when mailed there) and CRM-8 (search-index version guard across processes), test first.

**Changed:** `stage-removal.test.js` builds every model's indexes first (a collection created while another transaction is open hung the move until the 30 s timeout: that was the "kill" that turned dealsService survivors on and off); `dependents-race.test.js` counts deals instead of the links a delete clears. New deterministic tests: `webhook-service-details`, `webhook-fanout-details` (fan-out, reap, claim paging past 200 with one time, the one-pass head search), `rag-claim-details`, `transaction-scope-details` (create in one transaction, owner lock in the removal's transaction), `login-throttle-unit` (a success gives back one attempt on this account and IP only; exact hash), `deals-details` (currency order). The dealsService floor went 96.2 to 95 (the owner's one approved lowering); the four webhook/index floors came from CI run 52102492962 minus two mutants; the rule is in `docs/testing.md`. CRM-3: ADR 0045. CRM-8: ADR 0046 (proved against Qdrant 1.17.1; the CI `ai` job now has a Qdrant service).

**Verified:** backend 4 shards 753, 484, 665, 552 passed (2 skipped that were skipped before); the new Part B tests failed first (CRM-3: 3, CRM-8: 4); pytest 324 passed without a server and 328 with one, coverage 98%. Weekly runs on 2d83608: 52122800201 and 52127081001, both green (every file at or above its floor; whole-suite job 93.01 and 92.93). Four earlier runs of this round went red, each on a file the round's own changes had left under its floor (dealBoardService, orgAdminService, leadsService, authRecoveryService): fixed with tests, no floor lowered. Weekly usage cannot be read.

**Next:** none planned.

---

## 2026-12-30 · Calendar, tasks and deal board show and save everything (NX-01, 02, 12, 19, 24a/b)

**Goal:** fix five audit findings on the calendar, the task list and the board, each test first. NX-24(c), the import worker, was out of scope.

**Changed:** the event form sends every field of its schema, the assignee included (`frontend/src/features/calendar/calendarDates.js::toEventWire`). The calendar asks for the whole last grid day and reads every page up to 1,000 events, saying when there are more (`frontend/src/features/calendar/useRangeEvents.js`). Events and "+N more" are buttons of their own; "+N more" opens the day's list (`DayCell.jsx`, `DayList.jsx`). Tasks open on my open tasks, with "My tasks" / "Everyone" and status and assignee lists kept in the URL. The board's "Show more" is off while loading and reports a failure. One expected string in `work-responsive.test.jsx` changed with the behaviour: the empty default list now says "No open tasks". No backend or AI source changed. [docs/frontend.md](docs/frontend.md#calendar-and-tasks).

**Verified:** each new test failed before its fix. Frontend lint, typecheck, 91 files / 1189 tests, build, bundle budget, e2e 69 passed, e2e:demo 7 passed. Backend lint and typecheck exit 0; tests run as 4 shards (the laptop slept through two earlier full runs): 756 + 484 passed, then 668 + 552 on the second run of shards 3 and 4 (first run: one failure each, `trust-proxy` and a DNS lookup of example.com in `member-power-race`; both files passed alone), 2 skipped. docs:check, any:check, size:check exit 0. `format:check` exits 1 on 49 untracked files under `docs/evidence/plan80/final/mut-json/` only. Not run: `e2e:visual` (Linux only), frontend coverage, mutation, AI tests.

**Next:** regenerate the Linux visual baselines for Calendar and Tasks before pushing. Seen and not fixed: "Show more" in the "Unknown stage" column never adds cards; its cursors go stale after the board reloads or the owner filter changes; the calendar's save-conflict table shows `assigneeId` and a raw id.

---

## 2026-12-30 · Follow-up: conflict names, "Show more" across reloads, the phone calendar

**Goal:** three fixes after the entry above, each test first, and the work saved as a patch outside the repo.

**Changed:** the save-conflict table says "Assignee" and names both sides ("Unknown member" for someone removed). "Show more" keeps its cursor on the cached column (`frontend/src/features/deals/boardModel.js::addCards`), so a board reload or another owner filter starts again, and a page that arrives after a reload is dropped. Below md the calendar shows one "N events" button per day (owner's decision). `docs/evidence/plan80/final/mut-json/` is in `.git/info/exclude` (owner's decision; the folder is untouched). Not built: cards in the "Unknown stage" column, because `GET /deals` can only ask for one exact stage.

**Verified:** each new test failed before its fix. The full checks are listed in the handover with the patch.

**Next:** the owner regenerates the Linux visual baselines before pushing; decide how the "Unknown stage" column should load.

---

## 2026-12-30 · Follow-up 2: names in every save conflict, no dead button on "Unknown stage"

**Goal:** two small fixes on the owner's decisions, each test first.

**Changed:** `frontend/src/components/EditConflict.jsx` names owners, assignees and companies on both sides for every form (`frontend/src/pickerData.js::useDescribeReferences`, which replaces the assignee-only helper). The board's "Unknown stage" column shows "N more not shown" instead of a "Show more" button that could not work; no API filter and no backfill (owner's decision).

**Verified:** the new tests failed before their fixes (11 conflict cases, 1 column case). The full checks are listed in the handover with the patch.

**Next:** the owner regenerates the Linux visual baselines before pushing. A deal conflict over contacts still shows `contactIds` and raw ids.

---

## 2026-12-30 · Flaky busy-day test (NX-25), hidden saved task (NX-26), commit of the calendar, tasks and board work

**Goal:** two small fixes after the owner had the work above verified, then commit and push it.

**Changed:** `frontend/e2e/calendar-tasks.spec.js` waits for the Title field to have focus, then for the dialog to have `pointer-events: auto`, then for one more frame, before pressing Escape. A saved task that the filters hide is named in a notice with a "Show everyone's tasks" action (`frontend/src/features/tasks/useHiddenTaskNotice.js`; `ui/Toast` takes an optional action).

**Verified:** NX-26's three tests failed first. NX-25 did not fail here before the change (30 of 30, and 14 of 14 with the CPU slowed six times before the run limit), and the first version of the wait (Title focus only) did not fix it: the test failed on `main` in CI after the push. Radix focuses a new dialog before it listens for Escape there, so the Escape closed the day list under it. Corrected the same day with the wait above; an independent test by the owner closed the wrong dialog 25 of 25 times at the first instant of `pointer-events: auto` and 0 of 25 with one extra frame. Here the corrected test passed 30 of 30. Before committing: frontend lint, typecheck, 93 files / 1215 tests, build, bundle budget, e2e 70 passed, e2e:demo 7 passed; docs:check, any:check, size:check, format:check all exit 0. No backend or AI file changed.

**Next:** run the visual-baselines workflow on `main`, review the Calendar and Tasks images, commit them after the owner's OK.

---

## 2026-12-30 · NX-25 wait fixed, new Calendar and Tasks baselines, stale baselines found (NX-27)

**Goal:** make `e2e` green on `main`, commit the approved screenshots, find every stale visual baseline.

**Changed:** the busy-day test waits for `pointer-events: auto` and one more frame before Escape. The 8 Calendar and Tasks baselines approved by the owner are replaced.

**Verified:** `e2e` passed in CI with the new wait. For NX-27 all 62 screenshots were rendered again in the CI container image with `--update-snapshots=all`: 16 committed images are stale but pass `visual` (calendar, dashboard, pipeline and settings at 768 and 1280 px: no "Chat" menu item, or no "Import / Export" tab). Each differs in under 0.1% of its pixels, inside the allowed `maxDiffPixelRatio`. No threshold was changed.

**Next:** NX-27 is done: the owner approved the 16 images, and they replaced the committed baselines. No other image and no threshold changed.

---

## 2026-12-31 · Night run, stage 2: search that finds people

**Goal:** NX-03, NX-04, NX-17.

**Changed:** a search result opens its record; search matches the start of every typed word with exact names first (new
derived fields `searchName`/`searchTerms`, their indexes, `scripts/backfill-search-terms.js`); page-numbered sorts end on
`_id` (indexes of `logs`, `notes` and `activities` changed). The demo searches the same way.

**Verified:** each new test failed on the old code first. p95 at 100,000 leads is in [known-issues](docs/known-issues.md).

**Next:** on an existing database, `node scripts/sync-indexes.js --apply` then `backfill-search-terms.js --apply`.

---

## 2026-12-31 · Night run, stage 3: mail limits, sign-out and uploads

**Goal:** NX-06, NX-13, NX-16.

**Changed:** limits on reset, sign-up and invite mail, one open invite per address, no organisation name in the invite subject
([ADR 0047](docs/adr/0047-mail-and-upload-limits.md)); a failed sign-out is remembered and retried, and blocks session
restore; waiting CSV uploads are capped and expire after an hour.

**Verified:** each new test failed on the old code first. The test config raises the mail limits, as it does the API
limiter, so the timing tests can send hundreds of requests; `mail-limits.test.js` sets the real numbers.

**Next:** on an existing database `node scripts/sync-indexes.js --apply` (two new `ImportJob` indexes).

---

## 2026-12-31 · Night run, stage 4: deploys, the search index and webhooks

**Goal:** NX-05, NX-07, NX-08, NX-24(c).

**Changed:** a stopping API answers the requests in flight (up to `SHUTDOWN_DEADLINE_MS`) before it leaves; search-index
jobs are retried until they succeed and only finished ones expire (`IndexDeleteOverdue` alert); a worker sends several
webhooks at once, at most two per organisation; a stopping import worker ends after the batch in hand.

**Verified:** each new test failed on the old code first. Tests that asserted "an index job is given up after four tries"
were rewritten to the new behaviour (`rag-index`, `rag-claim-details`, `rag-claim-dead-worker`).

**Next:** on an existing database `node scripts/sync-indexes.js --apply` (the webhook claim index changed).

---

## 2027-01-02 - UI redesign, step 1 and 2: audit and a trial direction on the dashboard

**Goal:** make the frontend distinctive and faster for a sales rep; show one direction on the dashboard and wait for approval.

**Changed (not committed):** "Needs you today" on the dashboard (overdue and due work, new leads with Call/Email, deals not
updated for 14 days, next 7 days) from existing endpoints; team overview below it; colors scoped to `.ledger` in `tokens.css`.
Default empty handlers for activities, leads and deals in `frontend/tests/server.js`. Screenshots in `design-review/` (untracked).

**Verified:** frontend tests 1319 passed, e2e 72 passed (before a final layout touch), demo e2e 8 passed, lint, typecheck,
format, docs check, bundle budget. Backend and AI not touched, their suites not run. Linux visual baselines not run.

**Next:** owner approves the direction; then roll out, move the tokens to `:root`, update docs/frontend.md and the baselines.

---

## 2027-01-02 - UI redesign, step 3a: the lead page

**Goal:** roll the approved direction to the lead page (brief first, one win chance, no "score 0", clickable next step, tap-to-call).

**Changed (not committed):** lead page in the new look; `NextStep` finishes the open task or saves the step as one; the fake brief
(AI and demo) no longer calls a future or open item the latest update; prompt `lead-brief/3` (not evaluated on a real model).
Dashboard tests now opt in to empty activities, leads and deals (`emptyDay()`), not a shared default.

**Verified:** frontend 1328 passed, e2e 72 passed, demo e2e 8 passed, AI 326 passed (1 skipped), ruff, lint, typecheck, format,
docs and size checks, bundle budget. Backend unchanged, its suite not run. Linux visual baselines not run.

**Next:** owner review of the lead page; choose how "going quiet" reads notes and activities; then header and sidebar.

## 2027-01-02 · Quiet deals from real activity, overdue and today split, header and sidebar

**Goal:** the review changes after the lead page: "going quiet" from notes and completed activities, safer "Mark done" and
"Add as task", and the shell in the Ledger look. Not committed.

**Changed**
- `GET /deals/quiet` (ADR 0048): three reads, org and read-policy scoped, two new Deal indexes (existing databases:
  `node scripts/sync-indexes.js --apply`). Demo API and contract match.
- Dashboard: separate Overdue and Due today sections with Done buttons.
- `POST /activities` takes an Idempotency-Key; "Mark done" sets the status (no toggle) and refuses an ambiguous task name.
- Header and sidebar: Ledger colours (also drawer, menus, search), no switcher-like organisation box, Settings at the bottom,
  the page named once, the shortcut hint matches the platform.
- A script to run the lead-brief eval on prompt v2 and v3 (committed later as `AI/evals/compare_prompts.py`).

**Verified:** backend full run 2538 passed, 2 failed, 2 skipped: one was this change's own contract-test setup (fixed), one
an intermittent AI-job claim before its index was built (untouched code); both files pass on rerun, the full suite was not
run again. Frontend 1344 passed; AI 326 passed, 1 skipped; e2e 72, demo e2e 8; lint, typecheck, format, docs, budget ok.
size:check ok (a helper moved to `frontend/src/demo/canonicalJson.js` keeps `handlers.js` at its ratchet).

**Next:** review of the header and sidebar; run the v2/v3 eval on Groq (no key on this machine) and update docs/ai.md; then
chat, tasks and phone lists, pipeline, calendar.

## 2027-01-02 · Fixes from the shell review, and Chat

**Goal:** six review items before Chat, then Chat. On branch `ui/day-sheet`, not pushed or merged.

**Changed**
- Worker: job indexes are built before the first claim (the claim's `hint` failed on a new database).
- Quiet deals date a finished task by the new `Activity.completedAt`, not `updatedAt` (ADR 0048; existing databases:
  `node scripts/backfill-activity-completed-at.js --apply`). The section names its rule and says when the list is cut short.
- Eval: a 21st case (only recent item is a future task) with a check; `python -m evals.compare_prompts` runs two prompts.
- Chat: suggested questions (answered by the demo), what each step is doing, a slow-server notice, clearer errors and
  confirm cards; a change answered elsewhere says so instead of "Done". Demo fix: a deal's stage was "undefined".
- Tests' fake mail servers no longer do reverse DNS lookups (24 s on this machine).

**Verified:** full backend suite twice, both 2544 passed, 2 failed, 2 skipped: the same two `mail-limits` tests, the
reverse lookup. After the fix the five mail-server test files pass (72); the full suite was not run a third time.
Frontend 1353 passed, e2e 72, demo e2e 8, lint, format, size, budget (initial JS 126.7 of 130.5 kB) ok; AI 332 passed.

**Next:** review Chat; run `compare_prompts groq` with a key; tasks and phone lists, pipeline, calendar.

## 2027-01-02 · Chat review follow-ups: list_deals, completion dates, stage names, deploy rehearsal

**Goal:** close the gaps found in the Chat review before tasks and phone lists.

**Changed:**

- Agent tool `list_deals` (a stage by name or key, optional owner; 20 at most with the total; valid names for an unknown
  stage), through the deals list and board services; prompt `agent/2`; `contracts/agent-tools.json`; 11 eval cases; demo.
- The confirm card shows the stage's name; a stage renamed, removed or re-purposed before the confirm is a 409
  `STAGE_CHANGED`.
- Tests that `completedAt` is server-set on every path and survives edits.
- Ledger pages' background now reaches the bottom of the window.
- [docs/deploy.md](docs/deploy.md): the order for this release.

**Verified:** full backend suite twice in a row, both 2578 passed, 2 skipped, 0 failed. Frontend 1355, AI 334 (1
skipped), e2e 73, demo e2e 8, lint, types, format, docs, size, budget (initial JS 126.7 of 130.5 kB) ok. Deploy steps
rehearsed on a copy of a database made by `main` (base compose file, not the production overlay).

**Not proven:** a real model choosing `list_deals` (fake provider only).

**Next:** review; tasks and phone lists, pipeline, calendar.

## 2027-01-02 · Open items closed before the merge

**Goal:** close the last findings on `ui/day-sheet` and prepare it for `main`.

**Changed:**

- A record deleted or edited while `AI_ENABLED=false` now reaches the search index once AI is on (deletes are always
  queued, writes are noted in `ragdeferreds`). Existing databases: `sync-indexes.js --apply`; deletions an older version
  missed need an index rebuild ([known issues](docs/known-issues.md)).
- `list_deals` never ranks one currency against another: every row carries its currency and a mixed list says so.
- The chat fills the window without scrolling the page, also with a keyboard open.
- One `any` from the currency change removed (`any:check` failed on it); two mis-encoded bytes in this file repaired.

**Verified:** each fix has a test that failed first. The AI-off case was also run on a real Qdrant container. Upgrade
rehearsed on a copy of the MongoDB and Qdrant volumes made by `main`; an empty database passes the smoke check. Backend
182 files, 2585 passed, 2 skipped; frontend 1356; AI 334 passed, 1 skipped; e2e 75; demo e2e 9; lint, types, format,
docs, size, `any`, build, bundle (initial JS 126.7 of 130.5 kB) ok. The first backend run had 6 timing failures while
another project's mutation run loaded the machine; those files passed alone and the second full run was clean.

**Not proven:** a real model on `list_deals` or the new brief prompt; the keyboard on a real iPhone.
